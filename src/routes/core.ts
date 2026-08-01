import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/mysql.js";
import { indexRepository } from "../indexer/index.js";
import { hybridSearch } from "../retriever/search.js";
import { askQuestion } from "../qa/reasoner.js";
import { indexRepoSchema, searchSchema, querySchema, fileSchema } from "../schemas/index.js";
import * as path from "path";
import * as fs from "fs";

export default async function coreRoutes(server: FastifyInstance) {

  // 1. Root / health check
  server.get("/", async () => {
    return { status: "OK", service: "Codebase Intelligence Platform (MySQL Mode)" };
  });

  // 2. Ingest and index a repository path
  server.post<{ Body: { path: string } }>("/index", { onRequest: [server.authenticate], schema: indexRepoSchema }, async (request: any, reply) => {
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
  server.get<{ Querystring: { q: string; repoId?: string } }>("/search", { onRequest: [server.authenticate], schema: searchSchema }, async (request: any, reply) => {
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
  server.post<{ Body: { query: string; repoId?: string } }>("/query", { onRequest: [server.authenticate], schema: querySchema }, async (request: any, reply) => {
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
  server.get<{ Querystring: { path: string; start?: string; end?: string } }>("/file", { onRequest: [server.authenticate], schema: fileSchema }, async (request: any, reply) => {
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

}
