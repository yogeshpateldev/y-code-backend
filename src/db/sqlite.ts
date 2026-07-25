import initSqlJs, { Database } from "sql.js";
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";

dotenv.config();

const DB_PATH = process.env.DB_PATH || "./data/cip.db";

let dbInstance: Database | null = null;
let SQL: any = null;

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
    const db = new SQL.Database(fileBuffer);
    dbInstance = db;
    // Always run schema migration to ensure updated fields exist
    initSchema(db);
  } else {
    const db = new SQL.Database();
    dbInstance = db;
    initSchema(db);
    saveDb();
  }

  return dbInstance!;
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

  // Edges (graph relations) table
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

  // Vectors table (stored as text serialized float array)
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

  // Add repoId column if migrating older databases
  try {
    db.run("ALTER TABLE nodes ADD COLUMN repoId TEXT DEFAULT ''");
  } catch (e) {
    // Column already exists
  }
  try {
    db.run("ALTER TABLE vectors ADD COLUMN repoId TEXT DEFAULT ''");
  } catch (e) {
    // Column already exists
  }
  try {
    db.run("ALTER TABLE repositories ADD COLUMN logs TEXT DEFAULT ''");
  } catch (e) {
    // Column already exists
  }
  try {
    db.run("ALTER TABLE repositories ADD COLUMN userId TEXT DEFAULT ''");
  } catch (e) {
    // Column already exists
  }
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
 * Closes the database.
 */
export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

/**
 * Inserts or updates a node in the database.
 */
export function insertNode(db: Database, node: DbNode): void {
  db.run(
    `INSERT OR REPLACE INTO nodes (id, repoId, type, name, filePath, startLine, endLine, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [node.id, node.repoId || "", node.type, node.name, node.filePath, node.startLine, node.endLine, node.content]
  );
}

/**
 * Inserts or updates a relation edge.
 */
export function insertEdge(db: Database, edge: DbEdge): void {
  db.run(
    `INSERT OR REPLACE INTO edges (source, target, type) VALUES (?, ?, ?)`,
    [edge.source, edge.target, edge.type]
  );
}

/**
 * Inserts or updates a vector embedding.
 */
export function insertVector(db: Database, vector: DbVector): void {
  db.run(
    `INSERT OR REPLACE INTO vectors (node_id, repoId, embedding, filePath, content) VALUES (?, ?, ?, ?, ?)`,
    [vector.node_id, vector.repoId || "", JSON.stringify(vector.embedding), vector.filePath, vector.content]
  );
}

/**
 * Fetches all nodes.
 */
export function getAllNodes(db: Database): DbNode[] {
  const stmt = db.prepare("SELECT * FROM nodes");
  const nodes: DbNode[] = [];
  while (stmt.step()) {
    nodes.push(stmt.getAsObject() as any);
  }
  stmt.free();
  return nodes;
}

/**
 * Fetches all vector records for similarity comparison.
 */
export function getAllVectors(db: Database, repoId?: string): DbVector[] {
  const stmt = repoId 
    ? db.prepare("SELECT * FROM vectors WHERE repoId = ?")
    : db.prepare("SELECT * FROM vectors");
  if (repoId) {
    stmt.bind([repoId]);
  }
  const vectors: DbVector[] = [];
  while (stmt.step()) {
    const row = stmt.getAsObject() as any;
    vectors.push({
      node_id: row.node_id,
      repoId: row.repoId,
      embedding: JSON.parse(row.embedding),
      filePath: row.filePath,
      content: row.content,
    });
  }
  stmt.free();
  return vectors;
}

/**
 * Clears the tables (useful for re-indexing).
 */
export function clearDatabase(db: Database): void {
  db.run("DELETE FROM edges");
  db.run("DELETE FROM vectors");
  db.run("DELETE FROM nodes");
}

export interface DbUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

/**
 * Retrieves a user by their email address.
 */
export function getUserByEmail(db: Database, email: string): DbUser | null {
  const stmt = db.prepare("SELECT * FROM users WHERE email = ?");
  stmt.bind([email.toLowerCase()]);
  let user: DbUser | null = null;
  if (stmt.step()) {
    user = stmt.getAsObject() as any;
  }
  stmt.free();
  return user;
}

/**
 * Creates a new user record.
 */
export function createUser(db: Database, user: DbUser): void {
  db.run(
    `INSERT INTO users (id, name, email, passwordHash, createdAt) VALUES (?, ?, ?, ?, ?)`,
    [user.id, user.name, user.email.toLowerCase(), user.passwordHash, user.createdAt]
  );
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
 * Retrieves all conversations for a user, filtered optionally by repoId.
 */
export function getConversations(db: Database, userId: string, repoId?: string): DbConversation[] {
  const stmt = repoId 
    ? db.prepare("SELECT * FROM conversations WHERE userId = ? AND repoId = ? ORDER BY createdAt DESC")
    : db.prepare("SELECT * FROM conversations WHERE userId = ? ORDER BY createdAt DESC");
  
  if (repoId) {
    stmt.bind([userId, repoId]);
  } else {
    stmt.bind([userId]);
  }

  const list: DbConversation[] = [];
  while (stmt.step()) {
    list.push(stmt.getAsObject() as any);
  }
  stmt.free();
  return list;
}

/**
 * Retrieves all messages in a conversation.
 */
export function getConversationMessages(db: Database, conversationId: string): DbMessage[] {
  const stmt = db.prepare("SELECT * FROM messages WHERE conversationId = ? ORDER BY createdAt ASC");
  stmt.bind([conversationId]);
  
  const list: DbMessage[] = [];
  while (stmt.step()) {
    list.push(stmt.getAsObject() as any);
  }
  stmt.free();
  return list;
}

/**
 * Creates a new conversation.
 */
export function createConversation(db: Database, conv: DbConversation): void {
  db.run(
    `INSERT INTO conversations (id, userId, repoId, title, createdAt) VALUES (?, ?, ?, ?, ?)`,
    [conv.id, conv.userId, conv.repoId, conv.title, conv.createdAt]
  );
}

/**
 * Deletes a conversation and its messages.
 */
export function deleteConversation(db: Database, id: string): void {
  db.run("DELETE FROM messages WHERE conversationId = ?", [id]);
  db.run("DELETE FROM conversations WHERE id = ?", [id]);
}

/**
 * Creates a new message.
 */
export function createMessage(db: Database, msg: DbMessage): void {
  db.run(
    `INSERT INTO messages (id, conversationId, role, content, refs, createdAt) VALUES (?, ?, ?, ?, ?, ?)`,
    [msg.id, msg.conversationId, msg.role, msg.content, msg.refs, msg.createdAt]
  );
}


