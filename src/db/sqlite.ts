import initSqlJs, { Database } from "sql.js";
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";

dotenv.config();

const DB_PATH = process.env.DB_PATH || "./data/cip.db";
let dbInstance: Database | null = null;
let SQL: any = null;

// Database record models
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
  passwordHash: string;
  createdAt: string;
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

/**
 * Initializes and retrieves the database instance.
 */
export async function getDb(): Promise<Database> {
  if (dbInstance) return dbInstance;

  if (!SQL) {
    SQL = await initSqlJs();
  }

  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    dbInstance = new SQL.Database(fileBuffer);
    initSchema(dbInstance);
  } else {
    dbInstance = new SQL.Database();
    initSchema(dbInstance);
    saveDb();
  }

  return dbInstance!;
}

/**
 * Saves the in-memory database back to disk.
 */
export function saveDb(): void {
  if (!dbInstance) return;
  const binaryArray = dbInstance.export();
  const buffer = Buffer.from(binaryArray);
  fs.writeFileSync(DB_PATH, buffer);
}

/**
 * Closes the database connection.
 */
export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function initSchema(db: Database) {
  // Users table
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      passwordHash TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
  `);

  // Repositories table
  db.run(`
    CREATE TABLE IF NOT EXISTS repositories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner TEXT NOT NULL,
      path TEXT NOT NULL,
      status TEXT NOT NULL,
      language TEXT NOT NULL,
      stars INTEGER DEFAULT 0,
      files INTEGER DEFAULT 0,
      nodes INTEGER DEFAULT 0,
      edges INTEGER DEFAULT 0,
      lastIndexed TEXT,
      description TEXT,
      logs TEXT DEFAULT '',
      userId TEXT DEFAULT ''
    );
  `);

  // Conversations table
  db.run(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      repoId TEXT NOT NULL,
      title TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
    );
  `);

  // Messages table
  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversationId TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      refs TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (conversationId) REFERENCES conversations(id) ON DELETE CASCADE
    );
  `);

  // Nodes table
  db.run(`
    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      repoId TEXT DEFAULT '',
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      filePath TEXT NOT NULL,
      startLine INTEGER NOT NULL,
      endLine INTEGER NOT NULL,
      content TEXT NOT NULL
    );
  `);

  // Edges table
  db.run(`
    CREATE TABLE IF NOT EXISTS edges (
      source TEXT NOT NULL,
      target TEXT NOT NULL,
      type TEXT NOT NULL,
      PRIMARY KEY (source, target, type),
      FOREIGN KEY (source) REFERENCES nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (target) REFERENCES nodes(id) ON DELETE CASCADE
    );
  `);

  // Vectors table
  db.run(`
    CREATE TABLE IF NOT EXISTS vectors (
      node_id TEXT PRIMARY KEY,
      repoId TEXT DEFAULT '',
      embedding TEXT NOT NULL,
      filePath TEXT NOT NULL,
      content TEXT NOT NULL,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
  `);

  // Schema migrations (adding columns if missing)
  try {
    db.run("ALTER TABLE nodes ADD COLUMN repoId TEXT DEFAULT ''");
  } catch (e) {}
  try {
    db.run("ALTER TABLE vectors ADD COLUMN repoId TEXT DEFAULT ''");
  } catch (e) {}
  try {
    db.run("ALTER TABLE repositories ADD COLUMN logs TEXT DEFAULT ''");
  } catch (e) {}
  try {
    db.run("ALTER TABLE repositories ADD COLUMN userId TEXT DEFAULT ''");
  } catch (e) {}
}

/**
 * Runs a query on the SQLite DB.
 * Simulates standard SQL execution returning array results.
 */
export async function executeQuery(sql: string, params?: any[]): Promise<any> {
  const db = await getDb();
  
  // Clean query string to identify operations
  const cleanSql = sql.trim().toUpperCase();
  const isSelect = cleanSql.startsWith("SELECT") || cleanSql.startsWith("WITH");

  if (isSelect) {
    const stmt = db.prepare(sql);
    if (params) {
      stmt.bind(params);
    }
    const rows: any[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  } else {
    db.run(sql, params);
    saveDb();
    return { affectedRows: 1 };
  }
}

/**
 * Initializes schema and sets up database.
 */
export async function initDb(): Promise<void> {
  console.log("Initializing SQLite database connection...");
  await getDb();
  console.log("SQLite schemas and connection verified.");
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
  await executeQuery(
    "INSERT INTO users (id, name, email, passwordHash, createdAt) VALUES (?, ?, ?, ?, ?)",
    [user.id, user.name, user.email.toLowerCase(), user.passwordHash, user.createdAt]
  );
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
  await executeQuery("DELETE FROM messages WHERE conversationId = ?", [id]);
  await executeQuery("DELETE FROM conversations WHERE id = ?", [id]);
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
    `INSERT OR REPLACE INTO nodes (id, repoId, type, name, filePath, startLine, endLine, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [node.id, node.repoId || "", node.type, node.name, node.filePath, node.startLine, node.endLine, node.content]
  );
}

/**
 * Inserts or updates a relation edge.
 */
export async function insertEdge(edge: DbEdge): Promise<void> {
  await executeQuery(
    "INSERT OR REPLACE INTO edges (source, target, type) VALUES (?, ?, ?)",
    [edge.source, edge.target, edge.type]
  );
}

/**
 * Inserts or updates a vector embedding.
 */
export async function insertVector(vector: DbVector): Promise<void> {
  await executeQuery(
    "INSERT OR REPLACE INTO vectors (node_id, repoId, embedding, filePath, content) VALUES (?, ?, ?, ?, ?)",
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
