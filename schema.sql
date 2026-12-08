-- =========================================================
-- Codebase Intelligence Platform (YCode) — PostgreSQL Schema
-- =========================================================

-- 1. Users Table
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  passwordHash VARCHAR(255) NULL,
  githubId VARCHAR(255) UNIQUE DEFAULT NULL,
  githubAccessToken VARCHAR(255) DEFAULT NULL,
  role VARCHAR(64) DEFAULT 'user',
  deletedReposCount INT DEFAULT 0,
  createdAt VARCHAR(64) NOT NULL
);

-- 2. Email OTPs Table
CREATE TABLE IF NOT EXISTS email_otps (
  email VARCHAR(255) PRIMARY KEY,
  otp VARCHAR(10) NOT NULL,
  expiresAt BIGINT NOT NULL
);

-- 3. Repositories Table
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

-- 4. Conversations Table
CREATE TABLE IF NOT EXISTS conversations (
  id VARCHAR(64) PRIMARY KEY,
  userId VARCHAR(64) NOT NULL,
  repoId VARCHAR(255) NOT NULL,
  title VARCHAR(255) NOT NULL,
  createdAt VARCHAR(64) NOT NULL,
  FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (repoId) REFERENCES repositories(id) ON DELETE CASCADE
);

-- 5. Messages Table
CREATE TABLE IF NOT EXISTS messages (
  id VARCHAR(64) PRIMARY KEY,
  conversationId VARCHAR(64) NOT NULL,
  role VARCHAR(64) NOT NULL,
  content TEXT NOT NULL,
  refs TEXT NOT NULL,
  createdAt VARCHAR(64) NOT NULL,
  FOREIGN KEY (conversationId) REFERENCES conversations(id) ON DELETE CASCADE
);

-- 6. Notifications Table
CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  userId VARCHAR(64) NOT NULL,
  message VARCHAR(1024) NOT NULL,
  isRead SMALLINT DEFAULT 0,
  createdAt VARCHAR(64) NOT NULL,
  FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
);

-- 7. Nodes Table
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

-- 8. Edges Table
CREATE TABLE IF NOT EXISTS edges (
  source VARCHAR(255) NOT NULL,
  target VARCHAR(255) NOT NULL,
  type VARCHAR(64) NOT NULL,
  PRIMARY KEY (source, target, type),
  FOREIGN KEY (source) REFERENCES nodes(id) ON DELETE CASCADE,
  FOREIGN KEY (target) REFERENCES nodes(id) ON DELETE CASCADE
);

-- 9. Vectors Table
CREATE TABLE IF NOT EXISTS vectors (
  node_id VARCHAR(255) PRIMARY KEY,
  repoId VARCHAR(255) DEFAULT '',
  embedding TEXT NOT NULL,
  filePath VARCHAR(1024) NOT NULL,
  content TEXT NOT NULL,
  FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
);

-- 10. Security Findings Table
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

-- 11. Git Commit Analytics Table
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

-- 12. AST Node Metrics Table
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
