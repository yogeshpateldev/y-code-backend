import fastify from "fastify";
import { initDb, executeQuery, getUserByEmail, createUser, DbUser, getConversations, getConversationMessages, createConversation, deleteConversation, createMessage, DbConversation, DbMessage } from "./db/mysql.js";
import { indexRepository } from "./indexer/index.js";
import { askQuestion } from "./qa/reasoner.js";
import { hybridSearch } from "./retriever/search.js";
import { hashPassword, comparePassword } from "./db/crypto.js";
import fastifyJwt from "@fastify/jwt";
import cors from "@fastify/cors";
import * as dotenv from "dotenv";
import * as path from "path";
import * as fs from "fs";

dotenv.config();

// Extend Fastify types
declare module "@fastify/jwt" {
  interface FastifyJWT {
    user: {
      id: string;
      email: string;
      name: string;
    };
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: any;
  }
}

const server = fastify({ logger: true });

// Register CORS plugin
server.register(cors, {
  origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"]
});

// Register JWT plugin
server.register(fastifyJwt, {
  secret: process.env.JWT_SECRET || "super-secret-key-change-me-in-production"
});

// Register authenticate decorator
server.decorate("authenticate", async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.status(401).send({ error: "Unauthorized: Invalid or missing token." });
  }
});

const PORT = parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "127.0.0.1";
const DB_PATH = process.env.DB_PATH || "./data/cip.db";

// Authentication endpoints

// 1. Register
server.post<{ Body: { name?: string; email?: string; password?: string } }>("/auth/register", async (request, reply) => {
  const { name, email, password } = request.body;
  if (!name || !email || !password) {
    reply.status(400);
    return { error: "Missing required fields: name, email, password." };
  }
  if (password.length < 8) {
    reply.status(400);
    return { error: "Password must be at least 8 characters long." };
  }

  try {
    const existingUser = await getUserByEmail(email);
    if (existingUser) {
      reply.status(409);
      return { error: "Email is already registered." };
    }

    const passwordHash = await hashPassword(password);
    const userId = "usr_" + Math.random().toString(36).substring(2, 11);
    const newUser: DbUser = {
      id: userId,
      name,
      email: email.toLowerCase(),
      passwordHash,
      createdAt: new Date().toISOString()
    };

    await createUser(newUser);

    const token = server.jwt.sign({ id: userId, email: newUser.email, name: newUser.name });
    return {
      success: true,
      token,
      user: { id: userId, email: newUser.email, name: newUser.name }
    };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Registration failed: ${err.message || err}` };
  }
});

// 2. Login
server.post<{ Body: { email?: string; password?: string } }>("/auth/login", async (request, reply) => {
  const { email, password } = request.body;
  if (!email || !password) {
    reply.status(400);
    return { error: "Missing email or password." };
  }

  try {
    const user = await getUserByEmail(email);
    if (!user) {
      reply.status(401);
      return { error: "Invalid email or password." };
    }

    const isMatch = await comparePassword(password, user.passwordHash);
    if (!isMatch) {
      reply.status(401);
      return { error: "Invalid email or password." };
    }

    const token = server.jwt.sign({ id: user.id, email: user.email, name: user.name });
    return {
      success: true,
      token,
      user: { id: user.id, email: user.email, name: user.name }
    };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Login failed: ${err.message || err}` };
  }
});

// 3. Current User Profile
server.get("/auth/me", { onRequest: [server.authenticate] }, async (request) => {
  return { success: true, user: request.user };
});

// Conversations REST Endpoints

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
server.post<{ Body: { title: string; repoId: string } }>("/auth/conversations", { onRequest: [server.authenticate] }, async (request: any, reply) => {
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
      refs: m.refs ? JSON.parse(m.refs) : []
    }));

    return { success: true, messages };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch messages: ${err.message || err}` };
  }
});

// 4. Send a new message inside a conversation and get AI response
server.post<{ Params: { id: string }; Body: { query: string } }>("/auth/conversations/:id/messages", { onRequest: [server.authenticate] }, async (request: any, reply) => {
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

    // Run AI QA Engine
    const answer = await askQuestion(query, repoId);

    // Extract citations
    const refRegex = /\[Context #(\d+)\]/g;
    let match;
    const seen = new Set<string>();
    const citations: any[] = [];
    const searchResults = await hybridSearch(query, 5, repoId);
    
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

// 1. Root / health check
server.get("/", async () => {
  return { status: "OK", service: "Codebase Intelligence Platform (MySQL Mode)" };
});

// 2. Ingest and index a repository path
server.post<{ Body: { path: string } }>("/index", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { path: repoPath } = request.body;
  if (!repoPath) {
    reply.status(400);
    return { error: "Missing required parameter 'path' in body." };
  }

  try {
    await indexRepository(repoPath, request.user.id);
    return { success: true, message: `Successfully indexed repository at ${repoPath}` };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to index repository: ${err.message || err}` };
  }
});

// 3. Search codebase (hybrid search)
server.get<{ Querystring: { q: string; repoId?: string } }>("/search", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { q: query, repoId } = request.query;
  if (!query) {
    reply.status(400);
    return { error: "Missing required query parameter 'q'." };
  }

  try {
    // Verify ownership if repoId is provided
    if (repoId) {
      const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [repoId]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own this repository." };
      }
    }

    const results = await hybridSearch(query, 15, repoId);

    // Filter results to only nodes belonging to user's repositories
    const filteredResults = [];
    for (const r of results) {
      const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [r.node.repoId || ""]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;
      if (isOwner) {
        filteredResults.push(r);
      }
    }

    const topResults = filteredResults.slice(0, 5);

    // Format JSON output safe for client response
    const safeResults = topResults.map(r => ({
      node: {
        id: r.node.id,
        type: r.node.type,
        name: r.node.name,
        filePath: r.node.filePath,
        startLine: r.node.startLine,
        endLine: r.node.endLine,
        content: r.node.content
      },
      score: r.score,
      relatedNodes: r.relatedNodes.map(rn => ({
        id: rn.node.id,
        type: rn.node.type,
        name: rn.node.name,
        filePath: rn.node.filePath,
        edgeType: rn.edgeType,
        direction: rn.direction
      }))
    }));
    return { success: true, results: safeResults };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Search failed: ${err.message || err}` };
  }
});

// 4. Ask a question (Claude Q&A with citations)
server.post<{ Body: { query: string; repoId?: string } }>("/query", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { query, repoId } = request.body;
  if (!query) {
    reply.status(400);
    return { error: "Missing required parameter 'query' in body." };
  }

  try {
    // Verify ownership if repoId is provided
    if (repoId) {
      const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [repoId]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own this repository." };
      }
    } else {
      reply.status(400);
      return { error: "Missing required parameter 'repoId' (Queries must specify a repository)." };
    }

    const answer = await askQuestion(query, repoId);
    return { success: true, answer };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to process query: ${err.message || err}` };
  }
});

// 5. Get file content/segment for Q&A citations
server.get<{ Querystring: { path: string; start?: string; end?: string } }>("/file", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { path: filePath, start, end } = request.query;
  if (!filePath) {
    reply.status(400);
    return { error: "Missing required query parameter 'path'." };
  }

  try {
    const absolutePath = path.resolve(filePath);
    if (!fs.existsSync(absolutePath)) {
      reply.status(404);
      return { error: `File not found: ${absolutePath}` };
    }

    // Verify user owns repository containing this file
    const rows = await executeQuery("SELECT repoId FROM nodes WHERE type = 'file' AND (filePath = ? OR filePath = ?)", [filePath, absolutePath]);
    const repoId = rows.length > 0 ? rows[0].repoId : "";

    if (repoId) {
      const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [repoId]);
      const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

      if (!isOwner) {
        reply.status(403);
        return { error: "Forbidden: You do not own the repository containing this file." };
      }
    }

    const content = fs.readFileSync(absolutePath, "utf-8");
    if (start) {
      const lines = content.split("\n");
      const startIdx = Math.max(0, parseInt(start, 10) - 1);
      const endIdx = end ? Math.min(lines.length, parseInt(end, 10)) : lines.length;
      return { success: true, content: lines.slice(startIdx, endIdx).join("\n") };
    }
    return { success: true, content };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to read file: ${err.message || err}` };
  }
});

// 6. Get all repositories
server.get("/repositories", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  try {
    const repos = await executeQuery("SELECT * FROM repositories WHERE userId = ? ORDER BY lastIndexed DESC", [request.user.id]);
    return { success: true, repositories: repos };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch repositories: ${err.message || err}` };
  }
});

// 7. Get single repository
server.get<{ Params: { id: string } }>("/repositories/:id", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { id } = request.params;
  try {
    const rows = await executeQuery("SELECT * FROM repositories WHERE id = ? AND userId = ?", [id, request.user.id]);
    const repo = rows.length > 0 ? rows[0] : null;

    if (!repo) {
      reply.status(404);
      return { error: `Repository not found: ${id}` };
    }
    return { success: true, repository: repo };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch repository: ${err.message || err}` };
  }
});

// 8. Delete repository
server.delete<{ Params: { id: string } }>("/repositories/:id", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { id } = request.params;
  try {
    // Verify ownership first
    const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [id]);
    const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

    if (!isOwner) {
      reply.status(403);
      return { error: "Forbidden: You do not own this repository." };
    }

    await executeQuery("DELETE FROM vectors WHERE repoId = ?", [id]);
    await executeQuery(`
      DELETE FROM edges 
      WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) 
         OR target IN (SELECT id FROM nodes WHERE repoId = ?)
    `, [id, id]);
    await executeQuery("DELETE FROM nodes WHERE repoId = ?", [id]);
    await executeQuery("DELETE FROM repositories WHERE id = ?", [id]);

    return { success: true, message: `Successfully deleted repository ${id}` };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to delete repository: ${err.message || err}` };
  }
});

// 9. Get repository files list
server.get<{ Params: { id: string } }>("/repositories/:id/files", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { id } = request.params;
  try {
    // Verify ownership first
    const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [id]);
    const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

    if (!isOwner) {
      reply.status(403);
      return { error: "Forbidden: You do not own this repository." };
    }

    const files = await executeQuery("SELECT id, name, filePath FROM nodes WHERE repoId = ? AND type = 'file'", [id]);
    return { success: true, files };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch repository files: ${err.message || err}` };
  }
});

// 10. Get repository dependency graph
server.get<{ Params: { id: string } }>("/repositories/:id/graph", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { id } = request.params;
  try {
    // Verify ownership first
    const checkRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [id]);
    const isOwner = checkRows.length > 0 && checkRows[0].userId === request.user.id;

    if (!isOwner) {
      reply.status(403);
      return { error: "Forbidden: You do not own this repository." };
    }

    // Fetch all nodes belonging to this repo
    const nodes = await executeQuery("SELECT id, type, name, filePath FROM nodes WHERE repoId = ?", [id]);

    // Fetch all edges where source and target are nodes in this repo
    const edges = await executeQuery(`
      SELECT e.source, e.target, e.type 
      FROM edges e
      JOIN nodes n1 ON e.source = n1.id
      JOIN nodes n2 ON e.target = n2.id
      WHERE n1.repoId = ? AND n2.repoId = ?
    `, [id, id]);

    return { success: true, nodes, edges };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch repository graph: ${err.message || err}` };
  }
});

// 10. Get system-wide codebase statistics
server.get("/stats", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  try {
    // Count repositories for this user
    const repoCountRow = await executeQuery("SELECT COUNT(*) as count FROM repositories WHERE userId = ?", [request.user.id]);
    const repoCount = repoCountRow[0]?.count || 0;

    // Count nodes, edges, vectors, files belonging to this user's repositories
    const nodeCountRow = await executeQuery(`
      SELECT COUNT(*) as count FROM nodes 
      WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?)
    `, [request.user.id]);
    const nodeCount = nodeCountRow[0]?.count || 0;

    const edgeCountRow = await executeQuery(`
      SELECT COUNT(*) as count FROM edges 
      WHERE source IN (SELECT id FROM nodes WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?))
    `, [request.user.id]);
    const edgeCount = edgeCountRow[0]?.count || 0;

    const fileCountRow = await executeQuery(`
      SELECT COUNT(DISTINCT filePath) as count FROM nodes 
      WHERE type = 'file' AND repoId IN (SELECT id FROM repositories WHERE userId = ?)
    `, [request.user.id]);
    const fileCount = fileCountRow[0]?.count || 0;

    const vectorCountRow = await executeQuery(`
      SELECT COUNT(*) as count FROM vectors 
      WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?)
    `, [request.user.id]);
    const vectorCount = vectorCountRow[0]?.count || 0;

    // Get DB size
    let dbSize = 0;
    try {
      const sizeRow = await executeQuery(`
        SELECT SUM(data_length + index_length) AS size 
        FROM information_schema.TABLES 
        WHERE table_schema = ?
      `, [process.env.MYSQL_DATABASE || "cip_db"]);
      dbSize = sizeRow[0]?.size || 0;
    } catch (e) {
      dbSize = 0;
    }

    // Dynamic language mix from file names
    const fileRows = await executeQuery(`
      SELECT filePath FROM nodes 
      WHERE type = 'file' AND repoId IN (SELECT id FROM repositories WHERE userId = ?)
    `, [request.user.id]);

    const extCounts: Record<string, number> = {};
    let totalFiles = 0;
    fileRows.forEach((row: any) => {
      const ext = path.extname(row.filePath).toLowerCase();
      const lang = ext === ".ts" || ext === ".tsx" ? "TypeScript" :
                   ext === ".js" || ext === ".jsx" ? "JavaScript" :
                   ext === ".py" ? "Python" :
                   ext === ".rs" ? "Rust" :
                   ext === ".go" ? "Go" : "Other";
      extCounts[lang] = (extCounts[lang] || 0) + 1;
      totalFiles++;
    });

    const languages = Object.entries(extCounts).map(([name, count]) => ({
      name,
      value: totalFiles > 0 ? Math.round((count / totalFiles) * 100) : 0,
      color: name === "TypeScript" ? "#6366f1" : // Match UI Indigo
             name === "JavaScript" ? "#f1e05a" : // Yellow
             name === "Python" ? "#3572A5" : // Blue
             name === "Rust" ? "#dea584" : // Rust orange
             name === "Go" ? "#00ADD8" : "#8b949e"
    })).sort((a, b) => b.value - a.value);

    // Count conversations for this user
    const convCountRow = await executeQuery("SELECT COUNT(*) as count FROM conversations WHERE userId = ?", [request.user.id]);
    const convCount = convCountRow[0]?.count || 0;

    // Count messages inside conversations owned by this user
    const msgCountRow = await executeQuery(`
      SELECT COUNT(*) as count FROM messages 
      WHERE conversationId IN (SELECT id FROM conversations WHERE userId = ?)
    `, [request.user.id]);
    const msgCount = msgCountRow[0]?.count || 0;

    // Fetch the 5 most recent user queries
    const recentQueries = await executeQuery(`
      SELECT content, createdAt FROM messages 
      WHERE role = 'user' 
        AND conversationId IN (SELECT id FROM conversations WHERE userId = ?)
      ORDER BY createdAt DESC LIMIT 5
    `, [request.user.id]);

    const formattedRecentQueries = recentQueries.map((row: any) => ({
      q: row.content,
      createdAt: row.createdAt
    }));

    // Fetch citation reference aggregates
    const refsRows = await executeQuery(`
      SELECT refs FROM messages 
      WHERE role = 'assistant' 
        AND conversationId IN (SELECT id FROM conversations WHERE userId = ?)
        AND refs IS NOT NULL AND refs != '[]'
    `, [request.user.id]);

    const fileCitationCounts: Record<string, number> = {};
    refsRows.forEach((row: any) => {
      try {
        const parsedRefs = JSON.parse(row.refs || "[]");
        parsedRefs.forEach((ref: any) => {
          if (ref.file) {
            const fileName = path.basename(ref.file);
            fileCitationCounts[fileName] = (fileCitationCounts[fileName] || 0) + 1;
          }
        });
      } catch (e) {
        // ignore
      }
    });

    const topCitations = Object.entries(fileCitationCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    return {
      success: true,
      stats: {
        repositories: repoCount,
        files: fileCount,
        nodes: nodeCount,
        edges: edgeCount,
        embeddings: vectorCount,
        dbSizeBytes: dbSize,
        languages,
        conversations: convCount,
        messages: msgCount,
        recentQueries: formattedRecentQueries,
        topCitations,
        lastIndexed: new Date().toLocaleTimeString(),
      }
    };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to fetch stats: ${err.message || err}` };
  }
});

// 11. Get settings config
server.get("/settings", { onRequest: [server.authenticate] }, async (request, reply) => {
  return {
    success: true,
    settings: {
      llmProvider: process.env.LLM_PROVIDER || "gemini",
      geminiModel: process.env.GEMINI_MODEL || "gemini-2.0-flash",
      groqModel: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      hasGeminiKey: !!process.env.GEMINI_API_KEY,
      hasGroqKey: !!process.env.GROQ_API_KEY,
      hasVoyageKey: !!process.env.VOYAGE_API_KEY,
      hasOpenaiKey: !!process.env.OPENAI_API_KEY,
    }
  };
});

// 12. Save settings config to .env and process.env
server.post<{ Body: { llmProvider?: string; geminiModel?: string; groqModel?: string; geminiKey?: string; groqKey?: string; voyageKey?: string; openaiKey?: string } }>("/settings", { onRequest: [server.authenticate] }, async (request: any, reply) => {
  const { llmProvider, geminiModel, groqModel, geminiKey, groqKey, voyageKey, openaiKey } = request.body;
  
  try {
    const envPath = path.resolve(".env");
    let envContent = "";
    if (fs.existsSync(envPath)) {
      envContent = fs.readFileSync(envPath, "utf-8");
    }

    const updateEnvVar = (key: string, value: string) => {
      const regex = new RegExp(`^${key}=.*$`, "m");
      if (regex.test(envContent)) {
        envContent = envContent.replace(regex, `${key}=${value}`);
      } else {
        envContent += `\n${key}=${value}`;
      }
      process.env[key] = value;
    };

    if (llmProvider) updateEnvVar("LLM_PROVIDER", llmProvider);
    if (geminiModel) updateEnvVar("GEMINI_MODEL", geminiModel);
    if (groqModel) updateEnvVar("GROQ_MODEL", groqModel);
    if (geminiKey) updateEnvVar("GEMINI_API_KEY", geminiKey);
    if (groqKey) updateEnvVar("GROQ_API_KEY", groqKey);
    if (voyageKey) updateEnvVar("VOYAGE_API_KEY", voyageKey);
    if (openaiKey) updateEnvVar("OPENAI_API_KEY", openaiKey);

    fs.writeFileSync(envPath, envContent.trim() + "\n");
    return { success: true, message: "Settings updated successfully." };
  } catch (err: any) {
    server.log.error(err);
    reply.status(500);
    return { error: `Failed to save settings: ${err.message || err}` };
  }
});

/**
 * Starts the Fastify server.
 */
async function start() {
  try {
    // Ensure MySQL DB connection and schemas are ready before listening
    await initDb();

    await server.listen({ port: PORT, host: HOST });
    console.log(`\n=========================================`);
    console.log(`Fastify API Server running on http://${HOST}:${PORT} (MySQL Mode)`);
    console.log(`=========================================\n`);
  } catch (err) {
    console.error("FATAL STARTUP ERROR EXCEPTION THROWN:");
    console.error(err);
    server.log.error(err);
    process.exit(1);
  }
}

start();
