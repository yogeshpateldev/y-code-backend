import { 
  insertNode, 
  insertEdge, 
  insertVector, 
  clearDatabase,
  executeQuery,
  DbNode
} from "../db/postgres.js";
import { parseFile, ExtractedNode } from "../parser/tree-sitter.js";
import { getSourceFiles, cloneRepository } from "../ingestion/git.js";
import { getEmbeddings } from "../db/embeddings.js";
import { runCodebaseAnalysis } from "../analyzer/index.js";
import { generateRepoId, extractRepoName } from "../lib/repo-id.js";
import * as path from "path";
import * as fs from "fs";

/**
 * Resolves an import path statement to an absolute path of a source file in the project.
 */
function resolveImportPath(currentFile: string, importString: string, allFiles: string[]): string | null {
  if (!importString.startsWith(".")) {
    // External package import, skip for local graph
    return null;
  }

  const currentDir = path.dirname(currentFile);
  const resolved = path.resolve(currentDir, importString);

  // Check direct path or try extensions
  const extensions = ["", ".ts", ".tsx", ".js", ".jsx"];
  for (const ext of extensions) {
    const candidate = resolved + ext;
    if (allFiles.includes(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Scopes database cleanup to a single repository ID.
 */
async function clearRepoData(repoId: string): Promise<void> {
  await executeQuery("DELETE FROM vectors WHERE repoId = ?", [repoId]);
  await executeQuery(`
    DELETE FROM edges 
    WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) 
       OR target IN (SELECT id FROM nodes WHERE repoId = ?)
  `, [repoId, repoId]);
  await executeQuery("DELETE FROM nodes WHERE repoId = ?", [repoId]);
}

/**
 * Detects primary language from file extension distribution.
 */
function detectPrimaryLanguage(files: string[]): string {
  const extensionMap: Record<string, number> = {};
  files.forEach(f => {
    const ext = path.extname(f).toLowerCase();
    extensionMap[ext] = (extensionMap[ext] || 0) + 1;
  });

  let primaryExt = "";
  let maxCount = 0;
  for (const [ext, count] of Object.entries(extensionMap)) {
    if (count > maxCount) {
      maxCount = count;
      primaryExt = ext;
    }
  }

  switch (primaryExt) {
    case ".ts":
    case ".tsx":
      return "TypeScript";
    case ".js":
    case ".jsx":
      return "JavaScript";
    case ".py":
      return "Python";
    case ".rs":
      return "Rust";
    case ".go":
      return "Go";
    default:
      return "TypeScript";
  }
}

/**
 * Indexes progress updates to the repository logs.
 */
async function logProgress(repoId: string, message: string): Promise<void> {
  const timestamp = new Date().toLocaleTimeString();
  const logLine = `[${timestamp}] ${message}`;
  console.log(message);
  
  await executeQuery(`
    UPDATE repositories
    SET logs = CASE 
      WHEN logs IS NULL OR logs = '' THEN ?::text 
      ELSE logs || E'\n' || ?::text 
    END
    WHERE id = ?
  `, [logLine, logLine, repoId]);
}

/**
 * Indexes a repository directory.
 */
export async function indexRepository(dirPathOrUrl: string, userId: string = ""): Promise<string> {
  let targetPath = dirPathOrUrl;
  let repoId = "";
  let repoName = "";
  const isGitUrl = dirPathOrUrl.startsWith("http://") || 
                    dirPathOrUrl.startsWith("https://") || 
                    dirPathOrUrl.startsWith("git@") || 
                    dirPathOrUrl.includes("github.com");

  if (!userId) {
    userId = "cli-local";
  }

  repoId = generateRepoId(userId, dirPathOrUrl);
  repoName = extractRepoName(dirPathOrUrl);

  if (isGitUrl) {
    targetPath = path.resolve(`./data/cloned-repos/${repoId}`);
  } else {
    targetPath = path.resolve(dirPathOrUrl);
  }

  // 1. Resolve Repository Metadata
  const absoluteDir = path.resolve(targetPath);
  let owner = "local";
  let description = `Local codebase at ${absoluteDir}`;
  const isGit = fs.existsSync(path.join(absoluteDir, ".git")) || isGitUrl;

  // Insert initial indexing record immediately so progress logs have a record to write to
  await executeQuery(`
    INSERT INTO repositories (id, name, owner, path, status, language, stars, files, nodes, edges, lastIndexed, description, logs, userId)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      owner = EXCLUDED.owner,
      path = EXCLUDED.path,
      status = EXCLUDED.status,
      language = EXCLUDED.language,
      stars = EXCLUDED.stars,
      files = EXCLUDED.files,
      nodes = EXCLUDED.nodes,
      edges = EXCLUDED.edges,
      lastIndexed = EXCLUDED.lastIndexed,
      description = EXCLUDED.description,
      userId = EXCLUDED.userId
  `, [repoId, repoName, owner, absoluteDir, "indexing", "TypeScript", 0, 0, 0, 0, new Date().toLocaleTimeString(), description, "", userId]);

  try {
    await logProgress(repoId, `Starting indexing process for repo: ${repoId}`);

    if (isGitUrl) {
      await executeQuery("UPDATE repositories SET status = ? WHERE id = ?", ["cloning", repoId]);
      await logProgress(repoId, `Detected Git URL. Cloning repository ${dirPathOrUrl} to ${absoluteDir}...`);
      
      let cloneUrl = dirPathOrUrl;
      if (userId && dirPathOrUrl.includes("github.com")) {
        try {
          const userRows = await executeQuery("SELECT githubAccessToken FROM users WHERE id = ?", [userId]);
          const githubAccessToken = userRows.length > 0 ? userRows[0].githubAccessToken : null;
          if (githubAccessToken) {
            cloneUrl = dirPathOrUrl.replace("https://github.com/", `https://oauth2:${githubAccessToken}@github.com/`);
          }
        } catch (err) {
          console.warn("Failed to retrieve githubAccessToken for cloning authorization:", err);
        }
      }

      await cloneRepository(cloneUrl, absoluteDir);
      await logProgress(repoId, `Successfully cloned repository ${repoId}.`);

      // Try to parse git owner and name from cloned remote
      try {
        const { simpleGit } = await import("simple-git");
        const git = simpleGit(absoluteDir);
        const remotes = await git.getRemotes(true);
        const origin = remotes.find(r => r.name === "origin");
        if (origin && origin.refs.fetch) {
          const fetchUrl = origin.refs.fetch;
          const match = fetchUrl.match(/github\.com[/:]([^/]+)\/([^.]+)/);
          if (match) {
            owner = match[1];
            repoName = match[2];
            description = `GitHub repository ${owner}/${repoName}`;
            await executeQuery(`
              UPDATE repositories
              SET name = ?, owner = ?, description = ?
              WHERE id = ?
            `, [repoName, owner, description, repoId]);
          }
        }
      } catch (err) {
        await logProgress(repoId, `Note: Failed to parse remote git metadata: ${err}`);
      }
    } else if (isGit) {
      try {
        const { simpleGit } = await import("simple-git");
        const git = simpleGit(absoluteDir);
        const remotes = await git.getRemotes(true);
        const origin = remotes.find(r => r.name === "origin");
        if (origin && origin.refs.fetch) {
          const fetchUrl = origin.refs.fetch;
          const match = fetchUrl.match(/github\.com[/:]([^/]+)\/([^.]+)/);
          if (match) {
            owner = match[1];
            repoName = match[2];
            description = `GitHub repository ${owner}/${repoName}`;
            await executeQuery(`
              UPDATE repositories
              SET name = ?, owner = ?, description = ?
              WHERE id = ?
            `, [repoName, owner, description, repoId]);
          }
        }
      } catch (err) {
        console.warn("Failed to retrieve git remote details:", err);
      }
    }

    // 3. Clear existing repository files/nodes/vectors
    await clearRepoData(repoId);
    await logProgress(repoId, `Cleared existing database tables for repository ID: ${repoId}.`);

    // 4. Fetch all source files
    await executeQuery("UPDATE repositories SET status = ? WHERE id = ?", ["parsing", repoId]);
    await logProgress(repoId, "Scanning directory for source files...");
    const files = await getSourceFiles(absoluteDir);
    await logProgress(repoId, `Found ${files.length} source files to index.`);

    const primaryLang = detectPrimaryLanguage(files);

    const allExtractedNodes: ExtractedNode[] = [];
    const fileToNodesMap = new Map<string, ExtractedNode[]>();

    // 5. Parse AST for all files
    await logProgress(repoId, "Parsing file structures (generating AST nodes)...");
    for (const file of files) {
      try {
        const fileNodes = parseFile(file);
        fileToNodesMap.set(file, fileNodes);
        allExtractedNodes.push(...fileNodes);
      } catch (err) {
        await logProgress(repoId, `Failed to parse file ${file}: ${err}`);
      }
    }

    await logProgress(repoId, `Parsed all files. Total extracted AST entities: ${allExtractedNodes.length}`);

    // 6. Insert nodes into MySQL database
    await executeQuery("UPDATE repositories SET status = ? WHERE id = ?", ["db", repoId]);
    await logProgress(repoId, "Storing extracted nodes in MySQL database...");
    for (const node of allExtractedNodes) {
      await insertNode({
        id: node.id,
        repoId,
        type: node.type,
        name: node.name,
        filePath: node.filePath,
        startLine: node.startLine,
        endLine: node.endLine,
        content: node.content
      });
    }

    // 7. Build Graph Relationships (Edges)
    await logProgress(repoId, "Building graph relationship maps (edges)...");
    let edgeCount = 0;
    for (const file of files) {
      const fileNodeId = `file:${file}`;
      const fileNodes = fileToNodesMap.get(file) || [];

      for (const node of fileNodes) {
        if (node.id !== fileNodeId) {
          await insertEdge({
            source: fileNodeId,
            target: node.id,
            type: "defines"
          });
          edgeCount++;
        }

        if (node.type === "import") {
          const importRegex = /(?:import|from|require)\s*\(?\s*['"]([^'"]+)['"]/;
          const match = node.content.match(importRegex);
          if (match && match[1]) {
            const importPath = match[1];
            const resolvedImport = resolveImportPath(file, importPath, files);
            if (resolvedImport) {
              await insertEdge({
                source: fileNodeId,
                target: `file:${resolvedImport}`,
                type: "imports"
              });
              edgeCount++;
            }
          }
        }
      }
    }

    // 8. Compute embeddings in batches and save
    await executeQuery("UPDATE repositories SET status = ? WHERE id = ?", ["embeddings", repoId]);
    await logProgress(repoId, "Computing semantic vector embeddings...");
    const nodesToEmbed = allExtractedNodes.filter(
      n => n.type === "file" || n.type === "function" || n.type === "class" || n.type === "interface"
    );

    const batchSize = 25;
    for (let i = 0; i < nodesToEmbed.length; i += batchSize) {
      const batch = nodesToEmbed.slice(i, i + batchSize);
      const contents = batch.map(n => n.content);

      await logProgress(repoId, `Computing embeddings batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(nodesToEmbed.length / batchSize)} (${batch.length} items)...`);
      
      try {
        const embeddings = await getEmbeddings(contents);
        for (let j = 0; j < batch.length; j++) {
          await insertVector({
            node_id: batch[j].id,
            repoId,
            embedding: embeddings[j],
            filePath: batch[j].filePath,
            content: batch[j].content
          });
        }
      } catch (err) {
        await logProgress(repoId, `Failed to generate embeddings batch starting at index ${i}: ${err}`);
        throw err;
      }
    }

    // Run codebase static analysis and git collector
    await logProgress(repoId, "Running codebase static analysis, Git history loggers, and vulnerability audit...");
    try {
      await runCodebaseAnalysis(repoId, absoluteDir);
    } catch (analysisErr) {
      await logProgress(repoId, `Warning: Codebase static analysis engine returned an error: ${analysisErr}`);
      console.error(analysisErr);
    }

    // Update repository stats on completion
    await executeQuery(`
      UPDATE repositories
      SET status = ?, files = ?, nodes = ?, edges = ?, language = ?, lastIndexed = ?
      WHERE id = ?
    `, ["indexed", files.length, allExtractedNodes.length, edgeCount, primaryLang, new Date().toLocaleString(), repoId]);

    try {
      if (userId) {
        await executeQuery(
          "INSERT INTO notifications (userId, message, createdAt) VALUES (?, ?, ?)",
          [userId, `Repository "${repoName || repoId}" successfully indexed!`, new Date().toISOString()]
        );
      }
    } catch (notifyErr) {
      console.error("Failed to insert success notification:", notifyErr);
    }

    await logProgress(repoId, "SUCCESS: Repository indexed successfully.");
    return repoId;
  } catch (err: any) {
    await executeQuery(`
      UPDATE repositories
      SET status = ?
      WHERE id = ?
    `, ["failed", repoId]);

    try {
      if (userId) {
        await executeQuery(
          "INSERT INTO notifications (userId, message, createdAt) VALUES (?, ?, ?)",
          [userId, `Failed to index repository "${repoName || repoId || dirPathOrUrl}".`, new Date().toISOString()]
        );
      }
    } catch (notifyErr) {
      console.error("Failed to insert error notification:", notifyErr);
    }

    await logProgress(repoId, `ERROR: Indexing failed: ${err.message || String(err)}`);
    throw err;
  }
}
