# Codebase Intelligence Platform (CIP) — Backend Services

This directory contains the Fastify API Server, Ingestion Pipeline, AST parsing engine, and Hybrid RAG retrieval pipeline for Codex. The backend scans JavaScript/TypeScript codebases, parses them into syntax trees (ASTs), builds dependency graphs, calculates semantic embeddings, and exposes REST endpoints and a local CLI interface.

---

## 🏗️ Architecture & Subsystem Layout

The backend codebase is organized into modular subsystems under `src/`:

```
├── src/
│   ├── db/              # Database drivers (SQLite & MySQL), schemas, and crypto utility
│   │   ├── connection.ts # DB engine resolver and connector
│   │   ├── schema.ts     # Tables schema definitions (SQLite & MySQL compatible)
│   │   ├── crypto.ts     # Scrypt hashing and secure timing comparisons
│   │   └── embeddings.ts # Embeddings generation strategy (Gemini, Voyage, OpenAI, Mock)
│   │
│   ├── ingestion/       # Repository scanning & download walkers
│   │   └── git.ts       # simple-git cloner and directory walkers
│   │
│   ├── parser/          # Syntax tree analysis
│   │   └── tree-sitter.ts # Tree-sitter parser classifying files, functions, classes, imports
│   │
│   ├── indexer/         # Ingestion & parsing orchestrator
│   │   └── runner.ts    # Iterates files, resolves imports/references, populates DB tables
│   │
│   ├── retriever/       # Search query execution
│   │   └── search.ts    # Hybrid vector cosine-similarity + graph neighborhood crawler
│   │
│   ├── qa/              # LLM grounding orchestration
│   │   └── reasoner.ts  # Compiles search contexts, queries Gemini/Groq, formats citations
│   │
│   ├── server.ts        # Fastify API Server initialization & routes
│   └── cli.ts           # Commander CLI application interface
│
├── data/                # Git cache & Local SQLite database target
├── dist/                # TS compilation target output folder
├── tsconfig.json        # TypeScript configuration compiler rules
└── package.json         # NPM scripts, CLI commands, and backend dependencies
```

---

## 🛠️ Core Subsystems

### 1. Ingestion Engine (`src/ingestion/git.ts`)
- **Remote Cloning**: Clones public Git repositories using `simple-git`.
- **Filesystem Scanning**: Uses git `ls-files` when available, falling back to a recursive directory walker.
- **Filtering**: Filters files to `.js`, `.jsx`, `.ts`, and `.tsx`, excluding `node_modules/`, `.git/`, and build outputs.

### 2. AST Parser (`src/parser/tree-sitter.ts`)
- Uses `tree-sitter-javascript` and `tree-sitter-typescript` to extract entities:
  - `file`: Created as the root node representing the source file.
  - `function` / `method`: Identifies method definitions and lexical arrow functions.
  - `class` & `interface`: Captures type and class architectures.
  - `import` & `export`: Maps cross-file dependencies.
  - **Routes**: Extracts Fastify/Express routes (`app.get(...)`, `router.post(...)`) as structural code entities.

### 3. Embedding Strategies (`src/db/embeddings.ts`)
Calculates high-dimensional vector representations for code nodes using a tiered fallback strategy:
1. **Google Gemini**: batch query to `gemini-embedding-001`.
2. **Voyage AI**: falls back to `voyage-code-2`.
3. **OpenAI**: falls back to `text-embedding-3-small`.
4. **Mock Provider**: deterministic, unit-length normalized random vector generator for offline testing.

### 4. Hybrid Retriever (`src/retriever/search.ts`)
- **Vector Search**: Calculates cosine similarity against stored vectors.
- **Graph Traversal**: Walks the `edges` table (`imports`, `defines`) to gather connected context, returning outgoing references (dependencies) and incoming references (where this is imported/used).

### 5. Grounded Q&A (`src/qa/reasoner.ts`)
- Integrates context, builds prompts, and queries `gemini-2.0-flash` (falling back to Groq `llama-3.3-70b-versatile`).
- Resolves citations in bracket formats (e.g. `[Context #1]`) and links them to code sources.

---

## 🔒 Security & Session Cryptography
- **Session Tokens**: REST endpoints verify client credentials with JSON Web Tokens (JWT) signed using a custom key.
- **Password Protection**: Salting (16-byte cryptographically secure salt) and hashing are handled using Node's native `scrypt` algorithm. Hash validation uses `crypto.timingSafeEqual` to prevent side-channel timing attacks.

---

## 🌐 HTTP REST API Endpoints

The Fastify server exposes the following endpoints (available on `http://127.0.0.1:3000`):

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| **Authentication** | | |
| `/auth/register` | `POST` | Registers a new account. |
| `/auth/login` | `POST` | Validates credentials and returns JWT bearer token. |
| `/auth/me` | `GET` | Returns details about the active user profile. |
| **Repositories** | | |
| `/repositories` | `GET` | Lists all indexed codebases. |
| `/repositories/:id` | `GET` | Fetches index metrics, logs, and parsing status. |
| `/repositories/:id` | `DELETE` | Wipes a codebase index (nodes, edges, and vectors). |
| `/repositories/:id/files`| `GET` | Fetches lists of files parsed for the repository. |
| `/repositories/:id/graph`| `GET` | Fetches node layouts and import links for rendering. |
| **Search & Q&A** | | |
| `/index` | `POST` | Triggers indexing for a local directory or Git URL. |
| `/search` | `GET` | Executes a hybrid query (requires `q` and `repoId`). |
| `/query` | `POST` | Sends a question directly to the grounded Q&A parser. |
| `/file` | `GET` | Retrieves code content (requires `path`, `start`, `end`). |
| **Chats & Configuration**| | |
| `/auth/conversations` | `GET` | Fetches conversation lists. |
| `/auth/conversations` | `POST` | Creates a new chat thread. |
| `/auth/conversations/:id` | `DELETE`| Deletes a chat channel. |
| `/auth/conversations/:id/messages`| `GET` | Fetches message logs. |
| `/auth/conversations/:id/messages`| `POST` | Posts questions, updates index searches, and triggers answers. |
| `/stats` | `GET` | Fetches codebase statistics and metadata. |
| `/settings` | `GET` | Fetches model configs and active secret statuses. |
| `/settings` | `POST` | Updates configurations and commits secret keys. |

---

## 🛠️ CLI Operations

CIP contains a command-line interface application built on Commander. Execute the CLI runner via `tsx` or `pnpm`:

```bash
# Display CLI help
pnpm run cli --help

# 1. Parse Abstract Syntax Tree for a file or directory
pnpm run cli parse <path-to-file-or-directory>

# 2. Index a workspace codebase (clones, parses, embeds, and saves)
pnpm run cli index <path-to-directory-or-git-url>

# 3. Perform a semantic hybrid search query
pnpm run cli search "how does auth work" --repo <repo-id>

# 4. Ask a grounded Q&A question
pnpm run cli ask "write a test case for user hashing" --repo <repo-id>
```

---

## 🚀 Environment Configuration

Prepare your settings by creating a `.env` configuration file inside `/backend`:

```env
# Server settings
PORT=3000
HOST=127.0.0.1
JWT_SECRET=specify_a_secure_token_secret_key
ALLOWED_ORIGINS=https://your-frontend.vercel.app,http://localhost:5173


# Portability DB Path (relative to backend folder)
DB_PATH=./data/cip.db

# Database connection details (MySQL fallback optional)
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=
MYSQL_DATABASE=cip_db

# Primary Model settings
LLM_PROVIDER=gemini # 'gemini' or 'groq'
GEMINI_MODEL=gemini-2.0-flash
GROQ_MODEL=llama-3.3-70b-versatile

# Secret API Keys
GEMINI_API_KEY=your_gemini_key_token
GROQ_API_KEY=your_groq_key_token
VOYAGE_API_KEY=your_voyage_key_token
OPENAI_API_KEY=your_openai_key_token
```
