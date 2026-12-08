import fastify from "fastify";
import fastifyJwt from "@fastify/jwt";
import cors from "@fastify/cors";
import * as dotenv from "dotenv";
import { initDb } from "./db/postgres.js";

// Middleware
import authMiddleware from "./middleware/auth.js";

// Route modules
import authRoutes from "./routes/auth.js";
import githubRoutes from "./routes/github.js";
import notificationRoutes from "./routes/notifications.js";
import conversationRoutes from "./routes/conversations.js";
import coreRoutes from "./routes/core.js";
import repositoryRoutes from "./routes/repositories.js";
import settingsRoutes from "./routes/settings.js";
import adminRoutes from "./routes/admin.js";
import analyticsRoutes from "./routes/analytics.js";

dotenv.config();

const DEFAULT_JWT_SECRET = "super-secret-key-change-me-in-production";
const isProduction = process.env.NODE_ENV === "production";

if (isProduction && (!process.env.JWT_SECRET || process.env.JWT_SECRET === DEFAULT_JWT_SECRET)) {
  console.error("FATAL: Set a strong JWT_SECRET environment variable before running in production.");
  process.exit(1);
}

// Extend Fastify types
declare module "@fastify/jwt" {
  interface FastifyJWT {
    user: {
      id: string;
      email: string;
      name: string;
      role?: string;
    };
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: any;
    authenticateAdmin: any;
  }
}

const server = fastify({
  logger: {
    transport: {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "SYS:standard",
        ignore: "pid,hostname",
      },
    },
  },
});

// Register global error handler
server.setErrorHandler((error, request, reply) => {
  if (error.validation) {
    reply.status(400).send({
      error: error.message
    });
    return;
  }
  const statusCode = error.statusCode || 500;
  server.log.error(error);
  reply.status(statusCode).send({
    error: error.message || "An unexpected error occurred."
  });
});

// Register CORS plugin
server.register(cors, {
  origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"]
});

// Register JWT plugin
server.register(fastifyJwt, {
  secret: process.env.JWT_SECRET || DEFAULT_JWT_SECRET
});

// Register auth middleware (authenticate + authenticateAdmin decorators)
server.register(authMiddleware);

// Register all route modules
server.register(authRoutes);
server.register(githubRoutes);
server.register(notificationRoutes);
server.register(conversationRoutes);
server.register(coreRoutes);
server.register(repositoryRoutes);
server.register(settingsRoutes);
server.register(adminRoutes);
server.register(analyticsRoutes);

const PORT = parseInt(process.env.PORT || "3000", 10);
// Use 0.0.0.0 in cloud hosting to allow external load balancer connections
const HOST = process.env.PORT ? "0.0.0.0" : (process.env.HOST || "127.0.0.1");

/**
 * Starts the Fastify server.
 */
async function start() {
  try {
    // Ensure PostgreSQL DB connection and schemas are ready before listening
    await initDb();

    await server.listen({ port: PORT, host: HOST });
    console.log(`\n=========================================`);
    console.log(`Fastify API Server running on http://${HOST}:${PORT} (PostgreSQL Mode)`);
    console.log(`=========================================\n`);
  } catch (err) {
    console.error("FATAL STARTUP ERROR EXCEPTION THROWN:");
    console.error(err);
    server.log.error(err);
    process.exit(1);
  }
}

start();
