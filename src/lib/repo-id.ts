import crypto from "crypto";

function normalizeSource(pathOrUrl: string): string {
  return pathOrUrl.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

/**
 * Human-readable repository name derived from a local path or git URL.
 */
export function extractRepoName(pathOrUrl: string): string {
  const normalized = pathOrUrl.trim().replace(/\\/g, "/").replace(/\/$/, "");
  const isGitUrl =
    normalized.startsWith("http://") ||
    normalized.startsWith("https://") ||
    normalized.startsWith("git@") ||
    normalized.includes("github.com");

  if (isGitUrl) {
    let name = normalized.replace(/\.git$/, "").split("/").pop() || "cloned-repo";
    if (name.includes(":")) {
      name = name.split(":").pop() || "cloned-repo";
    }
    return name;
  }

  return normalized.split("/").pop() || "local-repo";
}

/**
 * Generates a stable, user-scoped repository ID to prevent cross-tenant collisions.
 */
export function generateRepoId(userId: string, pathOrUrl: string): string {
  const slug = extractRepoName(pathOrUrl)
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 48);
  const hash = crypto
    .createHash("sha256")
    .update(`${userId}:${normalizeSource(pathOrUrl)}`)
    .digest("hex")
    .slice(0, 12);
  return `${slug}-${hash}`;
}
