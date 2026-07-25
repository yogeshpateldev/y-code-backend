import Parser from "tree-sitter";
import JavaScript from "tree-sitter-javascript";
import TypeScript from "tree-sitter-typescript";
import * as fs from "fs";
import * as path from "path";

// Initialize parser instance
const parser = new Parser();

export interface ExtractedNode {
  id: string; // Unique identifier: type:filePath:startLine:name
  type: "file" | "function" | "class" | "interface" | "import" | "export";
  name: string;
  filePath: string;
  startLine: number; // 1-indexed
  endLine: number; // 1-indexed
  content: string;
}

/**
 * Parses a JavaScript/TypeScript file and extracts code entities (functions, classes, imports, etc.).
 */
export function parseFile(filePath: string): ExtractedNode[] {
  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`File does not exist: ${absolutePath}`);
  }

  const sourceCode = fs.readFileSync(absolutePath, "utf-8");
  const ext = path.extname(absolutePath).toLowerCase();

  // Set appropriate tree-sitter language bindings
  if (ext === ".ts") {
    parser.setLanguage(TypeScript.typescript);
  } else if (ext === ".tsx") {
    parser.setLanguage(TypeScript.tsx);
  } else if (ext === ".js" || ext === ".jsx") {
    parser.setLanguage(JavaScript);
  } else {
    // Unsupported file extension
    return [];
  }

  const tree = parser.parse(sourceCode);
  const nodes: ExtractedNode[] = [];

  // 1. Add the entire file as a root node
  const lines = sourceCode.split("\n");
  nodes.push({
    id: `file:${absolutePath}`,
    type: "file",
    name: path.basename(absolutePath),
    filePath: absolutePath,
    startLine: 1,
    endLine: lines.length || 1,
    content: sourceCode,
  });

  function getCleanText(node: Parser.SyntaxNode): string {
    return sourceCode.substring(node.startIndex, node.endIndex);
  }

  function getIdentifierName(node: Parser.SyntaxNode): string {
    // Standard fields for name
    const nameNode = node.childForFieldName("name") || node.childForFieldName("key");
    if (nameNode) return nameNode.text;

    // Scan for identifier or property_identifier children as fallbacks
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i)!;
      if (child.type === "identifier" || child.type === "property_identifier") {
        return child.text;
      }
    }
    return "anonymous";
  }

  function traverse(node: Parser.SyntaxNode) {
    const startLine = node.startPosition.row + 1;
    const endLine = node.endPosition.row + 1;

    switch (node.type) {
      case "function_declaration":
      case "generator_function_declaration": {
        const name = getIdentifierName(node);
        nodes.push({
          id: `func:${absolutePath}:${startLine}:${name}`,
          type: "function",
          name,
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
      case "class_declaration": {
        const name = getIdentifierName(node);
        nodes.push({
          id: `class:${absolutePath}:${startLine}:${name}`,
          type: "class",
          name,
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
      case "interface_declaration": {
        const name = getIdentifierName(node);
        nodes.push({
          id: `interface:${absolutePath}:${startLine}:${name}`,
          type: "interface",
          name,
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
      case "method_definition": {
        const name = getIdentifierName(node);
        nodes.push({
          id: `method:${absolutePath}:${startLine}:${name}`,
          type: "function",
          name,
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
      case "lexical_declaration": {
        // Detect arrow function variables, e.g. const myFunc = () => {}
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i)!;
          if (child.type === "variable_declarator") {
            const val = child.childForFieldName("value");
            if (val && val.type === "arrow_function") {
              const name = getIdentifierName(child);
              nodes.push({
                id: `func:${absolutePath}:${startLine}:${name}`,
                type: "function",
                name,
                filePath: absolutePath,
                startLine,
                endLine,
                content: getCleanText(node),
              });
            }
          }
        }
        break;
      }
      case "call_expression": {
        const callee = node.child(0);
        if (callee) {
          // 1. CommonJS require() detection
          if (callee.text === "require") {
            nodes.push({
              id: `import:${absolutePath}:${startLine}`,
              type: "import",
              name: "require",
              filePath: absolutePath,
              startLine,
              endLine,
              content: getCleanText(node),
            });
          }
          // 2. Express/Fastify route handler detection (e.g. router.get('/path'), app.post('/path'))
          else if (callee.type === "member_expression") {
            const obj = callee.child(0);
            const prop = callee.child(callee.childCount - 1);
            if (obj && prop && (obj.text === "router" || obj.text === "app")) {
              const methods = ["get", "post", "put", "delete", "patch", "use"];
              if (methods.includes(prop.text)) {
                // Find path parameter
                let routePath = "";
                const argumentsList = node.child(node.childCount - 1);
                
                if (argumentsList && argumentsList.childCount > 1) {
                  for (let i = 0; i < argumentsList.childCount; i++) {
                    const arg = argumentsList.child(i);
                    if (arg && (arg.type === "string" || arg.type === "string_literal" || arg.type === "string_fragment")) {
                      routePath = arg.text.replace(/['"]/g, "");
                      break;
                    }
                  }
                }
                
                const name = `${obj.text}.${prop.text}(${routePath ? `'${routePath}'` : ''})`;
                nodes.push({
                  id: `func:${absolutePath}:${startLine}:${obj.text}_${prop.text}_${routePath || 'middleware'}`,
                  type: "function",
                  name,
                  filePath: absolutePath,
                  startLine,
                  endLine,
                  content: getCleanText(node),
                });
              }
            }
          }
        }
        break;
      }
      case "import_statement": {
        nodes.push({
          id: `import:${absolutePath}:${startLine}`,
          type: "import",
          name: "import",
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
      case "export_statement": {
        nodes.push({
          id: `export:${absolutePath}:${startLine}`,
          type: "export",
          name: "export",
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
        break;
      }
    }

    // Fallback detection of imports/exports since grammar varies
    if (nodes.length > 0 && nodes[nodes.length - 1].startLine === startLine) {
      // Avoid duplicates if already matched in switch
    } else {
      if (node.type === "import_statement" || node.type.startsWith("import_")) {
        nodes.push({
          id: `import:${absolutePath}:${startLine}`,
          type: "import",
          name: "import",
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
      } else if (node.type === "export_statement" || node.type.startsWith("export_")) {
        nodes.push({
          id: `export:${absolutePath}:${startLine}`,
          type: "export",
          name: "export",
          filePath: absolutePath,
          startLine,
          endLine,
          content: getCleanText(node),
        });
      }
    }

    // Traverse children recursively
    for (let i = 0; i < node.childCount; i++) {
      traverse(node.child(i)!);
    }
  }

  traverse(tree.rootNode);

  // Deduplicate nodes that have exact same ID
  const seenIds = new Set<string>();
  return nodes.filter(n => {
    if (seenIds.has(n.id)) return false;
    seenIds.add(n.id);
    return true;
  });
}
