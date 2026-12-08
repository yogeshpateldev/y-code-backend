import { Pool, PoolConfig, types } from "pg";
import * as dotenv from "dotenv";

dotenv.config();

// Parse PostgreSQL BIGINT / INT8 (OID 20) as JavaScript numbers so COUNT(*), SUM(), and expiresAt match MySQL behavior
types.setTypeParser(20, (val: string) => parseInt(val, 10));

let pool: Pool | null = null;

export interface DbNode {
  id: string;
  repoId?: string;
  type: "file" | "function" | "class" | "interface" | "import" | "export";
  name: string;
  filePath: string;
  startLine: number;
  endLine: number;
  content: string;
}

export interface DbEdge {
  source: string;
  target: string;
  type: string;
}

export interface DbVector {
  node_id: string;
  repoId?: string;
  embedding: number[];
  filePath: string;
  content: string;
}

export interface DbRepository {
  id: string;
  name: string;
  owner: string;
  path: string;
  status: string;
  language: string;
  stars: number;
  files: number;
  nodes: number;
  edges: number;
  lastIndexed: string;
  description: string;
  logs?: string;
  userId?: string;
}

export interface DbUser {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  githubId?: string;
  githubAccessToken?: string;
  createdAt: string;
  role?: string;
}

export interface DbConversation {
  id: string;
  userId: string;
  repoId: string;
  title: string;
  createdAt: string;
}

export interface DbMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  refs: string; // JSON serialized citations list
  createdAt: string;
}

const CAMEL_CASE_MAP: Record<string, string> = {
  passwordhash: "passwordHash",
  githubid: "githubId",
  githubaccesstoken: "githubAccessToken",
  createdat: "createdAt",
  deletedreposcount: "deletedReposCount",
  expiresat: "expiresAt",
  lastindexed: "lastIndexed",
  userid: "userId",
  repoid: "repoId",
  conversationid: "conversationId",
  isread: "isRead",
  filepath: "filePath",
  startline: "startLine",
  endline: "endLine",
  rulename: "ruleName",
  commitscount: "commitsCount",
  contributorscount: "contributorsCount",
  lastcommitdate: "lastCommitDate",
  recentcommitfrequency: "recentCommitFrequency",
  contributiondistribution: "contributionDistribution",
  isunused: "isUnused",
  linescount: "linesCount",
  commentlines: "commentLines",
  similaritygroup: "similarityGroup",
  edgetype: "edgeType",
  repocount: "repoCount",
  convcount: "convCount",
  ownername: "ownerName",
  owneremail: "ownerEmail",
  answercontent: "answerContent",
  reponame: "repoName",
  repoowner: "repoOwner",
};

function normalizeRow<T = Record<string, any>>(row: Record<string, any>): T {
  const normalized: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    const mappedKey = CAMEL_CASE_MAP[key] || key;
    normalized[mappedKey] = value;
  }
  return normalized as T;
}

/**
 * Converts MySQL-style `?` parameter placeholders to PostgreSQL `$1, $2, ...`
 * while ignoring `?` characters inside single- or double-quoted literals.
 */
function convertPlaceholders(sql: string): string {
  let result = "";
  let paramIndex = 1;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const prev = i > 0 ? sql[i - 1] : "";

    if (ch === "'" && !inDoubleQuote && prev !== "\\") {
      inSingleQuote = !inSingleQuote;
      result += ch;
    } else if (ch === '"' && !inSingleQuote && prev !== "\\") {
      inDoubleQuote = !inDoubleQuote;
      result += ch;
    } else if (ch === "?" && !inSingleQuote && !inDoubleQuote) {
      result += `$${paramIndex++}`;
    } else {
      result += ch;
    }
  }

  return result;
}

/**
 * Helper to parse and sanitize PostgreSQL configuration from environment variables or DATABASE_URL.
 */
export function getDbConfig(): PoolConfig & { host: string; port: number; database: string } {
  let host = process.env.PGHOST || process.env.POSTGRES_HOST || "127.0.0.1";
  let port = parseInt(process.env.PGPORT || process.env.POSTGRES_PORT || "5432", 10);
  let user = process.env.PGUSER || process.env.POSTGRES_USER || "postgres";
  let password = process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || "";
  let database = process.env.PGDATABASE || process.env.POSTGRES_DATABASE || "cip_db";
  let ssl: PoolConfig["ssl"] = undefined;

  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_URI;
  if (url) {
    try {
      const cleanUrl = url.trim().replace(/^['"]|['"]$/g, "");
      const parsed = new URL(
        cleanUrl.startsWith("postgres://") || cleanUrl.startsWith("postgresql://")
          ? cleanUrl
          : `postgresql://${cleanUrl}`
      );
      if (parsed.hostname) host = parsed.hostname;
      if (parsed.port) port = parseInt(parsed.port, 10);
      if (parsed.username) user = decodeURIComponent(parsed.username);
      if (parsed.password) password = decodeURIComponent(parsed.password);
      if (parsed.pathname && parsed.pathname.length > 1) {
        database = decodeURIComponent(parsed.pathname.slice(1).split("?")[0]);
      }
    } catch (e) {
      console.warn("Could not parse DATABASE_URL / POSTGRES_URL, falling back to individual variables:", e);
    }
  }

  host = (host || "127.0.0.1")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/^postgres(ql)?:\/\//, "")
    .replace(/^https?:\/\//, "");
  if (host.includes(":")) {
    const parts = host.split(":");
    host = parts[0];
    if (parts[1] && !isNaN(parseInt(parts[1], 10))) {
      port = parseInt(parts[1], 10);
    }
  }
  user = (user || "postgres").trim().replace(/^['"]|['"]$/g, "");
  password = typeof password === "string" ? password.trim().replace(/^['"]|['"]$/g, "") : password;
  database = (database || "cip_db").trim().replace(/^['"]|['"]$/g, "");

  const isLocal = host === "127.0.0.1" || host === "localhost";
  if (process.env.PGSSL === "true" || process.env.POSTGRES_SSL === "true" || !isLocal) {
    ssl = {
      rejectUnauthorized: false,
    };
  }

  return {
    host,
    port,
    user,
    password,
    database,
    ssl,
    max: 15,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };
}

/**
 * Returns the active connection pool, initializing it if necessary.
 */
export function getPool(): Pool {
  if (!pool) {
    const config = getDbConfig();
    pool = new Pool(config);
  }
  return pool;
}

/**
 * Executes a raw query on the pool and returns the resulting rows/records.
 */
export async function executeQuery(sql: string, params?: any[]): Promise<any> {
  const activePool = getPool();
  const pgSql = convertPlaceholders(sql);
  const result = await activePool.query(pgSql, params);
  return result.rows.map((row) => normalizeRow(row));
}

/**
 * Verifies that the target database is reachable and builds all tables in the correct dependency order.
 */
export async function initDb(): Promise<void> {
  const config = getDbConfig();
  const { host, port, database } = config;

  console.log(`Connecting to PostgreSQL on ${host}:${port} (database "${database}")...`);

  const activePool = getPool();

  try {
    await activePool.query("SELECT 1");
    console.log("PostgreSQL database verified. Seeding tables...");

    // 1. Users Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        passwordHash VARCHAR(255) NULL,
        githubId VARCHAR(255) UNIQUE DEFAULT NULL,
        githubAccessToken VARCHAR(255) DEFAULT NULL,
        createdAt VARCHAR(64) NOT NULL,
        role VARCHAR(64) DEFAULT 'user',
        deletedReposCount INT DEFAULT 0
      );
    `);

    // Run idempotent schema migrations for existing tables
    await activePool.query(`ALTER TABLE users ALTER COLUMN passwordHash DROP NOT NULL`).catch(() => {});
    await activePool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS githubId VARCHAR(255) UNIQUE DEFAULT NULL`);
    await activePool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS githubAccessToken VARCHAR(255) DEFAULT NULL`);
    await activePool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(64) DEFAULT 'user'`);
    await activePool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS deletedReposCount INT DEFAULT 0`);

    // 1b. Email OTPs Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS email_otps (
        email VARCHAR(255) PRIMARY KEY,
        otp VARCHAR(10) NOT NULL,
        expiresAt BIGINT NOT NULL
      );
    `);

    // 2. Repositories Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS repositories (
        id VARCHAR(255) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        owner VARCHAR(255) NOT NULL,
        path VARCHAR(1024) NOT NULL,
        status VARCHAR(64) NOT NULL,
        language VARCHAR(64) NOT NULL,
        stars INT DEFAULT 0,
        files INT DEFAULT 0,
        nodes INT DEFAULT 0,
        edges INT DEFAULT 0,
        lastIndexed VARCHAR(64),
        description TEXT,
        logs TEXT,
        userId VARCHAR(64) DEFAULT ''
      );
    `);

    // 3. Conversations Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS conversations (
        id VARCHAR(64) PRIMARY KEY,
        userId VARCHAR(64) NOT NULL,
        repoId VARCHAR(255) NOT NULL,
        title VARCHAR(255) NOT NULL,
        createdAt VARCHAR(64) NOT NULL,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
      );
    `);

    // 4. Messages Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id VARCHAR(64) PRIMARY KEY,
        conversationId VARCHAR(64) NOT NULL,
        role VARCHAR(64) NOT NULL,
        content TEXT NOT NULL,
        refs TEXT NOT NULL,
        createdAt VARCHAR(64) NOT NULL,
        FOREIGN KEY (conversationId) REFERENCES conversations(id) ON DELETE CASCADE
      );
    `);

    // 4b. Notifications Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        userId VARCHAR(64) NOT NULL,
        message VARCHAR(1024) NOT NULL,
        isRead SMALLINT DEFAULT 0,
        createdAt VARCHAR(64) NOT NULL,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
      );
    `);

    // 5. Nodes Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS nodes (
        id VARCHAR(255) PRIMARY KEY,
        repoId VARCHAR(255) DEFAULT '',
        type VARCHAR(64) NOT NULL,
        name VARCHAR(255) NOT NULL,
        filePath VARCHAR(1024) NOT NULL,
        startLine INT NOT NULL,
        endLine INT NOT NULL,
        content TEXT NOT NULL,
        FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
      );
    `);

    // 6. Edges Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS edges (
        source VARCHAR(255) NOT NULL,
        target VARCHAR(255) NOT NULL,
        type VARCHAR(64) NOT NULL,
        PRIMARY KEY (source, target, type),
        FOREIGN KEY (source) REFERENCES nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (target) REFERENCES nodes(id) ON DELETE CASCADE
      );
    `);

    // 7. Vectors Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS vectors (
        node_id VARCHAR(255) PRIMARY KEY,
        repoId VARCHAR(255) DEFAULT '',
        embedding TEXT NOT NULL,
        filePath VARCHAR(1024) NOT NULL,
        content TEXT NOT NULL,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
      );
    `);

    // 8. Security Findings Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS security_findings (
        id SERIAL PRIMARY KEY,
        repoId VARCHAR(255) NOT NULL,
        filePath VARCHAR(1024) NOT NULL,
        line INT NOT NULL,
        severity VARCHAR(64) NOT NULL,
        ruleName VARCHAR(255) NOT NULL,
        evidence TEXT NOT NULL,
        explanation TEXT NOT NULL,
        remediation TEXT NOT NULL,
        FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
      );
    `);

    // 9. Git Commit Analytics Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS git_analytics (
        id SERIAL PRIMARY KEY,
        repoId VARCHAR(255) NOT NULL,
        filePath VARCHAR(1024) NOT NULL,
        commitsCount INT NOT NULL,
        contributorsCount INT NOT NULL,
        lastCommitDate VARCHAR(64) NOT NULL,
        recentCommitFrequency VARCHAR(64) NOT NULL,
        contributionDistribution TEXT NOT NULL,
        UNIQUE (repoId, filePath),
        FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
      );
    `);

    // 10. AST Node Metrics Table
    await activePool.query(`
      CREATE TABLE IF NOT EXISTS node_metrics (
        node_id VARCHAR(255) PRIMARY KEY,
        repoId VARCHAR(255) NOT NULL,
        complexity INT NOT NULL,
        linesCount INT NOT NULL,
        isUnused SMALLINT DEFAULT 0,
        commentLines INT DEFAULT 0,
        similarityGroup VARCHAR(255) DEFAULT NULL,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
      );
    `);

    await activePool.query(`ALTER TABLE node_metrics ADD COLUMN IF NOT EXISTS commentLines INT DEFAULT 0`);

    console.log("PostgreSQL tables seeded successfully.");
  } catch (dbErr: any) {
    console.error("FATAL ERROR: Failed during PostgreSQL table seeding!");
    console.error(dbErr);
    throw dbErr;
  }
}

/**
 * Retrieves a user by their email address.
 */
export async function getUserByEmail(email: string): Promise<DbUser | null> {
  const rows = await executeQuery("SELECT * FROM users WHERE email = ?", [email.toLowerCase()]);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Creates a new user record.
 */
export async function createUser(user: DbUser): Promise<void> {
  const countRows = await executeQuery("SELECT COUNT(*) as count FROM users");
  const isFirst = Number(countRows[0]?.count || 0) === 0;
  const assignedRole = isFirst ? "admin" : (user.role || "user");

  await executeQuery(
    "INSERT INTO users (id, name, email, passwordHash, githubId, githubAccessToken, createdAt, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [
      user.id,
      user.name,
      user.email.toLowerCase(),
      user.passwordHash || null,
      user.githubId || null,
      user.githubAccessToken || null,
      user.createdAt,
      assignedRole,
    ]
  );
}

/**
 * Retrieves a user by their GitHub ID.
 */
export async function getUserByGithubId(githubId: string): Promise<DbUser | null> {
  const rows = await executeQuery("SELECT * FROM users WHERE githubId = ?", [githubId]);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Finds a user by their GitHub ID or email (linking them if found by email),
 * or creates a new user.
 */
export async function findOrCreateGithubUser(githubId: string, email: string, name: string): Promise<DbUser> {
  let user = await getUserByGithubId(githubId);
  if (user) {
    return user;
  }

  user = await getUserByEmail(email);
  if (user) {
    await executeQuery("UPDATE users SET githubId = ? WHERE id = ?", [githubId, user.id]);
    user.githubId = githubId;
    return user;
  }

  const userId = `usr_${Math.random().toString(36).substring(2, 15)}`;
  const newUser: DbUser = {
    id: userId,
    name,
    email,
    passwordHash: undefined,
    githubId,
    createdAt: new Date().toISOString(),
  };

  await createUser(newUser);
  return newUser;
}

/**
 * Retrieves all conversations for a user, filtered optionally by repoId.
 */
export async function getConversations(userId: string, repoId?: string): Promise<DbConversation[]> {
  const sql = repoId
    ? "SELECT * FROM conversations WHERE userId = ? AND repoId = ? ORDER BY createdAt DESC"
    : "SELECT * FROM conversations WHERE userId = ? ORDER BY createdAt DESC";
  const params = repoId ? [userId, repoId] : [userId];
  return await executeQuery(sql, params);
}

/**
 * Retrieves all messages in a conversation.
 */
export async function getConversationMessages(conversationId: string): Promise<DbMessage[]> {
  return await executeQuery(
    "SELECT * FROM messages WHERE conversationId = ? ORDER BY createdAt ASC",
    [conversationId]
  );
}

/**
 * Creates a new conversation.
 */
export async function createConversation(conv: DbConversation): Promise<void> {
  await executeQuery(
    "INSERT INTO conversations (id, userId, repoId, title, createdAt) VALUES (?, ?, ?, ?, ?)",
    [conv.id, conv.userId, conv.repoId, conv.title, conv.createdAt]
  );
}

/**
 * Deletes a conversation and its messages.
 */
export async function deleteConversation(id: string): Promise<void> {
  await executeQuery("DELETE FROM conversations WHERE id = ?", [id]);
}

/**
 * Deletes a repository and ALL associated data (messages, conversations, vectors, edges, nodes, logs).
 */
export async function deleteRepositoryCascade(repoId: string): Promise<void> {
  try {
    const repoRows = await executeQuery("SELECT userId FROM repositories WHERE id = ?", [repoId]);
    if (repoRows.length > 0 && repoRows[0].userId) {
      const ownerUserId = repoRows[0].userId;
      await executeQuery("UPDATE users SET deletedReposCount = COALESCE(deletedReposCount, 0) + 1 WHERE id = ?", [ownerUserId]);
    }
  } catch (e) {
    console.warn("Could not update deletedReposCount for user:", e);
  }

  await executeQuery(
    `DELETE FROM messages 
     WHERE conversationId IN (SELECT id FROM conversations WHERE repoId = ?)`,
    [repoId]
  );

  await executeQuery("DELETE FROM conversations WHERE repoId = ?", [repoId]);
  await executeQuery("DELETE FROM vectors WHERE repoId = ?", [repoId]);

  await executeQuery(
    `DELETE FROM edges 
     WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) 
        OR target IN (SELECT id FROM nodes WHERE repoId = ?)`,
    [repoId, repoId]
  );

  await executeQuery("DELETE FROM security_findings WHERE repoId = ?", [repoId]);
  await executeQuery("DELETE FROM git_analytics WHERE repoId = ?", [repoId]);
  await executeQuery("DELETE FROM node_metrics WHERE repoId = ?", [repoId]);
  await executeQuery("DELETE FROM nodes WHERE repoId = ?", [repoId]);
  await executeQuery("DELETE FROM repositories WHERE id = ?", [repoId]);
}

/**
 * Creates a new message.
 */
export async function createMessage(msg: DbMessage): Promise<void> {
  await executeQuery(
    "INSERT INTO messages (id, conversationId, role, content, refs, createdAt) VALUES (?, ?, ?, ?, ?, ?)",
    [msg.id, msg.conversationId, msg.role, msg.content, msg.refs, msg.createdAt]
  );
}

/**
 * Inserts or updates a node in the database.
 */
export async function insertNode(node: DbNode): Promise<void> {
  await executeQuery(
    `INSERT INTO nodes (id, repoId, type, name, filePath, startLine, endLine, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       repoId = EXCLUDED.repoId,
       type = EXCLUDED.type,
       name = EXCLUDED.name,
       filePath = EXCLUDED.filePath,
       startLine = EXCLUDED.startLine,
       endLine = EXCLUDED.endLine,
       content = EXCLUDED.content`,
    [node.id, node.repoId || "", node.type, node.name, node.filePath, node.startLine, node.endLine, node.content]
  );
}

/**
 * Inserts or updates a relation edge.
 */
export async function insertEdge(edge: DbEdge): Promise<void> {
  await executeQuery(
    `INSERT INTO edges (source, target, type)
     VALUES (?, ?, ?)
     ON CONFLICT (source, target, type) DO NOTHING`,
    [edge.source, edge.target, edge.type]
  );
}

/**
 * Inserts or updates a vector embedding.
 */
export async function insertVector(vector: DbVector): Promise<void> {
  await executeQuery(
    `INSERT INTO vectors (node_id, repoId, embedding, filePath, content)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (node_id) DO UPDATE SET
       repoId = EXCLUDED.repoId,
       embedding = EXCLUDED.embedding,
       filePath = EXCLUDED.filePath,
       content = EXCLUDED.content`,
    [vector.node_id, vector.repoId || "", JSON.stringify(vector.embedding), vector.filePath, vector.content]
  );
}

/**
 * Fetches all nodes.
 */
export async function getAllNodes(): Promise<DbNode[]> {
  return await executeQuery("SELECT * FROM nodes");
}

/**
 * Fetches all vector records for similarity comparison.
 */
export async function getAllVectors(repoId?: string): Promise<DbVector[]> {
  const sql = repoId
    ? "SELECT * FROM vectors WHERE repoId = ?"
    : "SELECT * FROM vectors";
  const params = repoId ? [repoId] : [];
  const rows = await executeQuery(sql, params);

  return rows.map((row: any) => ({
    node_id: row.node_id,
    repoId: row.repoId,
    embedding: JSON.parse(row.embedding),
    filePath: row.filePath,
    content: row.content,
  }));
}

/**
 * Clears the tables (useful for re-indexing).
 */
export async function clearDatabase(): Promise<void> {
  await executeQuery("DELETE FROM edges");
  await executeQuery("DELETE FROM vectors");
  await executeQuery("DELETE FROM nodes");
}

/**
 * Saves a verification code (OTP) for an email.
 */
export async function saveOtp(email: string, otp: string, expiresAt: number): Promise<void> {
  await executeQuery(
    `INSERT INTO email_otps (email, otp, expiresAt)
     VALUES (?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET
       otp = EXCLUDED.otp,
       expiresAt = EXCLUDED.expiresAt`,
    [email.toLowerCase(), otp, expiresAt]
  );
}

/**
 * Retrieves the verification code (OTP) record for an email.
 */
export async function getOtp(email: string): Promise<{ otp: string; expiresAt: number } | null> {
  const rows = await executeQuery(
    "SELECT otp, expiresAt FROM email_otps WHERE email = ?",
    [email.toLowerCase()]
  );
  if (rows.length === 0) return null;
  return {
    otp: rows[0].otp,
    expiresAt: Number(rows[0].expiresAt),
  };
}

/**
 * Deletes the OTP record for an email.
 */
export async function deleteOtp(email: string): Promise<void> {
  await executeQuery(
    "DELETE FROM email_otps WHERE email = ?",
    [email.toLowerCase()]
  );
}
