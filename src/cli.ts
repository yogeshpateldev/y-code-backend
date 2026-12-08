import { Command } from "commander";
import { parseFile } from "./parser/tree-sitter.js";
import { getSourceFiles } from "./ingestion/git.js";
import { indexRepository } from "./indexer/index.js";
import { initDb } from "./db/postgres.js";
import { hybridSearch, formatSearchResults } from "./retriever/search.js";
import { askQuestion } from "./qa/reasoner.js";
import * as fs from "fs";
import * as path from "path";

const program = new Command();

program
  .name("cip")
  .description("Codebase Intelligence Platform CLI")
  .version("1.0.0");

program
  .command("parse")
  .description("Parse a JavaScript or TypeScript file/directory and print AST nodes")
  .argument("<path>", "Path to a file or directory")
  .action(async (targetPath) => {
    try {
      const resolvedPath = path.resolve(targetPath);
      if (!fs.existsSync(resolvedPath)) {
        console.error(`Error: Path does not exist: ${resolvedPath}`);
        process.exit(1);
      }

      const stats = fs.statSync(resolvedPath);
      if (stats.isDirectory()) {
        console.log("Scanning directory:", resolvedPath);
        const files = await getSourceFiles(resolvedPath);
        console.log(`Found ${files.length} matching JS/TS files.\n`);
        
        for (const file of files) {
          console.log(`=========================================`);
          console.log(`Parsing File: ${path.relative(resolvedPath, file)}`);
          console.log(`=========================================`);
          const nodes = parseFile(file);
          console.log(`Extracted ${nodes.length} nodes:`);
          for (const node of nodes) {
            console.log(`  - [${node.type.toUpperCase()}] "${node.name}" (Lines ${node.startLine}-${node.endLine})`);
          }
          console.log("");
        }
      } else {
        console.log(`Parsing File: ${resolvedPath}`);
        const nodes = parseFile(resolvedPath);
        console.log(`Extracted ${nodes.length} nodes:`);
        for (const node of nodes) {
          console.log(`  - [${node.type.toUpperCase()}] "${node.name}" (Lines ${node.startLine}-${node.endLine})`);
        }
      }
    } catch (err: any) {
      console.error("Error parsing:", err);
      process.exit(1);
    }
  });

program
  .command("index")
  .description("Index a JavaScript or TypeScript directory (Git or local)")
  .argument("<path>", "Path to a directory")
  .action(async (targetPath) => {
    try {
      const resolvedPath = path.resolve(targetPath);
      if (!fs.existsSync(resolvedPath)) {
        console.error(`Error: Path does not exist: ${resolvedPath}`);
        process.exit(1);
      }
      await initDb();
      await indexRepository(resolvedPath);
    } catch (err: any) {
      console.error("Error indexing repository:", err);
      process.exit(1);
    }
  });

program
  .command("search")
  .description("Search the indexed codebase using hybrid vector + graph retrieval")
  .argument("<query>", "Search query string")
  .action(async (query) => {
    try {
      await initDb();
      const results = await hybridSearch(query, 3);
      console.log(`\nFound ${results.length} relevant code blocks:\n`);
      console.log(formatSearchResults(results, process.cwd()));
      process.exit(0);
    } catch (err: any) {
      console.error("Error performing search:", err);
      process.exit(1);
    }
  });

program
  .command("ask")
  .description("Ask a natural language question about the codebase")
  .argument("<query>", "Question about the codebase")
  .action(async (query) => {
    try {
      await initDb();
      const answer = await askQuestion(query);
      console.log(`\n=========================================\nAnswer:\n=========================================\n`);
      console.log(answer);
      process.exit(0);
    } catch (err: any) {
      console.error("Error asking question:", err.message || err);
      process.exit(1);
    }
  });

program.parse(process.argv);
