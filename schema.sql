-- =========================================================
-- Codebase Intelligence Platform (YCode) — MySQL Schema
-- =========================================================

CREATE DATABASE IF NOT EXISTS `cip_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE `cip_db`;

-- 1. Users Table
CREATE TABLE IF NOT EXISTS `users` (
  `id` VARCHAR(64) PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `email` VARCHAR(255) UNIQUE NOT NULL,
  `passwordHash` VARCHAR(255) NULL,
  `githubId` VARCHAR(255) UNIQUE DEFAULT NULL,
  `githubAccessToken` VARCHAR(255) DEFAULT NULL,
  `role` VARCHAR(64) DEFAULT 'user',
  `deletedReposCount` INT DEFAULT 0,
  `createdAt` VARCHAR(64) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Email OTPs Table
CREATE TABLE IF NOT EXISTS `email_otps` (
  `email` VARCHAR(255) PRIMARY KEY,
  `otp` VARCHAR(10) NOT NULL,
  `expiresAt` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Repositories Table
CREATE TABLE IF NOT EXISTS `repositories` (
  `id` VARCHAR(255) PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `owner` VARCHAR(255) NOT NULL,
  `path` VARCHAR(1024) NOT NULL,
  `status` VARCHAR(64) NOT NULL,
  `language` VARCHAR(64) NOT NULL,
  `stars` INT DEFAULT 0,
  `files` INT DEFAULT 0,
  `nodes` INT DEFAULT 0,
  `edges` INT DEFAULT 0,
  `lastIndexed` VARCHAR(64),
  `description` TEXT,
  `logs` LONGTEXT,
  `userId` VARCHAR(64) DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Conversations Table
CREATE TABLE IF NOT EXISTS `conversations` (
  `id` VARCHAR(64) PRIMARY KEY,
  `userId` VARCHAR(64) NOT NULL,
  `repoId` VARCHAR(255) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `createdAt` VARCHAR(64) NOT NULL,
  INDEX `idx_conversations_user` (`userId`),
  INDEX `idx_conversations_repo` (`repoId`),
  CONSTRAINT `fk_conversations_user` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conversations_repo` FOREIGN KEY (`repoId`) REFERENCES `repositories`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Messages Table
CREATE TABLE IF NOT EXISTS `messages` (
  `id` VARCHAR(64) PRIMARY KEY,
  `conversationId` VARCHAR(64) NOT NULL,
  `role` VARCHAR(64) NOT NULL,
  `content` LONGTEXT NOT NULL,
  `refs` LONGTEXT NOT NULL,
  `createdAt` VARCHAR(64) NOT NULL,
  INDEX `idx_messages_conversation` (`conversationId`),
  CONSTRAINT `fk_messages_conversation` FOREIGN KEY (`conversationId`) REFERENCES `conversations`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Notifications Table
CREATE TABLE IF NOT EXISTS `notifications` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `userId` VARCHAR(64) NOT NULL,
  `message` VARCHAR(1024) NOT NULL,
  `isRead` TINYINT(1) DEFAULT 0,
  `createdAt` VARCHAR(64) NOT NULL,
  INDEX `idx_notifications_user` (`userId`),
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. AST Nodes Table
CREATE TABLE IF NOT EXISTS `nodes` (
  `id` VARCHAR(255) PRIMARY KEY,
  `repoId` VARCHAR(255) DEFAULT '',
  `type` VARCHAR(64) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `filePath` VARCHAR(1024) NOT NULL,
  `startLine` INT NOT NULL,
  `endLine` INT NOT NULL,
  `content` LONGTEXT NOT NULL,
  INDEX `idx_nodes_repo` (`repoId`),
  CONSTRAINT `fk_nodes_repo` FOREIGN KEY (`repoId`) REFERENCES `repositories`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Relation Edges Table
CREATE TABLE IF NOT EXISTS `edges` (
  `source` VARCHAR(255) NOT NULL,
  `target` VARCHAR(255) NOT NULL,
  `type` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`source`, `target`, `type`),
  INDEX `idx_edges_source` (`source`),
  INDEX `idx_edges_target` (`target`),
  CONSTRAINT `fk_edges_source` FOREIGN KEY (`source`) REFERENCES `nodes`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_edges_target` FOREIGN KEY (`target`) REFERENCES `nodes`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Vector Embeddings Table
CREATE TABLE IF NOT EXISTS `vectors` (
  `node_id` VARCHAR(255) PRIMARY KEY,
  `repoId` VARCHAR(255) DEFAULT '',
  `embedding` LONGTEXT NOT NULL,
  `filePath` VARCHAR(1024) NOT NULL,
  `content` LONGTEXT NOT NULL,
  INDEX `idx_vectors_repo` (`repoId`),
  CONSTRAINT `fk_vectors_node` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Security Findings Table
CREATE TABLE IF NOT EXISTS `security_findings` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `repoId` VARCHAR(255) NOT NULL,
  `filePath` VARCHAR(1024) NOT NULL,
  `line` INT NOT NULL,
  `severity` VARCHAR(64) NOT NULL,
  `ruleName` VARCHAR(255) NOT NULL,
  `evidence` LONGTEXT NOT NULL,
  `explanation` LONGTEXT NOT NULL,
  `remediation` LONGTEXT NOT NULL,
  INDEX `idx_security_repo` (`repoId`),
  CONSTRAINT `fk_security_repo` FOREIGN KEY (`repoId`) REFERENCES `repositories`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Git Analytics Table
CREATE TABLE IF NOT EXISTS `git_analytics` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `repoId` VARCHAR(255) NOT NULL,
  `filePath` VARCHAR(1024) NOT NULL,
  `commitsCount` INT NOT NULL,
  `contributorsCount` INT NOT NULL,
  `lastCommitDate` VARCHAR(64) NOT NULL,
  `recentCommitFrequency` VARCHAR(64) NOT NULL,
  `contributionDistribution` LONGTEXT NOT NULL,
  INDEX `idx_git_analytics_repo` (`repoId`),
  CONSTRAINT `fk_git_analytics_repo` FOREIGN KEY (`repoId`) REFERENCES `repositories`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. AST Node Metrics Table
CREATE TABLE IF NOT EXISTS `node_metrics` (
  `node_id` VARCHAR(255) PRIMARY KEY,
  `repoId` VARCHAR(255) NOT NULL,
  `complexity` INT NOT NULL,
  `linesCount` INT NOT NULL,
  `isUnused` TINYINT(1) DEFAULT 0,
  `commentLines` INT DEFAULT 0,
  `similarityGroup` VARCHAR(255) DEFAULT NULL,
  INDEX `idx_metrics_repo` (`repoId`),
  CONSTRAINT `fk_metrics_node` FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_metrics_repo` FOREIGN KEY (`repoId`) REFERENCES `repositories`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
