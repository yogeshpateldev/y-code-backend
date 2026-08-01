import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/mysql.js";

export default async function adminRoutes(server: FastifyInstance) {

  // 1. Get system-wide admin stats
  server.get("/admin/stats", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} (ID: ${request.user.id}) requested system-wide statistics.`);
      const userCountRow = await executeQuery("SELECT COUNT(*) as count FROM users");
      const repoCountRow = await executeQuery("SELECT COUNT(*) as count FROM repositories");
      const nodeCountRow = await executeQuery("SELECT COUNT(*) as count FROM nodes");
      const edgeCountRow = await executeQuery("SELECT COUNT(*) as count FROM edges");
      const vectorCountRow = await executeQuery("SELECT COUNT(*) as count FROM vectors");
      const convCountRow = await executeQuery("SELECT COUNT(*) as count FROM conversations");
      const msgCountRow = await executeQuery("SELECT COUNT(*) as count FROM messages");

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

      return {
        success: true,
        stats: {
          users: userCountRow[0]?.count || 0,
          repositories: repoCountRow[0]?.count || 0,
          nodes: nodeCountRow[0]?.count || 0,
          edges: edgeCountRow[0]?.count || 0,
          embeddings: vectorCountRow[0]?.count || 0,
          conversations: convCountRow[0]?.count || 0,
          messages: msgCountRow[0]?.count || 0,
          dbSizeBytes: dbSize,
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch admin stats: ${err.message || err}` };
    }
  });

  // 2. Get list of all users with stats
  server.get("/admin/users", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} requested user directory catalog.`);
      const users = await executeQuery(`
        SELECT 
          u.id, 
          u.name, 
          u.email, 
          u.role, 
          u.createdAt,
          (SELECT COUNT(*) FROM repositories r WHERE r.userId = u.id) as repoCount,
          (SELECT COUNT(*) FROM conversations c WHERE c.userId = u.id) as convCount
        FROM users u
        ORDER BY u.createdAt DESC
      `);
      return { success: true, users };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch users: ${err.message || err}` };
    }
  });

  // 3. Update user role
  server.put<{ Params: { id: string }; Body: { role: string } }>("/admin/users/:id/role", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    const { id } = request.params;
    const { role } = request.body;

    if (role !== "admin" && role !== "user") {
      reply.status(400);
      return { error: "Invalid role. Role must be 'admin' or 'user'." };
    }

    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} requested role change for user ID: ${id} to: '${role}'.`);
      if (id === request.user.id && role !== "admin") {
        reply.status(400);
        return { error: "Security restriction: You cannot demote yourself from admin role." };
      }

      const rows = await executeQuery("SELECT id FROM users WHERE id = ?", [id]);
      if (rows.length === 0) {
        reply.status(404);
        return { error: "User not found." };
      }

      await executeQuery("UPDATE users SET role = ? WHERE id = ?", [role, id]);
      return { success: true, message: `User role updated to '${role}' successfully.` };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to update user role: ${err.message || err}` };
    }
  });

  // 4. Delete user (and all associated repositories, vectors, nodes)
  server.delete<{ Params: { id: string } }>("/admin/users/:id", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    const { id } = request.params;

    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} requested deletion of user account ID: ${id}.`);
      if (id === request.user.id) {
        reply.status(400);
        return { error: "Security restriction: You cannot delete your own admin account." };
      }

      const rows = await executeQuery("SELECT id FROM users WHERE id = ?", [id]);
      if (rows.length === 0) {
        reply.status(404);
        return { error: "User not found." };
      }

      const repos = await executeQuery("SELECT id FROM repositories WHERE userId = ?", [id]);
      for (const repo of repos) {
        await executeQuery("DELETE FROM vectors WHERE repoId = ?", [repo.id]);
        await executeQuery(`
          DELETE FROM edges 
          WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) 
             OR target IN (SELECT id FROM nodes WHERE repoId = ?)
        `, [repo.id, repo.id]);
        await executeQuery("DELETE FROM nodes WHERE repoId = ?", [repo.id]);
        await executeQuery("DELETE FROM repositories WHERE id = ?", [repo.id]);
      }

      await executeQuery("DELETE FROM users WHERE id = ?", [id]);

      return { success: true, message: "User and all associated repositories/metadata deleted successfully." };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to delete user: ${err.message || err}` };
    }
  });

  // 5. Get list of all repositories system-wide
  server.get("/admin/repositories", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} requested repository catalog list.`);
      const repos = await executeQuery(`
        SELECT 
          r.id, 
          r.name, 
          r.owner, 
          r.path, 
          r.status, 
          r.language, 
          r.stars, 
          r.files, 
          r.nodes, 
          r.edges, 
          r.lastIndexed, 
          r.description,
          u.name as ownerName,
          u.email as ownerEmail
        FROM repositories r
        LEFT JOIN users u ON r.userId = u.id
        ORDER BY r.lastIndexed DESC
      `);
      return { success: true, repositories: repos };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch admin repositories: ${err.message || err}` };
    }
  });

  // 6. Delete repository system-wide
  server.delete<{ Params: { id: string } }>("/admin/repositories/:id", { onRequest: [server.authenticateAdmin] }, async (request, reply) => {
    const { id } = request.params;
    try {
      server.log.info(`[ADMIN] Administrator ${request.user.email} requested deletion of repository index ID: ${id}.`);
      const checkRows = await executeQuery("SELECT id FROM repositories WHERE id = ?", [id]);
      if (checkRows.length === 0) {
        reply.status(404);
        return { error: `Repository not found: ${id}` };
      }

      await executeQuery("DELETE FROM vectors WHERE repoId = ?", [id]);
      await executeQuery(`
        DELETE FROM edges 
        WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) 
           OR target IN (SELECT id FROM nodes WHERE repoId = ?)
      `, [id, id]);
      await executeQuery("DELETE FROM nodes WHERE repoId = ?", [id]);
      await executeQuery("DELETE FROM repositories WHERE id = ?", [id]);

      return { success: true, message: `Successfully deleted repository ${id} by administrator.` };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to delete repository: ${err.message || err}` };
    }
  });

}
