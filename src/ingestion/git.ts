import { simpleGit } from "simple-git";
import * as fs from "fs";
import * as path from "path";

/**
 * Clones a git repository to a local path if it does not already exist.
 */
export async function cloneRepository(repoUrl: string, localPath: string): Promise<void> {
  if (fs.existsSync(localPath)) {
    const files = fs.readdirSync(localPath);
    if (files.length > 0) {
      console.log(`Path ${localPath} already exists and is not empty. Skipping clone.`);
      return;
    }
  } else {
    fs.mkdirSync(localPath, { recursive: true });
  }

  console.log(`Cloning repository ${repoUrl} to ${localPath}...`);
  const git = simpleGit();
  await git.clone(repoUrl, localPath);
}

/**
 * Lists all JavaScript/TypeScript files in a repository directory, using git ls-files if available.
 */
export async function getSourceFiles(dirPath: string): Promise<string[]> {
  const absoluteDir = path.resolve(dirPath);
  const git = simpleGit(absoluteDir);
  let files: string[] = [];
  const isGit = fs.existsSync(path.join(absoluteDir, ".git"));

  if (isGit) {
    try {
      const output = await git.raw(["ls-files"]);
      files = output
        .split("\n")
        .map((f: string) => f.trim())
        .filter((f: string) => f.length > 0)
        .map((f: string) => path.join(absoluteDir, f));
    } catch (err) {
      console.warn("Git ls-files failed, falling back to manual file system scan:", err);
      files = manualScan(absoluteDir);
    }
  } else {
    files = manualScan(absoluteDir);
  }

  const allowedExtensions = [".js", ".jsx", ".ts", ".tsx"];
  return files.filter(file => {
    const ext = path.extname(file).toLowerCase();
    // Exclude node_modules, build/dist, and git files manually in case they bypassed previous filters
    const isExcluded = 
      file.includes("node_modules") || 
      file.includes(path.sep + ".git" + path.sep) ||
      file.includes("dist") ||
      file.includes("build");
    return allowedExtensions.includes(ext) && !isExcluded;
  });
}

function manualScan(dirPath: string): string[] {
  const results: string[] = [];

  function walk(currentDir: string) {
    if (!fs.existsSync(currentDir)) return;
    const list = fs.readdirSync(currentDir);
    for (const file of list) {
      const fullPath = path.join(currentDir, file);
      const stat = fs.statSync(fullPath);

      if (stat.isDirectory()) {
        const base = path.basename(fullPath);
        if (base !== "node_modules" && base !== ".git" && base !== "dist" && base !== "build" && base !== "out") {
          walk(fullPath);
        }
      } else {
        results.push(fullPath);
      }
    }
  }

  walk(dirPath);
  return results;
}
