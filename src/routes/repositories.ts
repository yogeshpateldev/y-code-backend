import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/mysql.js";

export default async function repositoryRoutes(server: FastifyInstance) {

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

}
