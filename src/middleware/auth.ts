import { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { executeQuery } from "../db/postgres.js";

/**
 * Registers the `authenticate` and `authenticateAdmin` decorators on the Fastify instance.
 * Wrapped with fastify-plugin so decorators are available globally (not encapsulated).
 */
async function authMiddlewarePlugin(server: FastifyInstance) {
  // Regular user authentication — verifies JWT token
  server.decorate("authenticate", async (request: any, reply: any) => {
    try {
      await request.jwtVerify();
    } catch (err) {
      reply.status(401).send({ error: "Unauthorized: Invalid or missing token." });
      return;
    }
  });

  // Admin authentication — verifies JWT + checks admin role in DB
  server.decorate("authenticateAdmin", async (request: any, reply: any) => {
    try {
      await request.jwtVerify();
      const userId = request.user.id;
      const rows = await executeQuery("SELECT role FROM users WHERE id = ?", [userId]);
      const role = rows.length > 0 ? rows[0].role : null;
      if (role !== "admin") {
        server.log.warn(`[SECURITY] Non-admin user ${request.user.email} (ID: ${userId}) attempted to access admin endpoint ${request.method} ${request.url}`);
        reply.status(403).send({ error: "Forbidden: Admin access required." });
        return;
      }
    } catch (err: any) {
      server.log.warn(`[SECURITY] Anonymous or invalid access attempt on admin endpoint ${request.method} ${request.url}: ${err.message || err}`);
      reply.status(401).send({ error: "Unauthorized: Invalid or missing token." });
      return;
    }
  });
}

export default fp(authMiddlewarePlugin);
