import { FastifyInstance } from "fastify";
import { executeQuery, getConversations, getConversationMessages, createConversation, deleteConversation, createMessage, DbConversation, DbMessage } from "../db/postgres.js";
import { askQuestionWithContext } from "../qa/reasoner.js";
import { createConversationSchema, createMessageSchema } from "../schemas/index.js";

function safeParseRefs(raw: string | null | undefined): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default async function conversationRoutes(server: FastifyInstance) {

  // 1. Get all conversations for active user
  server.get<{ Querystring: { repoId?: string } }>("/auth/conversations", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      const userId = request.user.id;
      const repoId = request.query.repoId;
      const list = await getConversations(userId, repoId);
      return { success: true, conversations: list };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch conversations: ${err.message || err}` };
    }
  });

  // 2. Create a new conversation
  server.post<{ Body: { title: string; repoId: string } }>("/auth/conversations", { onRequest: [server.authenticate], schema: createConversationSchema }, async (request: any, reply) => {
    const { title, repoId } = request.body;
    if (!title || !repoId) {
      reply.status(400);
      return { error: "Missing required fields: title, repoId." };
    }

    try {
      const userId = request.user.id;
      const convId = "conv_" + Math.random().toString(36).substring(2, 11);
      const newConv: DbConversation = {
        id: convId,
        userId,
        repoId,
        title,
        createdAt: new Date().toISOString()
      };
      await createConversation(newConv);
      return { success: true, conversation: newConv };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to create conversation: ${err.message || err}` };
    }
  });

  // 3. Get all messages for a conversation
  server.get<{ Params: { id: string } }>("/auth/conversations/:id/messages", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const { id: conversationId } = request.params;
    try {
      // Verify conversation belongs to logged-in user
      const checkRows = await executeQuery("SELECT userId FROM conversations WHERE id = ?", [conversationId]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own this conversation." };
      }

      const list = await getConversationMessages(conversationId);
      const messages = list.map(m => ({
        id: m.id,
        role: m.role,
        content: m.content,
        refs: safeParseRefs(m.refs)
      }));

      return { success: true, messages };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch messages: ${err.message || err}` };
    }
  });

  // 4. Send a new message inside a conversation and get AI response
  server.post<{ Params: { id: string }; Body: { query: string } }>("/auth/conversations/:id/messages", { onRequest: [server.authenticate], schema: createMessageSchema }, async (request: any, reply) => {
    const { id: conversationId } = request.params;
    const { query } = request.body;
    if (!query) {
      reply.status(400);
      return { error: "Missing required parameter 'query' in body." };
    }

    try {
      // Verify ownership of conversation and get repoId
      const rows = await executeQuery("SELECT userId, repoId, title FROM conversations WHERE id = ?", [conversationId]);
      const isOwner = rows.length > 0 && rows[0].userId === request.user.id;
      const repoId = rows.length > 0 ? rows[0].repoId : "";
      const currentTitle = rows.length > 0 ? rows[0].title : "";

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own this conversation." };
      }

      // Fetch prior messages for multi-turn context
      const priorMessages = await getConversationMessages(conversationId);
      const recentHistory = priorMessages.slice(-6).map(m => ({
        role: m.role as "user" | "assistant",
        content: m.content
      }));

      // Run AI QA Engine with history context before persisting messages so failed requests do not corrupt history
      const { answer, searchResults } = await askQuestionWithContext(query, repoId, recentHistory);

      // Save user query message
      const userMsgId = "msg_" + Math.random().toString(36).substring(2, 11);
      const userDbMsg: DbMessage = {
        id: userMsgId,
        conversationId,
        role: "user",
        content: query,
        refs: "[]",
        createdAt: new Date().toISOString()
      };
      await createMessage(userDbMsg);

      // Extract citations from the already-retrieved search results
      const seen = new Set<string>();
      const citations: any[] = [];

      // 1. Try Context #N regex
      const refRegex = /\[Context #(\d+)\]/g;
      let match;
      while ((match = refRegex.exec(answer)) !== null) {
        const idx = parseInt(match[1], 10) - 1;
        if (idx >= 0 && idx < searchResults.length) {
          const rNode = searchResults[idx].node;
          const citation = {
            file: rNode.filePath,
            lines: rNode.startLine === rNode.endLine ? `${rNode.startLine}` : `${rNode.startLine}-${rNode.endLine}`
          };
          const key = `${citation.file}:${citation.lines}`;
          if (!seen.has(key)) {
            seen.add(key);
            citations.push(citation);
          }
        }
      }

      // 2. Try file path pattern matching in answer
      const fileRegex = /\b([\w.\-/\\]+\.(?:ts|tsx|js|jsx|json|md|py|go|java|c|cpp|cs|html|css|sql|sh))(?::(\d+)(?:-(\d+))?)?\b/gi;
      while ((match = fileRegex.exec(answer)) !== null) {
        const file = match[1];
        const start = match[2] || "1";
        const end = match[3] || start;
        const lines = start === end ? start : `${start}-${end}`;
        const key = `${file}:${lines}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({ file, lines });
        }
      }

      // 3. Fallback to retrieved search context nodes if no explicit text refs matched
      if (citations.length === 0 && searchResults && searchResults.length > 0) {
        for (const sr of searchResults.slice(0, 3)) {
          if (sr.node && sr.node.filePath) {
            const file = sr.node.filePath;
            const lines = sr.node.startLine === sr.node.endLine ? `${sr.node.startLine}` : `${sr.node.startLine}-${sr.node.endLine}`;
            const key = `${file}:${lines}`;
            if (!seen.has(key)) {
              seen.add(key);
              citations.push({ file, lines });
            }
          }
        }
      }

      // Save AI response message
      const assistantMsgId = "msg_" + Math.random().toString(36).substring(2, 11);
      const assistantDbMsg: DbMessage = {
        id: assistantMsgId,
        conversationId,
        role: "assistant",
        content: answer,
        refs: JSON.stringify(citations),
        createdAt: new Date().toISOString()
      };
      await createMessage(assistantDbMsg);

      // Auto-update conversation title if it was default
      if (currentTitle === "New Conversation") {
        const shortTitle = query.length > 50 ? query.substring(0, 47) + "..." : query;
        await executeQuery("UPDATE conversations SET title = ? WHERE id = ?", [shortTitle, conversationId]);
      }

      return {
        success: true,
        userMessage: {
          id: userMsgId,
          role: "user",
          content: query,
          refs: []
        },
        assistantMessage: {
          id: assistantMsgId,
          role: "assistant",
          content: answer,
          refs: citations
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to process message: ${err.message || err}` };
    }
  });

  // 5. Delete a conversation
  server.delete<{ Params: { id: string } }>("/auth/conversations/:id", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const { id: conversationId } = request.params;
    try {
      // Verify ownership first
      const checkRows = await executeQuery("SELECT userId FROM conversations WHERE id = ?", [conversationId]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own this conversation." };
      }

      await deleteConversation(conversationId);
      return { success: true, message: "Conversation deleted successfully." };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to delete conversation: ${err.message || err}` };
    }
  });

}
