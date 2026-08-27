import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/mysql.js";
import { saveSettingsSchema } from "../schemas/index.js";
import * as path from "path";
import * as fs from "fs";

export default async function settingsRoutes(server: FastifyInstance) {

  // 10. Get system-wide codebase statistics
  server.get("/stats", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      // Count repositories for this user
      const repoCountRow = await executeQuery("SELECT COUNT(*) as count FROM repositories WHERE userId = ?", [request.user.id]);
      const repoCount = repoCountRow[0]?.count || 0;

      // Count nodes, edges, vectors, files belonging to this user's repositories
      const nodeCountRow = await executeQuery(`
        SELECT COUNT(*) as count FROM nodes 
        WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?)
      `, [request.user.id]);
      const nodeCount = nodeCountRow[0]?.count || 0;

      const edgeCountRow = await executeQuery(`
        SELECT COUNT(*) as count FROM edges 
        WHERE source IN (SELECT id FROM nodes WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?))
      `, [request.user.id]);
      const edgeCount = edgeCountRow[0]?.count || 0;

      const fileCountRow = await executeQuery(`
        SELECT COUNT(DISTINCT filePath) as count FROM nodes 
        WHERE type = 'file' AND repoId IN (SELECT id FROM repositories WHERE userId = ?)
      `, [request.user.id]);
      const fileCount = fileCountRow[0]?.count || 0;

      const vectorCountRow = await executeQuery(`
        SELECT COUNT(*) as count FROM vectors 
        WHERE repoId IN (SELECT id FROM repositories WHERE userId = ?)
      `, [request.user.id]);
      const vectorCount = vectorCountRow[0]?.count || 0;

      // Count conversations for this user
      const convCountRow = await executeQuery("SELECT COUNT(*) as count FROM conversations WHERE userId = ?", [request.user.id]);
      const convCount = convCountRow[0]?.count || 0;

      // Count messages inside conversations owned by this user
      const msgCountRow = await executeQuery(`
        SELECT COUNT(*) as count FROM messages 
        WHERE conversationId IN (SELECT id FROM conversations WHERE userId = ?)
      `, [request.user.id]);
      const msgCount = msgCountRow[0]?.count || 0;

      // Get DB size & Table breakdowns
      let dbSize = 0;
      const tableSizes: Record<string, number> = {};
      try {
        const tableRows = await executeQuery(`
          SELECT table_name, (data_length + index_length) AS size 
          FROM information_schema.TABLES 
          WHERE table_schema = ?
        `, [process.env.MYSQL_DATABASE || "cip_db"]);
        
        tableRows.forEach((row: any) => {
          if (row.table_name && row.size) {
            const sz = Number(row.size) || 0;
            tableSizes[row.table_name] = sz;
            dbSize += sz;
          }
        });
      } catch (e) {
        dbSize = 0;
      }

      // Compute category breakdown with fallback estimates if MySQL tables are unbuffered
      const vectorsBytes = tableSizes["vectors"] || (vectorCount * 3072);
      const nodesBytes = tableSizes["nodes"] || (nodeCount * 512);
      const edgesBytes = tableSizes["edges"] || (edgeCount * 128);
      const metaBytes = (tableSizes["users"] || 0) + (tableSizes["repositories"] || 0) + (tableSizes["conversations"] || 0) + (tableSizes["messages"] || 0) + (tableSizes["notifications"] || 0) || (msgCount * 256 + convCount * 128 + 16384);

      const totalStorageBytes = Math.max(dbSize, vectorsBytes + nodesBytes + edgesBytes + metaBytes);

      // Dynamic language mix from file names
      const fileRows = await executeQuery(`
        SELECT filePath FROM nodes 
        WHERE type = 'file' AND repoId IN (SELECT id FROM repositories WHERE userId = ?)
      `, [request.user.id]);

      const extCounts: Record<string, number> = {};
      let totalFiles = 0;
      fileRows.forEach((row: any) => {
        const ext = path.extname(row.filePath).toLowerCase();
        const lang = ext === ".ts" || ext === ".tsx" ? "TypeScript" :
          ext === ".js" || ext === ".jsx" ? "JavaScript" :
            ext === ".py" ? "Python" :
              ext === ".rs" ? "Rust" :
                ext === ".go" ? "Go" : "Other";
        extCounts[lang] = (extCounts[lang] || 0) + 1;
        totalFiles++;
      });

      const languages = Object.entries(extCounts).map(([name, count]) => ({
        name,
        value: totalFiles > 0 ? Math.round((count / totalFiles) * 100) : 0,
        color: name === "TypeScript" ? "#6366f1" : // Match UI Indigo
          name === "JavaScript" ? "#f1e05a" : // Yellow
            name === "Python" ? "#3572A5" : // Blue
              name === "Rust" ? "#dea584" : // Rust orange
                name === "Go" ? "#00ADD8" : "#8b949e"
      })).sort((a, b) => b.value - a.value);

      // Fetch the 6 most recent user queries along with their assistant response citations
      const recentQA = await executeQuery(`
        SELECT 
          m_user.conversationId AS conversationId,
          m_user.content AS question,
          m_user.createdAt AS createdAt,
          m_ast.refs AS refs,
          m_ast.content AS answerContent
        FROM messages m_user
        LEFT JOIN messages m_ast 
          ON m_ast.conversationId = m_user.conversationId 
         AND m_ast.role = 'assistant' 
         AND m_ast.createdAt >= m_user.createdAt
        WHERE m_user.role = 'user' 
          AND m_user.conversationId IN (SELECT id FROM conversations WHERE userId = ?)
        ORDER BY m_user.createdAt DESC LIMIT 6
      `, [request.user.id]);

      const fileRegex = /\b([\w.\-/\\\\]+\.(?:ts|tsx|js|jsx|json|md|py|go|java|c|cpp|cs|html|css|sql|sh))(?::(\d+)(?:-(\d+))?)?\b/gi;

      const formattedRecentQueries = recentQA.map((row: any) => {
        const citedFiles: string[] = [];
        const seen = new Set<string>();

        try {
          const parsed = JSON.parse(row.refs || "[]");
          if (Array.isArray(parsed)) {
            parsed.forEach((r: any) => {
              if (r.file) {
                const bName = path.basename(r.file);
                if (!seen.has(bName)) {
                  seen.add(bName);
                  citedFiles.push(bName);
                }
              }
            });
          }
        } catch (e) {}

        if (citedFiles.length === 0 && row.answerContent) {
          let match;
          const reCopy = new RegExp(fileRegex.source, "gi");
          while ((match = reCopy.exec(row.answerContent)) !== null) {
            const bName = path.basename(match[1]);
            if (!seen.has(bName)) {
              seen.add(bName);
              citedFiles.push(bName);
            }
          }
        }

        return {
          conversationId: row.conversationId,
          q: row.question,
          createdAt: row.createdAt,
          citedFiles: citedFiles.slice(0, 3)
        };
      });

      // Fetch citation reference aggregates
      const refsRows = await executeQuery(`
        SELECT content, refs FROM messages 
        WHERE role = 'assistant' 
          AND conversationId IN (SELECT id FROM conversations WHERE userId = ?)
      `, [request.user.id]);

      const fileCitationCounts: Record<string, number> = {};

      refsRows.forEach((row: any) => {
        try {
          const parsedRefs = JSON.parse(row.refs || "[]");
          if (Array.isArray(parsedRefs) && parsedRefs.length > 0) {
            parsedRefs.forEach((ref: any) => {
              if (ref.file) {
                const fileName = path.basename(ref.file);
                fileCitationCounts[fileName] = (fileCitationCounts[fileName] || 0) + 1;
              }
            });
          } else if (row.content) {
            let match;
            const seenInMsg = new Set<string>();
            while ((match = fileRegex.exec(row.content)) !== null) {
              const fileName = path.basename(match[1]);
              if (!seenInMsg.has(fileName)) {
                seenInMsg.add(fileName);
                fileCitationCounts[fileName] = (fileCitationCounts[fileName] || 0) + 1;
              }
            }
          }
        } catch (e) {
          // ignore
        }
      });

      const topCitations = Object.entries(fileCitationCounts)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      const storageBreakdown = [
        { id: "vectors", name: "Vector Embeddings", bytes: vectorsBytes, color: "#6366f1", label: `${vectorCount.toLocaleString()} vectors` },
        { id: "nodes", name: "Code AST Nodes", bytes: nodesBytes, color: "#d946ef", label: `${nodeCount.toLocaleString()} nodes` },
        { id: "edges", name: "Graph Relationships", bytes: edgesBytes, color: "#06b6d4", label: `${edgeCount.toLocaleString()} edges` },
        { id: "meta", name: "System & Messages", bytes: metaBytes, color: "#10b981", label: `${msgCount.toLocaleString()} messages` },
      ];

      return {
        success: true,
        stats: {
          repositories: repoCount,
          files: fileCount,
          nodes: nodeCount,
          edges: edgeCount,
          embeddings: vectorCount,
          dbSizeBytes: totalStorageBytes,
          storageBreakdown,
          languages,
          conversations: convCount,
          messages: msgCount,
          recentQueries: formattedRecentQueries,
          topCitations,
          lastIndexed: new Date().toLocaleTimeString(),
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch stats: ${err.message || err}` };
    }
  });

  // 10b. Get recent activity feed (real data from DB)
  server.get("/activity", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      const userId = request.user.id;
      const activities: any[] = [];

      // 1. Repo indexing events (repos that were indexed/added)
      const repos = await executeQuery(
        "SELECT id, name, owner, status, lastIndexed FROM repositories WHERE userId = ? ORDER BY lastIndexed DESC LIMIT 10",
        [userId]
      );
      for (const r of repos) {
        const statusLabel = r.status === "indexed" ? "index" : r.status === "indexing" ? "indexing" : r.status === "failed" ? "failed" : "upload";
        const detail = r.status === "indexed"
          ? `Repository indexed successfully`
          : r.status === "indexing"
            ? `Repository is being indexed...`
            : r.status === "failed"
              ? `Indexing failed`
              : `Repository added and queued`;
        activities.push({
          id: `repo_${r.id}`,
          type: statusLabel,
          repo: `${r.owner}/${r.name}`,
          detail,
          time: r.lastIndexed || "",
          sortDate: r.lastIndexed || "",
        });
      }

      // 2. Conversations created
      const convos = await executeQuery(`
        SELECT c.id, c.title, c.createdAt, r.name as repoName, r.owner as repoOwner
        FROM conversations c
        JOIN repositories r ON c.repoId = r.id
        WHERE c.userId = ?
        ORDER BY c.createdAt DESC LIMIT 10
      `, [userId]);
      for (const c of convos) {
        activities.push({
          id: `conv_${c.id}`,
          type: "query",
          repo: `${c.repoOwner}/${c.repoName}`,
          detail: c.title,
          time: c.createdAt || "",
          sortDate: c.createdAt || "",
        });
      }

      // 3. Recent user messages (queries asked)
      const msgs = await executeQuery(`
        SELECT m.id, m.content, m.createdAt, r.name as repoName, r.owner as repoOwner
        FROM messages m
        JOIN conversations c ON m.conversationId = c.id
        JOIN repositories r ON c.repoId = r.id
        WHERE m.role = 'user' AND c.userId = ?
        ORDER BY m.createdAt DESC LIMIT 10
      `, [userId]);
      for (const m of msgs) {
        activities.push({
          id: `msg_${m.id}`,
          type: "query",
          repo: `${m.repoOwner}/${m.repoName}`,
          detail: `"${m.content.length > 80 ? m.content.substring(0, 80) + "..." : m.content}"`,
          time: m.createdAt || "",
          sortDate: m.createdAt || "",
        });
      }

      // Deduplicate by id and sort by date (newest first)
      const seen = new Set<string>();
      const unique = activities.filter(a => {
        if (seen.has(a.id)) return false;
        seen.add(a.id);
        return true;
      });

      // Sort by sortDate descending
      unique.sort((a, b) => {
        const da = new Date(a.sortDate).getTime() || 0;
        const db = new Date(b.sortDate).getTime() || 0;
        return db - da;
      });

      // Format relative times
      const now = Date.now();
      const formatted = unique.slice(0, 15).map(a => {
        let relativeTime = a.time;
        try {
          const ts = new Date(a.sortDate).getTime();
          if (ts > 0) {
            const diffMs = now - ts;
            const diffMin = Math.floor(diffMs / 60000);
            const diffHr = Math.floor(diffMs / 3600000);
            const diffDay = Math.floor(diffMs / 86400000);
            if (diffMin < 1) relativeTime = "just now";
            else if (diffMin < 60) relativeTime = `${diffMin}m ago`;
            else if (diffHr < 24) relativeTime = `${diffHr}h ago`;
            else if (diffDay < 7) relativeTime = `${diffDay}d ago`;
            else relativeTime = `${Math.floor(diffDay / 7)}w ago`;
          }
        } catch (e) { /* keep original */ }

        return {
          id: a.id,
          type: a.type,
          repo: a.repo,
          detail: a.detail,
          time: relativeTime,
        };
      });

      return { success: true, activity: formatted };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch activity: ${err.message || err}` };
    }
  });

  // 11. Get settings config
  server.get("/settings", { onRequest: [server.authenticate] }, async (request, reply) => {
    return {
      success: true,
      settings: {
        llmProvider: process.env.LLM_PROVIDER || "gemini",
        geminiModel: process.env.GEMINI_MODEL || "gemini-2.0-flash",
        groqModel: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
        hasGeminiKey: !!process.env.GEMINI_API_KEY,
        hasGroqKey: !!process.env.GROQ_API_KEY,
        hasVoyageKey: !!process.env.VOYAGE_API_KEY,
        hasOpenaiKey: !!process.env.OPENAI_API_KEY,
      }
    };
  });

  // 12. Save settings config to .env and process.env (admin-only for API key changes)
  server.post<{ Body: { llmProvider?: string; geminiModel?: string; groqModel?: string; geminiKey?: string; groqKey?: string; voyageKey?: string; openaiKey?: string } }>("/settings", { onRequest: [server.authenticate], schema: saveSettingsSchema }, async (request: any, reply) => {
    const { llmProvider, geminiModel, groqModel, geminiKey, groqKey, voyageKey, openaiKey } = request.body;
    const isUpdatingSecrets = !!(geminiKey || groqKey || voyageKey || openaiKey);

    if (isUpdatingSecrets && request.user.role !== "admin") {
      const rows = await executeQuery("SELECT role FROM users WHERE id = ?", [request.user.id]);
      const role = rows.length > 0 ? rows[0].role : null;
      if (role !== "admin") {
        reply.status(403);
        return { error: "Forbidden: Only administrators can update server API keys." };
      }
    }

    try {
      const envPath = path.resolve(".env");
      let envContent = "";
      if (fs.existsSync(envPath)) {
        envContent = fs.readFileSync(envPath, "utf-8");
      }

      const updateEnvVar = (key: string, value: string) => {
        const regex = new RegExp(`^${key}=.*$`, "m");
        if (regex.test(envContent)) {
          envContent = envContent.replace(regex, `${key}=${value}`);
        } else {
          envContent += `\n${key}=${value}`;
        }
        process.env[key] = value;
      };

      if (llmProvider) updateEnvVar("LLM_PROVIDER", llmProvider);
      if (geminiModel) updateEnvVar("GEMINI_MODEL", geminiModel);
      if (groqModel) updateEnvVar("GROQ_MODEL", groqModel);
      if (geminiKey) updateEnvVar("GEMINI_API_KEY", geminiKey);
      if (groqKey) updateEnvVar("GROQ_API_KEY", groqKey);
      if (voyageKey) updateEnvVar("VOYAGE_API_KEY", voyageKey);
      if (openaiKey) updateEnvVar("OPENAI_API_KEY", openaiKey);

      fs.writeFileSync(envPath, envContent.trim() + "\n");
      return { success: true, message: "Settings updated successfully." };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to save settings: ${err.message || err}` };
    }
  });

}
