import { getEmbedding } from "../db/embeddings.js";
import { getAllVectors, DbNode, executeQuery, DbVector } from "../db/postgres.js";
import * as path from "path";

export interface SearchResult {
  node: DbNode;
  score: number;
  relatedNodes: {
    node: DbNode;
    edgeType: string;
    direction: "in" | "out";
  }[];
}

function dotProduct(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0) {
    return 0;
  }
  if (a.length !== b.length) {
    return 0;
  }
  let sum = 0;
  const len = a.length;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return Number.isFinite(sum) ? sum : 0;
}

/**
 * Retrieves a node by ID.
 */
async function getNodeById(id: string): Promise<DbNode | null> {
  const rows = await executeQuery("SELECT * FROM nodes WHERE id = ?", [id]);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Retrieves all direct neighbors connected to a node in the graph.
 */
async function getRelatedNodes(nodeId: string): Promise<{ node: DbNode; edgeType: string; direction: "in" | "out" }[]> {
  const relations: { node: DbNode; edgeType: string; direction: "in" | "out" }[] = [];

  // Outgoing edges (nodeId -> target)
  const rowsOut = await executeQuery(`
    SELECT n.*, e.type as edgeType 
    FROM nodes n 
    JOIN edges e ON e.target = n.id 
    WHERE e.source = ?
  `, [nodeId]);

  rowsOut.forEach((row: any) => {
    const edgeType = row.edgeType;
    const cleanRow = { ...row };
    delete cleanRow.edgeType;
    relations.push({
      node: cleanRow as DbNode,
      edgeType,
      direction: "out"
    });
  });

  // Incoming edges (source -> nodeId)
  const rowsIn = await executeQuery(`
    SELECT n.*, e.type as edgeType 
    FROM nodes n 
    JOIN edges e ON e.source = n.id 
    WHERE e.target = ?
  `, [nodeId]);

  rowsIn.forEach((row: any) => {
    const edgeType = row.edgeType;
    const cleanRow = { ...row };
    delete cleanRow.edgeType;
    relations.push({
      node: cleanRow as DbNode,
      edgeType,
      direction: "in"
    });
  });

  return relations;
}

/**
 * Performs a hybrid search over the codebase using vector similarity and MySQL graph relation traversal.
 */
export async function hybridSearch(query: string, topK: number = 5, repoId?: string): Promise<SearchResult[]> {
  // 1. Get query embedding
  const queryEmbedding = await getEmbedding(query);

  // 2. Fetch all database vectors
  const dbVectors = await getAllVectors(repoId);
  if (dbVectors.length === 0) {
    return [];
  }

  // 3. Compute cosine similarity scores (dot product since embeddings are unit normalized)
  const scoredNodes = dbVectors.map(v => {
    const score = dotProduct(queryEmbedding, v.embedding);
    return {
      node_id: v.node_id,
      score
    };
  });

  // 4. Sort and select top-K
  scoredNodes.sort((a, b) => b.score - a.score);
  const topScored = scoredNodes.slice(0, topK);

  // 5. Hydrate with full node contents and traverse graph edges
  const results: SearchResult[] = [];
  for (const item of topScored) {
    const node = await getNodeById(item.node_id);
    if (node) {
      const related = await getRelatedNodes(item.node_id);
      results.push({
        node,
        score: item.score,
        relatedNodes: related
      });
    }
  }

  return results;
}

/**
 * Truncates source code content if it exceeds a certain number of lines.
 */
function truncateCode(code: string, maxLines = 80): string {
  const lines = code.split("\n");
  if (lines.length > maxLines) {
    return lines.slice(0, maxLines).join("\n") + "\n\n// [... code truncated to save token space ...]";
  }
  return code;
}

/**
 * Formats search results into a clean markdown format for presentation or LLM prompting.
 */
export function formatSearchResults(results: SearchResult[], relativeToDir?: string): string {
  if (results.length === 0) {
    return "No code context retrieved.";
  }

  return results.map((res, index) => {
    const node = res.node;
    const filePath = relativeToDir ? path.relative(relativeToDir, node.filePath) : node.filePath;
    
    let md = `---
[Context #${index + 1}] Entity: ${node.type.toUpperCase()} "${node.name}"
File: ${filePath} (Lines ${node.startLine}-${node.endLine})
Relevance Score: ${res.score.toFixed(4)}
Content:
\`\`\`${path.extname(node.filePath).substring(1) || "javascript"}
${truncateCode(node.content, 160)}
\`\`\``;

    if (res.relatedNodes.length > 0) {
      md += "\nStructural Connections (Codebase Dependency Graph Expansion):";
      // Deduplicate connections to keep formatting short
      const seen = new Set<string>();
      let embeddedCodeBlocksCount = 0;

      res.relatedNodes.forEach(rel => {
        const relPath = relativeToDir ? path.relative(relativeToDir, rel.node.filePath) : rel.node.filePath;
        const key = `${rel.edgeType}:${rel.node.type}:${rel.node.name}`;
        if (!seen.has(key)) {
          seen.add(key);
          
          let relationDesc = "";
          if (rel.edgeType === "defines") {
            if (rel.direction === "out") {
              relationDesc = `Defines [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            } else {
              relationDesc = `Defined in [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            }
          } else if (rel.edgeType === "imports") {
            if (rel.direction === "out") {
              relationDesc = `Imports [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            } else {
              relationDesc = `Imported by [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            }
          } else {
            if (rel.direction === "out") {
              relationDesc = `References [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            } else {
              relationDesc = `Referenced by [${rel.node.type.toUpperCase()}] "${rel.node.name}" in ${relPath}`;
            }
          }

          md += `\n  - ${relationDesc}`;

          // Pull in code if node has content and we haven't reached our budget limit
          const canEmbedCode = rel.node.content && ["file", "function", "class", "interface"].includes(rel.node.type);
          
          // Avoid redundancy: if the main node is a 'file', don't print code of functions defined INSIDE that file
          const isRedundantDefinition = node.type === "file" && rel.edgeType === "defines" && rel.direction === "out";

          if (canEmbedCode && !isRedundantDefinition && embeddedCodeBlocksCount < 2) {
            const relLang = path.extname(rel.node.filePath).substring(1) || "javascript";
            const processedCode = truncateCode(rel.node.content);
            
            md += `\n    [Connected Code Content for ${rel.node.type.toUpperCase()} "${rel.node.name}"]:`;
            md += `\n    \`\`\`${relLang}\n${processedCode.split("\n").map(line => "    " + line).join("\n")}\n    \`\`\``;
            
            embeddedCodeBlocksCount++;
          }
        }
      });
    }
    
    return md;
  }).join("\n\n");
}
