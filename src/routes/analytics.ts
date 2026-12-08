import { FastifyInstance } from "fastify";
import { executeQuery } from "../db/postgres.js";

interface ParamsWithId {
  id: string;
}

interface QueryWithNode {
  nodeId: string;
  depth?: string;
}

export default async function analyticsRoutes(server: FastifyInstance) {

  // 1. Get Codebase Health Score card
  server.get<{ Params: ParamsWithId }>("/repositories/:id/health", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;

    try {
      // Verify repository exists and belongs to user
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      // Fetch node metrics & security findings
      const metrics = await executeQuery("SELECT * FROM node_metrics WHERE repoId = ?", [repoId]);
      const security = await executeQuery("SELECT id, severity FROM security_findings WHERE repoId = ?", [repoId]);
      const nodes = await executeQuery("SELECT id, filePath, type FROM nodes WHERE repoId = ?", [repoId]) as any[];
      const functionMetrics = await executeQuery(
        "SELECT m.node_id, m.commentLines, n.type FROM node_metrics m JOIN nodes n ON n.id = m.node_id WHERE m.repoId = ? AND n.type = 'function'",
        [repoId]
      ) as any[];

      const totalFiles = nodes.filter((n: any) => n.type === "file").length;
      const testFiles = nodes.filter((n: any) => n.filePath.includes(".test.") || n.filePath.includes(".spec.") || n.filePath.includes("__tests__")).length;

      // 1a. Complexity Score
      let avgComplexity = 0;
      let complexityScore = 100;
      if (metrics.length > 0) {
        const sumComplexity = metrics.reduce((acc: number, m: any) => acc + m.complexity, 0);
        avgComplexity = sumComplexity / metrics.length;
        complexityScore = Math.max(0, Math.min(100, Math.round(100 - avgComplexity * 4.5)));
      }

      // 1b. Security Score
      const highVulnerabilities = security.filter((s: any) => s.severity === "high").length;
      const medVulnerabilities = security.filter((s: any) => s.severity === "medium").length;
      const lowVulnerabilities = security.filter((s: any) => s.severity === "low").length;
      const securityScore = Math.max(0, Math.min(100, 100 - (highVulnerabilities * 20 + medVulnerabilities * 5 + lowVulnerabilities * 2)));

      // 1c. Documentation Score
      // Percentage of function nodes with at least one comment line detected during static analysis
      let docScore = 90; // default baseline
      const functions = nodes.filter((n: any) => n.type === "function");
      if (functionMetrics.length > 0) {
        const documentedCount = functionMetrics.filter((m: any) => Number(m.commentLines) > 0).length;
        docScore = Math.round((documentedCount / functionMetrics.length) * 100);
      } else if (functions.length === 0) {
        docScore = 100;
      }

      // 1d. Testing Index
      // Ratio of test files relative to total code files
      const testRatio = totalFiles > 0 ? testFiles / totalFiles : 0;
      const testingScore = Math.min(100, Math.round(testRatio * 400)); // 25% test file ratio = 100% test score

      // 1e. Duplicates Score
      const duplicateFunctions = metrics.filter((m: any) => m.similarityGroup !== null).length;
      const duplicateScore = Math.max(0, 100 - Math.round((duplicateFunctions / Math.max(1, functions.length)) * 120));

      // 1f. Maintainability (overall composite weight)
      const overall = Math.round(
        complexityScore * 0.2 +
        securityScore * 0.3 +
        docScore * 0.15 +
        testingScore * 0.15 +
        duplicateScore * 0.2
      );

      return {
        success: true,
        health: {
          overall,
          dimensions: {
            complexity: complexityScore,
            security: securityScore,
            documentation: docScore,
            testing: testingScore,
            duplicates: duplicateScore,
            quality: Math.round((complexityScore + duplicateScore) / 2)
          },
          evidence: {
            totalFiles,
            testFilesCount: testFiles,
            avgComplexity: parseFloat(avgComplexity.toFixed(2)),
            securityFindingsCount: security.length,
            duplicateFunctionsCount: duplicateFunctions
          }
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to compute codebase health: ${err.message || err}` };
    }
  });

  // 2. Get Security Vulnerability findings
  server.get<{ Params: ParamsWithId }>("/repositories/:id/security", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const findings = await executeQuery("SELECT * FROM security_findings WHERE repoId = ? ORDER BY line ASC", [repoId]);
      return { success: true, findings };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch security findings: ${err.message || err}` };
    }
  });

  // 3. Get Git commit analytics & Hotspots
  server.get<{ Params: ParamsWithId }>("/repositories/:id/git", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const gitData = await executeQuery("SELECT * FROM git_analytics WHERE repoId = ?", [repoId]);
      const metrics = await executeQuery("SELECT * FROM node_metrics WHERE repoId = ?", [repoId]);
      const nodes = await executeQuery("SELECT id, filePath, name, type FROM nodes WHERE repoId = ?", [repoId]);

      // Calculate Hotspots: files with high modification count + high cyclomatic complexity
      const hotspots = gitData.map((fileLog: any) => {
        // Aggregate complexity of all children defined in this file
        const childNodes = nodes.filter((n: any) => n.filePath === fileLog.filePath);
        const maxComplexity = childNodes.reduce((max: number, n: any) => {
          const m = metrics.find((x: any) => x.node_id === n.id);
          return m && m.complexity > max ? m.complexity : max;
        }, 1);

        // Risk rating formula based on commit count and AST complexity
        const riskScore = Math.min(100, Math.round(fileLog.commitsCount * 1.5 + maxComplexity * 8));

        return {
          filePath: fileLog.filePath,
          commitsCount: fileLog.commitsCount,
          contributorsCount: fileLog.contributorsCount,
          lastCommitDate: fileLog.lastCommitDate,
          recentCommitFrequency: fileLog.recentCommitFrequency,
          contributionDistribution: JSON.parse(fileLog.contributionDistribution || "{}"),
          maxComplexity,
          riskScore
        };
      });

      // Sort by risk descending
      hotspots.sort((a: any, b: any) => b.riskScore - a.riskScore);

      return {
        success: true,
        analytics: gitData,
        hotspots: hotspots.slice(0, 10) // top 10 hotspots
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch git history analytics: ${err.message || err}` };
    }
  });

  // 4. Get Dead Code (unused functions/classes)
  server.get<{ Params: ParamsWithId }>("/repositories/:id/dead-code", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const deadNodes = await executeQuery(`
        SELECT n.id, n.name, n.type, n.filePath, n.startLine, n.endLine, m.complexity, m.linesCount
        FROM nodes n
        JOIN node_metrics m ON m.node_id = n.id
        WHERE m.repoId = ? AND m.isUnused = 1
      `, [repoId]);

      return { success: true, deadCode: deadNodes };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to retrieve unused nodes: ${err.message || err}` };
    }
  });

  // 5. Get Duplicate Code Logic clusters
  server.get<{ Params: ParamsWithId }>("/repositories/:id/duplicates", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const duplicates = await executeQuery(`
        SELECT n.id, n.name, n.type, n.filePath, n.startLine, n.endLine, n.content, m.similarityGroup
        FROM nodes n
        JOIN node_metrics m ON m.node_id = n.id
        WHERE m.repoId = ? AND m.similarityGroup IS NOT NULL
        ORDER BY m.similarityGroup ASC
      `, [repoId]);

      // Group by similarity cluster
      const clusters: { [group: string]: any[] } = {};
      duplicates.forEach((row: any) => {
        if (!clusters[row.similarityGroup]) {
          clusters[row.similarityGroup] = [];
        }
        clusters[row.similarityGroup].push(row);
      });

      return { success: true, clusters };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to fetch duplicated logic: ${err.message || err}` };
    }
  });

  // 6. Transitive Impact Path Traversal
  server.get<{ Params: ParamsWithId; Querystring: QueryWithNode }>("/repositories/:id/impact", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    const { nodeId, depth = "3" } = request.query;

    if (!nodeId) {
      reply.status(400);
      return { error: "Missing required query parameters: nodeId" };
    }

    const maxDepth = parseInt(depth, 10);

    try {
      // Verify ownership
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      // Fetch all edges and nodes for this repository
      const nodes = await executeQuery("SELECT id, name, type, filePath FROM nodes WHERE repoId = ?", [repoId]);
      const edges = await executeQuery(
        "SELECT source, target, type FROM edges WHERE source IN (SELECT id FROM nodes WHERE repoId = ?) OR target IN (SELECT id FROM nodes WHERE repoId = ?)",
        [repoId, repoId]
      );

      // We want to find what is AFFECTED by a change in nodeId.
      // Dependents query: what is incoming to nodeId?
      // Edge is source -> target (source imports/references target).
      // So if target changes, source is affected.
      // Therefore, we traverse BACKWARDS along edges (from target to source).

      const affectedIds = new Set<string>();
      const edgesQueue: { targetId: string; currentDepth: number }[] = [{ targetId: nodeId, currentDepth: 0 }];
      const traversed = new Set<string>();
      const pathChains: { source: string; target: string; type: string }[] = [];

      while (edgesQueue.length > 0) {
        const { targetId, currentDepth } = edgesQueue.shift()!;
        if (currentDepth >= maxDepth || traversed.has(targetId)) continue;
        traversed.add(targetId);

        // Find incoming edges where target = targetId
        const incomingEdges = edges.filter((e: any) => e.target === targetId);
        incomingEdges.forEach((edge: any) => {
          affectedIds.add(edge.source);
          pathChains.push(edge);
          edgesQueue.push({ targetId: edge.source, currentDepth: currentDepth + 1 });
        });
      }

      const affectedNodes = nodes.filter((n: any) => affectedIds.has(n.id));
      const impactedFiles = Array.from(new Set(affectedNodes.map((n: any) => n.filePath)));
      const impactedApis = affectedNodes.filter((n: any) => n.name.startsWith("router.") || n.name.startsWith("server.") || n.name.startsWith("app."));

      return {
        success: true,
        summary: {
          totalAffectedEntities: affectedNodes.length,
          totalAffectedFiles: impactedFiles.length,
          affectedApisCount: impactedApis.length
        },
        affectedNodes,
        impactedFiles,
        pathChains
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to calculate impact tree: ${err.message || err}` };
    }
  });

  // 7. Discovered API Routes and DB model boundaries
  server.get<{ Params: ParamsWithId }>("/repositories/:id/structure", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const nodes = await executeQuery("SELECT id, name, type, filePath, content FROM nodes WHERE repoId = ?", [repoId]);

      // Detect REST endpoints
      const endpoints: any[] = [];
      const routeRegex = /\b(router|app|server|fastify|api)\.(get|post|put|delete|patch|all)\s*(?:<[^>]+>)?\s*\(\s*['"`]([^'"`]+)['"`]/i;
      
      nodes.forEach((n: any) => {
        const content = n.content || "";
        const match = content.match(routeRegex);
        if (match) {
          endpoints.push({
            id: n.id,
            method: match[2].toUpperCase(),
            route: match[3],
            controller: n.name || match[3],
            filePath: n.filePath
          });
        }
      });

      // Detect Database tables / models / ORM entities / schemas
      const databaseModels: any[] = [];
      const seenModels = new Set<string>();

      nodes.forEach((n: any) => {
        const content = n.content || "";
        const rawFilePath = n.filePath || "";
        const normalizedPath = rawFilePath.replace(/\\/g, "/").toLowerCase();
        const nodeName = n.name || "";
        const nodeType = n.type || "";

        // 1. Check SQL CREATE TABLE (in .sql files or embedded strings)
        const sqlTableMatches = content.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?/gi);
        for (const tm of sqlTableMatches) {
          const tableName = tm[1];
          if (tableName && !seenModels.has(tableName.toLowerCase())) {
            seenModels.add(tableName.toLowerCase());
            databaseModels.push({
              id: `${n.id}:${tableName}`,
              name: tableName,
              type: "sql-table",
              filePath: rawFilePath
            });
          }
        }

        // 2. Check Prisma models
        const prismaMatches = content.matchAll(/model\s+([A-Za-z0-9_]+)\s+\{/g);
        for (const pm of prismaMatches) {
          const modelName = pm[1];
          if (modelName && !seenModels.has(modelName.toLowerCase())) {
            seenModels.add(modelName.toLowerCase());
            databaseModels.push({
              id: `${n.id}:${modelName}`,
              name: modelName,
              type: "prisma-model",
              filePath: rawFilePath
            });
          }
        }

        // 3. Check Drizzle, Mongoose, Sequelize table definitions in JS/TS
        const drizzleMatches = content.matchAll(/(?:export\s+const\s+)?([a-zA-Z0-9_]+)\s*=\s*(?:mysqlTable|pgTable|sqliteTable|defineTable)\s*\(\s*["'`]?([a-zA-Z0-9_]+)["'`]?/gi);
        for (const dm of drizzleMatches) {
          const tableName = dm[2] || dm[1];
          if (tableName && !seenModels.has(tableName.toLowerCase())) {
            seenModels.add(tableName.toLowerCase());
            databaseModels.push({
              id: `${n.id}:${tableName}`,
              name: tableName,
              type: "drizzle-table",
              filePath: rawFilePath
            });
          }
        }

        const mongooseMatches = content.matchAll(/(?:export\s+const\s+)?([a-zA-Z0-9_]+)\s*=\s*(?:mongoose\.)?model\s*\(\s*["'`]?([a-zA-Z0-9_]+)["'`]?/gi);
        for (const mm of mongooseMatches) {
          const modelName = mm[2] || mm[1];
          if (modelName && !seenModels.has(modelName.toLowerCase())) {
            seenModels.add(modelName.toLowerCase());
            databaseModels.push({
              id: `${n.id}:${modelName}`,
              name: modelName,
              type: "mongoose-schema",
              filePath: rawFilePath
            });
          }
        }

        // 4. Check DB Entities, Interfaces & Model Classes
        const isDbPath = normalizedPath.includes("/models/") || 
                         normalizedPath.includes("/schemas/") || 
                         normalizedPath.includes("/entities/") || 
                         normalizedPath.includes("/db/") || 
                         normalizedPath.includes("/database/") ||
                         normalizedPath.endsWith(".prisma") ||
                         normalizedPath.endsWith(".sql");
        
        if (nodeType === "interface" || nodeType === "class") {
          const isDbEntity = /^Db[A-Z]/.test(nodeName) || 
                             /Model$/.test(nodeName) || 
                             /Entity$/.test(nodeName) || 
                             /Schema$/.test(nodeName) || 
                             (isDbPath && /^[A-Z]/.test(nodeName));
          if (isDbEntity && !seenModels.has(nodeName.toLowerCase())) {
            seenModels.add(nodeName.toLowerCase());
            databaseModels.push({
              id: n.id,
              name: nodeName,
              type: nodeType === "interface" ? "interface-entity" : "orm-entity",
              filePath: rawFilePath
            });
          }
        }

        // 5. Check Python Django/SQLAlchemy models
        if (content.includes("models.Model") || content.includes("__tablename__")) {
          const pyModelMatches = content.matchAll(/class\s+([A-Za-z0-9_]+)\s*\([^)]*Model[^)]*\):/g);
          for (const pym of pyModelMatches) {
            const mName = pym[1];
            if (mName && !seenModels.has(mName.toLowerCase())) {
              seenModels.add(mName.toLowerCase());
              databaseModels.push({
                id: `${n.id}:${mName}`,
                name: mName,
                type: "django-model",
                filePath: rawFilePath
              });
            }
          }
        }
      });

      return {
        success: true,
        endpoints,
        databaseModels
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to compile repository endpoints & structures: ${err.message || err}` };
    }
  });

  // 8. Testing Suite & Coverage Intelligence
  server.get<{ Params: ParamsWithId }>("/repositories/:id/testing", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const allNodes = await executeQuery("SELECT id, name, type, filePath, content, startLine, endLine FROM nodes WHERE repoId = ?", [repoId]) as any[];
      const fileNodes = allNodes.filter((n: any) => n.type === "file");
      const testFileNodes = fileNodes.filter((n: any) =>
        n.filePath.includes(".test.") ||
        n.filePath.includes(".spec.") ||
        n.filePath.includes("__tests__") ||
        n.filePath.includes("/tests/") ||
        n.filePath.includes("\\tests\\")
      );

      const sourceFileNodes = fileNodes.filter((n: any) => !testFileNodes.some((t: any) => t.id === n.id));

      // Parse test details (suites, it/test blocks, assertions)
      const testFilesDetails = testFileNodes.map((tf: any) => {
        const content = tf.content || "";
        const suiteMatches = content.match(/\b(describe|suite)\s*\(/g) || [];
        const testCaseMatches = content.match(/\b(it|test)\s*\(/g) || [];
        const expectMatches = content.match(/\b(expect|assert|should)\b/g) || [];

        return {
          id: tf.id,
          name: tf.name,
          filePath: tf.filePath,
          suitesCount: suiteMatches.length,
          testCasesCount: testCaseMatches.length,
          assertionsCount: expectMatches.length,
        };
      });

      const totalTestCases = testFilesDetails.reduce((sum: number, t: any) => sum + t.testCasesCount, 0);
      const totalSuites = testFilesDetails.reduce((sum: number, t: any) => sum + t.suitesCount, 0);
      const totalAssertions = testFilesDetails.reduce((sum: number, t: any) => sum + t.assertionsCount, 0);

      // Identify untested critical modules
      const functionNodes = allNodes.filter((n: any) => n.type === "function" || n.type === "class");
      const metrics = await executeQuery("SELECT node_id, complexity, linesCount FROM node_metrics WHERE repoId = ?", [repoId]) as any[];

      const metricsMap = new Map<string, any>();
      metrics.forEach((m: any) => metricsMap.set(m.node_id, m));

      // Check if function's file or name is mentioned in any test file
      const untestedModules: any[] = [];
      const testedModuleNames = new Set<string>();

      testFileNodes.forEach((tf: any) => {
        const content = tf.content || "";
        functionNodes.forEach((fn: any) => {
          if (fn.name && content.includes(fn.name)) {
            testedModuleNames.add(fn.id);
          }
        });
      });

      functionNodes.forEach((fn: any) => {
        const isTested = testedModuleNames.has(fn.id);
        const metric = metricsMap.get(fn.id);
        const complexity = metric ? metric.complexity : 1;
        const linesCount = metric ? metric.linesCount : (fn.endLine - fn.startLine + 1);

        if (!isTested && complexity >= 3) {
          untestedModules.push({
            id: fn.id,
            name: fn.name,
            type: fn.type,
            filePath: fn.filePath,
            complexity,
            linesCount,
            suggestedTestPrompt: `Write unit test for ${fn.type} "${fn.name}" covering edge cases and error handlers.`
          });
        }
      });

      // Sort untested by complexity descending
      untestedModules.sort((a, b) => b.complexity - a.complexity);

      // Calculate testing ratio & health score
      const testRatio = sourceFileNodes.length > 0 ? (testFileNodes.length / sourceFileNodes.length) : 0;
      const coverageEstimate = Math.min(100, Math.round(testRatio * 150 + (totalTestCases > 0 ? Math.min(40, totalTestCases * 2) : 0)));
      const testHealthScore = testFileNodes.length === 0 ? 15 : Math.min(100, Math.round(20 + coverageEstimate * 0.8));

      return {
        success: true,
        testing: {
          testHealthScore,
          coverageEstimate,
          totalTestFiles: testFileNodes.length,
          totalSourceFiles: sourceFileNodes.length,
          totalSuites,
          totalTestCases,
          totalAssertions,
          testFiles: testFilesDetails,
          untestedCriticalModules: untestedModules.slice(0, 12),
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to compile testing intelligence: ${err.message || err}` };
    }
  });

  // 9. Maintainability Index & Code Quality Intelligence
  server.get<{ Params: ParamsWithId }>("/repositories/:id/maintainability", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    const repoId = request.params.id;
    try {
      const repoRows = await executeQuery("SELECT id FROM repositories WHERE id = ? AND userId = ?", [repoId, request.user.id]);
      if (repoRows.length === 0) {
        reply.status(404);
        return { error: "Repository not found or access denied." };
      }

      const allNodes = await executeQuery("SELECT id, name, type, filePath, startLine, endLine FROM nodes WHERE repoId = ?", [repoId]) as any[];
      const metrics = await executeQuery("SELECT * FROM node_metrics WHERE repoId = ?", [repoId]) as any[];

      const functionMetrics = metrics.filter((m: any) => m.complexity !== undefined);
      const totalLOC = metrics.reduce((sum: number, m: any) => sum + (m.linesCount || 0), 0);
      const totalComments = metrics.reduce((sum: number, m: any) => sum + (m.commentLines || 0), 0);
      const commentDensity = totalLOC > 0 ? Math.round((totalComments / totalLOC) * 100) : 0;

      // Complexity tiers
      let simpleCount = 0;   // 1-5
      let moderateCount = 0; // 6-10
      let highCount = 0;     // 11-20
      let criticalCount = 0; // >20

      functionMetrics.forEach((m: any) => {
        const c = m.complexity;
        if (c <= 5) simpleCount++;
        else if (c <= 10) moderateCount++;
        else if (c <= 20) highCount++;
        else criticalCount++;
      });

      // Top Hotspots with node details
      const nodeMap = new Map<string, any>();
      allNodes.forEach((n: any) => nodeMap.set(n.id, n));

      const complexityHotspots = functionMetrics
        .filter((m: any) => m.complexity > 5)
        .map((m: any) => {
          const n = nodeMap.get(m.node_id);
          const name = n ? n.name : "Anonymous";
          const filePath = n ? n.filePath : "";
          const type = n ? n.type : "function";

          let refactorAdvice = "Consider breaking this method into smaller helper functions.";
          if (m.complexity > 15) {
            refactorAdvice = "High cyclomatic complexity! Extract sub-services or use strategy/handler patterns.";
          } else if (m.linesCount > 100) {
            refactorAdvice = "Function is too long (>100 lines). Decompose into modular single-purpose utilities.";
          }

          return {
            nodeId: m.node_id,
            name,
            type,
            filePath,
            complexity: m.complexity,
            linesCount: m.linesCount,
            commentLines: m.commentLines,
            refactorAdvice,
          };
        })
        .sort((a: any, b: any) => b.complexity - a.complexity)
        .slice(0, 15);

      // Dead code candidates
      const deadNodes = metrics
        .filter((m: any) => m.isUnused === 1)
        .map((m: any) => {
          const n = nodeMap.get(m.node_id);
          return {
            nodeId: m.node_id,
            name: n ? n.name : "Unknown",
            type: n ? n.type : "function",
            filePath: n ? n.filePath : "",
            linesCount: m.linesCount,
          };
        });

      // Duplication clusters
      const dupRows = metrics.filter((m: any) => m.similarityGroup !== null);
      const duplicateClusters: Record<string, any[]> = {};
      dupRows.forEach((d: any) => {
        const n = nodeMap.get(d.node_id);
        if (!duplicateClusters[d.similarityGroup]) {
          duplicateClusters[d.similarityGroup] = [];
        }
        duplicateClusters[d.similarityGroup].push({
          nodeId: d.node_id,
          name: n ? n.name : "Unknown",
          filePath: n ? n.filePath : "",
          linesCount: d.linesCount,
        });
      });

      // Maintainability Index (MI)
      // Standard Formula: 171 - 5.2 * ln(Halstead V) - 0.23 * Cyclomatic - 16.2 * ln(LOC)
      const avgComplexity = functionMetrics.length > 0 ? (functionMetrics.reduce((s: number, m: any) => s + m.complexity, 0) / functionMetrics.length) : 1;
      const avgLOC = functionMetrics.length > 0 ? (totalLOC / functionMetrics.length) : 10;
      const rawMI = 171 - 5.2 * Math.log(Math.max(1, avgLOC * 5)) - 0.23 * avgComplexity - 16.2 * Math.log(Math.max(1, avgLOC));
      const maintainabilityIndex = Math.max(10, Math.min(100, Math.round((rawMI / 171) * 100)));

      return {
        success: true,
        maintainability: {
          maintainabilityIndex,
          totalLOC,
          totalComments,
          commentDensity,
          complexityDistribution: {
            simple: simpleCount,
            moderate: moderateCount,
            high: highCount,
            critical: criticalCount,
          },
          complexityHotspots,
          deadCodeCandidates: deadNodes,
          duplicateClustersCount: Object.keys(duplicateClusters).length,
          duplicateClusters,
        }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to compile maintainability metrics: ${err.message || err}` };
    }
  });
}
