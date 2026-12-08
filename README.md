# Codebase Intelligence Platform (CIP) — Backend

This directory contains the **Fastify API Server**, **Git/Local Ingestion Pipeline**, **Tree-sitter AST Parser**, **Static Analyzer**, **Hybrid RAG Retriever**, and **CLI** for the Codebase Intelligence Platform (YCode). It parses JavaScript/TypeScript codebases into syntax trees, builds dependency graphs, generates semantic embeddings, runs security/architecture/testing analytics, and exposes REST endpoints backed by PostgreSQL.

---

## 🛠️ Tech Stack

- **Runtime & Language:** Node.js (v18+), TypeScript (`ES2022` / `NodeNext`)
- **HTTP Framework:** [Fastify 4](https://fastify.dev/) with `@fastify/cors`, `@fastify/jwt`, and `pino-pretty` logging
- **Database:** PostgreSQL (`pg`)
- **AST Parsing:** `tree-sitter`, `tree-sitter-javascript`, `tree-sitter-typescript`
- **Git Integration:** `simple-git`
- **Email / OTP Delivery:** `nodemailer` (SMTP) & Brevo HTTP API fallback
- **CLI:** `commander`

---

## 📁 Directory Structure

```text
backend/
├── src/
│   ├── analyzer/
│   │   └── index.ts          # Static analysis, security audits, git metrics, & node metrics
│   ├── db/
│   │   ├── crypto.ts         # Scrypt password hashing & timing-safe comparison
│   │   ├── embeddings.ts     # Vector embeddings (Gemini, Voyage, OpenAI, Mock fallback)
│   │   └── postgres.ts       # PostgreSQL pool, query runner, & auto-schema initialization
│   ├── indexer/
│   │   └── index.ts          # Orchestrates ingestion, AST parsing, edges, & embeddings
│   ├── ingestion/
│   │   └── git.ts            # Git cloning (simple-git) & filtered directory walker
│   ├── lib/
│   │   ├── email.ts          # OTP & password reset email sender (SMTP / Brevo / log fallback)
│   │   └── repo-id.ts        # Deterministic repository ID helpers
│   ├── middleware/
│   │   └── auth.ts           # Fastify JWT `authenticate` & `authenticateAdmin` decorators
│   ├── parser/
│   │   └── tree-sitter.ts    # Tree-sitter AST extractor (files, functions, classes, imports, routes)
│   ├── qa/
│   │   └── reasoner.ts       # LLM Q&A reasoner (Gemini / Groq) with inline code citations
│   ├── retriever/
│   │   └── search.ts         # Hybrid cosine-similarity vector search + AST graph traversal
│   ├── routes/
│   │   ├── admin.ts          # Admin stats, user management, & global repository management
│   │   ├── analytics.ts      # Health, security, git, dead-code, duplicates, impact, structure, testing
│   │   ├── auth.ts           # Registration (OTP), login, password reset, & `/auth/me`
│   │   ├── conversations.ts  # Persistent AI chat threads & message history
│   │   ├── core.ts           # Health check, `/index`, `/search`, `/query`, & `/file`
│   │   ├── github.ts         # GitHub OAuth flow & user repository listing
│   │   ├── notifications.ts  # User notifications fetch & mark-as-read
│   │   ├── repositories.ts   # Repository CRUD, file tree, & dependency graph endpoints
│   │   └── settings.ts       # User stats, activity feed, & LLM/API key settings
│   ├── schemas/
│   │   └── index.ts          # Fastify JSON validation schemas
│   ├── scripts/
│   │   └── init-db.ts        # Standalone database schema initialization script
│   ├── cli.ts                # Commander CLI entry point
│   └── server.ts             # Fastify server initialization & route registration
├── data/                     # Local cloned repository cache
├── schema.sql                # PostgreSQL table definitions
├── create-admin.js           # Helper script to seed/promote an admin user
├── tsconfig.json             # TypeScript compiler configuration
└── package.json              # Scripts & dependencies
```

---

## ⚡ Quick Start

### 1. Prerequisites
- **Node.js** v18+ and **pnpm**
- **PostgreSQL** database (local or hosted, e.g., Neon, Supabase, Render, or Aiven)

### 2. Install Dependencies
From the monorepo root (or inside `backend/`):
```bash
pnpm install
```

### 3. Configure Environment Variables
Create `backend/.env` with your database, auth, and AI provider settings:

```env
# Server
PORT=3000
HOST=127.0.0.1
NODE_ENV=development
JWT_SECRET=replace_with_a_strong_secret_in_production
ALLOWED_ORIGINS=http://localhost:5173
FRONTEND_URL=http://localhost:5173

# PostgreSQL (required)
DATABASE_URL=postgresql://user:password@localhost:5432/cip_db

# AI / LLM Providers
LLM_PROVIDER=gemini # 'gemini' or 'groq'
GEMINI_MODEL=gemini-2.0-flash
GROQ_MODEL=llama-3.3-70b-versatile
GEMINI_API_KEY=your_gemini_api_key
GROQ_API_KEY=your_groq_api_key
VOYAGE_API_KEY=your_voyage_api_key
OPENAI_API_KEY=your_openai_api_key

# GitHub OAuth (optional)
GITHUB_CLIENT_ID=your_github_client_id
GITHUB_CLIENT_SECRET=your_github_client_secret
GITHUB_CALLBACK_URL=http://127.0.0.1:3000/auth/github/callback

# Email / OTP (optional - falls back to console logging if omitted)
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_USER=your_smtp_user
SMTP_PASS=your_smtp_pass
SMTP_FROM=YCode <no-reply@ycode.dev>
BREVO_API_KEY=your_brevo_api_key
```

> **Note:** In production (`NODE_ENV=production`), `JWT_SECRET` must be set to a strong non-default value or the server will refuse to start.

### 4. Initialize Database & Run
`server.ts` automatically runs `initDb()` on startup, or you can initialize the schema manually:

```bash
# Optional: initialize PostgreSQL tables manually
pnpm run db:init

# Development server (hot reload with tsx)
pnpm run dev

# Production build & start
pnpm run build
pnpm start
```

The API server listens on `http://127.0.0.1:3000` by default (or `0.0.0.0:$PORT` when `PORT` is set).

### 5. Create an Admin User (Optional)
```bash
pnpm run create-admin
```

---

## 🗄️ Database Schema

Defined in [`schema.sql`](schema.sql) and initialized via [`src/db/postgres.ts`](src/db/postgres.ts):

| Table | Purpose |
| :--- | :--- |
| `users` | User accounts, roles (`user` / `admin`), scrypt password hashes, GitHub tokens, & API settings |
| `email_otps` | Time-limited 6-digit OTPs for registration & password reset |
| `repositories` | Indexed repositories, ownership, status, and summary counts |
| `conversations` / `messages` | Persistent AI chat threads and message history with citations |
| `notifications` | Per-user activity and indexing notifications |
| `nodes` | AST entities (`file`, `function`, `class`, `interface`, `import`, `export`, routes) |
| `edges` | Dependency & definition graph edges (`imports`, `defines`, etc.) |
| `vectors` | Embedding vectors per node for semantic similarity search |
| `security_findings` | Static security audit findings per repository |
| `git_analytics` | Commit frequency, churn, and contributor metrics |
| `node_metrics` | Complexity, maintainability, and test coverage heuristics |

---

## 🌐 HTTP REST API Endpoints

All authenticated routes require `Authorization: Bearer <jwt_token>`. Admin routes additionally require the `admin` role.

| Group | Method | Endpoint | Description |
| :--- | :---: | :--- | :--- |
| **Health** | `GET` | `/` | Service health check |
| **Auth** | `POST` | `/auth/send-otp` | Send 6-digit registration OTP to email |
| | `POST` | `/auth/register` | Verify OTP and create user account |
| | `POST` | `/auth/login` | Authenticate and receive JWT bearer token |
| | `POST` | `/auth/forgot-password` | Send password reset OTP |
| | `POST` | `/auth/reset-password` | Verify OTP and update password |
| | `GET` | `/auth/me` | Return current authenticated user profile |
| **GitHub** | `GET` | `/auth/github` | Redirect to GitHub OAuth |
| | `GET` | `/auth/github/callback` | Handle GitHub OAuth callback |
| | `GET` | `/auth/github/repos` | List authenticated user's GitHub repositories |
| **Repositories** | `GET` | `/repositories` | List user's indexed repositories |
| | `GET` | `/repositories/resolve-id` | Resolve repository ID from local/remote path |
| | `GET` | `/repositories/:id` | Get repository details and indexing status |
| | `DELETE` | `/repositories/:id` | Delete repository and all associated graph/vector data |
| | `GET` | `/repositories/:id/files` | List parsed files in the repository |
| | `GET` | `/repositories/:id/graph` | Get AST nodes and dependency edges for graph visualization |
| **Indexing & Search** | `POST` | `/index` | Trigger indexing for a local path or Git URL |
| | `GET` | `/search` | Hybrid vector + graph search (`?q=...&repoId=...`) |
| | `POST` | `/query` | One-shot grounded Q&A query |
| | `GET` | `/file` | Read file slice (`?path=...&start=...&end=...`) |
| **Analytics** | `GET` | `/repositories/:id/health` | Overall codebase health score & breakdown |
| | `GET` | `/repositories/:id/security` | Security findings & vulnerability scan results |
| | `GET` | `/repositories/:id/git` | Git commit history, hotspots, & contributor analytics |
| | `GET` | `/repositories/:id/dead-code` | Unreferenced/unused symbol detection |
| | `GET` | `/repositories/:id/duplicates` | Duplicate code block detection |
| | `GET` | `/repositories/:id/impact` | Blast-radius / impact analysis for a node |
| | `GET` | `/repositories/:id/structure` | Architecture & module coupling metrics |
| | `GET` | `/repositories/:id/testing` | Test file & coverage heuristics |
| | `GET` | `/repositories/:id/maintainability` | Complexity & maintainability scores |
| **Chat & Settings** | `GET` / `POST` | `/auth/conversations` | List or create AI chat conversations |
| | `GET` / `POST` | `/auth/conversations/:id/messages` | List messages or ask a question with citations |
| | `DELETE` | `/auth/conversations/:id` | Delete a conversation |
| | `GET` | `/auth/notifications` | Fetch user notifications |
| | `POST` | `/auth/notifications/read` | Mark notifications as read |
| | `GET` | `/stats` | Dashboard metrics for the active user |
| | `GET` | `/activity` | Recent activity log |
| | `GET` / `POST` | `/settings` | Get or update LLM provider & API key settings |
| **Admin** | `GET` | `/admin/stats` | Platform-wide statistics |
| | `GET` | `/admin/users` | List all registered users |
| | `PUT` | `/admin/users/:id/role` | Update a user's role |
| | `DELETE` | `/admin/users/:id` | Delete a user |
| | `GET` | `/admin/repositories` | List all repositories across users |
| | `DELETE` | `/admin/repositories/:id` | Delete any repository |

---

## 🛠️ CLI Usage

Run local analysis, indexing, search, and Q&A directly via [`src/cli.ts`](src/cli.ts):

```bash
# Show available commands
pnpm run cli -- --help

# Parse AST for a file or directory
pnpm run cli parse <path>

# Index a local directory or Git repository URL
pnpm run cli index <path-or-url>

# Run hybrid search
pnpm run cli search "how does auth work" --repo <repo-id>

# Ask a grounded Q&A question
pnpm run cli ask "explain the indexing pipeline" --repo <repo-id>
```
