import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/postgres.js";
import { indexRepository } from "../indexer/index.js";
import { hybridSearch } from "../retriever/search.js";
import { askQuestion } from "../qa/reasoner.js";
import { generateRepoId } from "../lib/repo-id.js";
import { indexRepoSchema, searchSchema, querySchema, fileSchema } from "../schemas/index.js";
import * as path from "path";
import * as fs from "fs";

export default async function coreRoutes(server: FastifyInstance) {

  // 1. Root / health check
  server.get("/", async () => {
    return { status: "OK", service: "Codebase Intelligence Platform (PostgreSQL Mode)" };
  });

  // 2. Ingest and index a repository path
  server.post<{ Body: { path: string } }>("/index", { onRequest: [server.authenticate], schema: indexRepoSchema }, async (request: any, reply) => {
    const { path: repoPath } = request.body;
    if (!repoPath) {
      reply.status(400);
      return { error: "Missing required parameter 'path' in body." };
    }

    try {
      const repoId = await indexRepository(repoPath, request.user.id);
      return { success: true, repoId, message: `Successfully indexed repository at ${repoPath}` };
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
      const normalizedPath = filePath.replace(/\\/g, "/");

      // Fetch user's owned repositories
      const userRepos = await executeQuery("SELECT id, path FROM repositories WHERE userId = ?", [request.user.id]);
      if (userRepos.length === 0) {
        reply.status(403);
        return { error: "Forbidden: No repositories owned by user." };
      }

      const userRepoIds = new Set(userRepos.map((r: any) => r.id));
      let matchedRepo: any = null;
      let targetAbsolutePath: string | null = null;

      // 1. Check exact match or suffix match in nodes table
      const rows = await executeQuery(
        "SELECT repoId, filePath FROM nodes WHERE type = 'file' AND (filePath = ? OR filePath = ? OR filePath LIKE ?)",
        [filePath, absolutePath, `%${normalizedPath}`]
      );

      const validNode = rows.find((r: any) => userRepoIds.has(r.repoId));
      if (validNode) {
        matchedRepo = userRepos.find((r: any) => r.id === validNode.repoId);
        targetAbsolutePath = validNode.filePath;
      } else {
        // 2. Check candidate paths relative to user's repository root directories
        for (const repo of userRepos) {
          const candidatePath = path.resolve(repo.path as string, filePath);
          if (fs.existsSync(candidatePath)) {
            matchedRepo = repo;
            targetAbsolutePath = candidatePath;
            break;
          }
        }
      }

      if (!targetAbsolutePath || !fs.existsSync(targetAbsolutePath)) {
        reply.status(404);
        return { error: `File not found in any indexed repository: ${filePath}` };
      }

      const repoRoot = path.resolve(matchedRepo.path as string);
      const normalizedTarget = path.resolve(targetAbsolutePath);
      const withinRepo =
        normalizedTarget === repoRoot ||
        normalizedTarget.startsWith(repoRoot + path.sep);
      if (!withinRepo) {
        reply.status(403);
        return { error: "Forbidden: File path is outside repository root." };
      }

      const content = fs.readFileSync(normalizedTarget, "utf-8");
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
