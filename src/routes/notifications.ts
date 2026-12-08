import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/postgres.js";

export default async function notificationRoutes(server: FastifyInstance) {

  // 7. Get Notifications for active user
  server.get("/auth/notifications", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      const userId = request.user.id;
      const notifications = await executeQuery(
        "SELECT id, userId, message, isRead, createdAt FROM notifications WHERE userId = ? ORDER BY id DESC LIMIT 50",
        [userId]
      );
      return { success: true, notifications };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { success: false, error: `Failed to fetch notifications: ${err.message || err}` };
    }
  });

  // 8. Mark all notifications as read for active user
  server.post("/auth/notifications/read", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      const userId = request.user.id;
      await executeQuery(
        "UPDATE notifications SET isRead = 1 WHERE userId = ?",
        [userId]
      );
      return { success: true };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { success: false, error: `Failed to mark notifications as read: ${err.message || err}` };
    }
  });

}
