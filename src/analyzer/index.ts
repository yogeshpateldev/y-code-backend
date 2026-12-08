import { simpleGit } from "simple-git";
import path from "path";
import fs from "fs";
import { executeQuery } from "../db/postgres.js";

interface DbNode {
  id: string;
  repoId: string;
  type: string;
  name: string;
  filePath: string;
  startLine: number;
  endLine: number;
  content: string;
}

interface DbEdge {
  source: string;
  target: string;
  type: string;
}

/**
 * Triggers full static analysis, git logging, security audits, and metric mapping.
 */
export async function runCodebaseAnalysis(repoId: string, localRepoPath: string): Promise<void> {
  console.log(`Starting codebase static analysis for repository ${repoId} at: ${localRepoPath}`);

  try {
    // Clear prior analysis results so re-indexing does not accumulate stale rows
    await executeQuery("DELETE FROM security_findings WHERE repoId = ?", [repoId]);
    await executeQuery("DELETE FROM git_analytics WHERE repoId = ?", [repoId]);
    await executeQuery("DELETE FROM node_metrics WHERE repoId = ?", [repoId]);

    // 1. Fetch nodes and edges from database
    const nodes = (await executeQuery("SELECT * FROM nodes WHERE repoId = ?", [repoId])) as DbNode[];
    const edges = (await executeQuery(
      "SELECT * FROM edges WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) OR target IN (SELECT id FROM nodes WHERE repoId = ?)",
      [repoId, repoId]
    )) as DbEdge[];

    console.log(`Analyzing ${nodes.length} nodes and ${edges.length} edges...`);

    // 2. Initialize Simple Git
    let git: any = null;
    let isGitRepo = false;
    try {
      if (fs.existsSync(path.join(localRepoPath, ".git"))) {
        git = simpleGit(localRepoPath);
        isGitRepo = true;
        console.log("Git repository detected. Collecting history logs...");
      } else {
        console.log("No .git folder found. Skipping git history collectors.");
      }
    } catch (gitErr) {
      console.warn("Failed to initialize git reader:", gitErr);
    }

    // 3. Map unique files
    const uniqueFiles = Array.from(new Set(nodes.map(n => n.filePath)));

    // 4. Perform AST complexity & security auditing
    for (const node of nodes) {
      // 4a. Complexity
      const complexity = calculateComplexity(node);

      // 4b. Line counts
      const lines = node.content.split("\n");
      const linesCount = lines.length;

      // 4c. Comment lines
      let commentLines = 0;
      lines.forEach(l => {
        const trimmed = l.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
          commentLines++;
        }
      });

      // 4d. Check if unused (Dead code detection)
      // Any function or class with zero incoming edges from other files/entities is flagged
      let isUnused = 0;
      if (["function", "class", "interface"].includes(node.type)) {
        const hasIncoming = edges.some(e => e.target === node.id);
        const isCommonEntry = ["main", "App", "server", "index", "route", "Route", "db", "mysql", "auth"].includes(
          node.name.toLowerCase()
        ) || node.filePath.includes("routes/") || node.filePath.includes("controllers/") || node.name.startsWith("server.") || node.name.startsWith("router.") || node.name.startsWith("app.");
        
        if (!hasIncoming && !isCommonEntry) {
          isUnused = 1;
        }
      }

      // Save node metrics
      await executeQuery(
        `INSERT INTO node_metrics (node_id, repoId, complexity, linesCount, commentLines, isUnused) 
         VALUES (?, ?, ?, ?, ?, ?) 
         ON CONFLICT (node_id) DO UPDATE SET
           complexity = EXCLUDED.complexity,
           linesCount = EXCLUDED.linesCount,
           commentLines = EXCLUDED.commentLines,
           isUnused = EXCLUDED.isUnused,
           similarityGroup = NULL`,
        [node.id, repoId, complexity, linesCount, commentLines, isUnused]
      );

      // 4e. Security Auditor
      await runSecurityAuditor(repoId, node);
    }

    // 5. Duplicate Logic detection (Jaccard similarity > 85% on cleaned contents)
    await runDuplicateDetector(repoId, nodes);

    // 6. Perform Git history logs per file
    if (isGitRepo && git) {
      for (const filePath of uniqueFiles) {
        try {
          // Resolve relative path
          let relPath = filePath;
          if (filePath.startsWith(localRepoPath)) {
            relPath = path.relative(localRepoPath, filePath);
          }
          relPath = relPath.replace(/\\/g, "/"); // normalize separator

          // Git Log
          const logs = await git.log({ file: relPath, maxCount: 200 });
          const commitsCount = logs.total || logs.all.length;

          // Unique Contributors
          const authors = logs.all.map((c: any) => c.author_name);
          const uniqueAuthors = Array.from(new Set(authors));
          const contributorsCount = uniqueAuthors.length;

          // Last Commit Date
          const lastCommitDate = logs.latest ? logs.latest.date : new Date().toISOString();

          // Recent commits frequency (commits in last 30 days)
          const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
          const recentCommits = logs.all.filter((c: any) => new Date(c.date).getTime() > thirtyDaysAgo);
          const recentCommitFrequency = recentCommits.length.toString();

          // Contribution Distribution
          const distribution: { [author: string]: number } = {};
          authors.forEach((auth: string) => {
            distribution[auth] = (distribution[auth] || 0) + 1;
          });
          const contributionDistribution = JSON.stringify(distribution);

          await executeQuery(
            `INSERT INTO git_analytics (repoId, filePath, commitsCount, contributorsCount, lastCommitDate, recentCommitFrequency, contributionDistribution) 
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (repoId, filePath) DO UPDATE SET
               commitsCount = EXCLUDED.commitsCount,
               contributorsCount = EXCLUDED.contributorsCount,
               lastCommitDate = EXCLUDED.lastCommitDate,
               recentCommitFrequency = EXCLUDED.recentCommitFrequency,
               contributionDistribution = EXCLUDED.contributionDistribution`,
            [repoId, filePath, commitsCount, contributorsCount, lastCommitDate, recentCommitFrequency, contributionDistribution]
          );
        } catch (gitFileErr) {
          // File might be newly created or untracked
          // Insert empty fallback
          await executeQuery(
            `INSERT INTO git_analytics (repoId, filePath, commitsCount, contributorsCount, lastCommitDate, recentCommitFrequency, contributionDistribution) 
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (repoId, filePath) DO UPDATE SET commitsCount = EXCLUDED.commitsCount`,
            [repoId, filePath, 0, 0, new Date().toISOString(), "0", "{}"]
          );
        }
      }
    } else {
      // Seed fallback metrics for non-git directory indexing
      for (const filePath of uniqueFiles) {
        await executeQuery(
          `INSERT INTO git_analytics (repoId, filePath, commitsCount, contributorsCount, lastCommitDate, recentCommitFrequency, contributionDistribution) 
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (repoId, filePath) DO UPDATE SET commitsCount = EXCLUDED.commitsCount`,
          [repoId, filePath, 0, 0, new Date().toISOString(), "0", "{}"]
        );
      }
    }

    console.log("Codebase analysis run completed successfully!");
  } catch (err: any) {
    console.error("Failed to run codebase analysis:", err);
  }
}

/**
 * Calculates cyclomatic complexity index based on branching logic keywords in code string.
 */
function calculateComplexity(node: DbNode): number {
  if (node.type === "file") return 0; // files aggregate their child node values

  let complexity = 1;
  const content = node.content;

  // Branch patterns in typical JS/TS structures
  const branchKeywords = [
    /\bif\s*\(/g,
    /\belse\s+if\s*\(/g,
    /\bfor\s*\(/g,
    /\bwhile\s*\(/g,
    /\bcatch\s*\(/g,
    /\bcase\s+/g,
    /\b&&/g,
    /\b\|\|/g,
    /\?/g // ternary operator
  ];

  branchKeywords.forEach(pattern => {
    const matches = content.match(pattern);
    if (matches) {
      complexity += matches.length;
    }
  });

  return complexity;
}

/**
 * Audit checks for hardcoded credentials, eval executions, and dangerous queries.
 */
async function runSecurityAuditor(repoId: string, node: DbNode): Promise<void> {
  const content = node.content;
  const rules = [
    {
      name: "Hardcoded Credential / Secret Key",
      severity: "high",
      pattern: /(?:secret|apikey|passwd|password|token|private_key|client_secret)\s*[:=]\s*['"]([a-zA-Z0-9_\-\.]{12,})['"]/i,
      explanation: "A potential hardcoded api key, private credential, or access token was found assigned in the source code.",
      remediation: "Move sensitive parameters to environment variables (`process.env`) or a secure vault configuration."
    },
    {
      name: "Dangerous Eval execution",
      severity: "high",
      pattern: /\beval\s*\(|\bnew\s+Function\s*\(/g,
      explanation: "Using eval() or dynamic Function constructors compiles and runs arbitrary code strings, opening high vulnerability to code injections.",
      remediation: "Refactor logic to use safe json parses, map lookup properties, or static methods."
    },
    {
      name: "Dangerous System command execution",
      severity: "medium",
      pattern: /\bexec\s*\(|\bspawn\s*\(/g,
      explanation: "Invoking backend system shell commands using input arguments directly can lead to remote command execute exploits.",
      remediation: "Sanitize arguments, wrap inside strict validation arrays, or avoid direct command shell calls."
    },
    {
      name: "Potential SQL Injection Concatenation",
      severity: "medium",
      pattern: /SELECT\s+.*\s+FROM\s+.*\s+WHERE\s+.*\+\s*[a-zA-Z0-9_]+/i,
      explanation: "Unsafe SQL queries constructed using string concatenation instead of parameterized values can permit malicious query overrides.",
      remediation: "Always use parameterized arguments/prepared bindings (e.g. `connection.execute(query, [args])`)."
    }
  ];

  for (const rule of rules) {
    const matches = content.match(rule.pattern);
    if (matches) {
      // Avoid false positives on placeholder strings
      const matchString = matches[0];
      const isPlaceholder = /your_|mySecret|demo_|placeholder|xxxx|1234/i.test(matchString);

      if (!isPlaceholder) {
        // Calculate approx line number inside node
        const nodeLines = content.split("\n");
        let matchedLineOffset = 0;
        for (let idx = 0; idx < nodeLines.length; idx++) {
          if (nodeLines[idx].includes(matches[1] || matchString.substring(0, 15))) {
            matchedLineOffset = idx;
            break;
          }
        }
        const line = node.startLine + matchedLineOffset;

        await executeQuery(
          `INSERT INTO security_findings (repoId, filePath, line, severity, ruleName, evidence, explanation, remediation) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            repoId,
            node.filePath,
            line,
            rule.severity,
            rule.name,
            matchString,
            rule.explanation,
            rule.remediation
          ]
        );
      }
    }
  }
}

/**
 * Searches for duplicate code using sliding-window string similarity (Jaccard) for functions.
 */
async function runDuplicateDetector(repoId: string, nodes: DbNode[]): Promise<void> {
  const functions = nodes.filter(n => n.type === "function" && n.content.split("\n").length >= 6);
  if (functions.length < 2) return;

  const groupedIds = new Set<string>();
  let currentGroupIndex = 1;

  for (let i = 0; i < functions.length; i++) {
    const nodeA = functions[i];
    if (groupedIds.has(nodeA.id)) continue;

    const wordsA = new Set(nodeA.content.toLowerCase().match(/\w+/g) || []);
    if (wordsA.size < 15) continue; // skip tiny helpers

    const matchingCluster: DbNode[] = [nodeA];

    for (let j = i + 1; j < functions.length; j++) {
      const nodeB = functions[j];
      if (groupedIds.has(nodeB.id)) continue;

      const wordsB = new Set(nodeB.content.toLowerCase().match(/\w+/g) || []);
      if (wordsB.size < 15) continue;

      // Jaccard similarity index
      const intersection = new Set([...wordsA].filter(x => wordsB.has(x)));
      const union = new Set([...wordsA, ...wordsB]);
      const similarity = intersection.size / union.size;

      if (similarity > 0.85) {
        matchingCluster.push(nodeB);
      }
    }

    if (matchingCluster.length > 1) {
      const groupName = `duplicate_group_${repoId}_${currentGroupIndex}`;
      for (const node of matchingCluster) {
        groupedIds.add(node.id);
        await executeQuery(
          "UPDATE node_metrics SET similarityGroup = ? WHERE node_id = ?",
          [groupName, node.id]
        );
      }
      currentGroupIndex++;
    }
  }
}
