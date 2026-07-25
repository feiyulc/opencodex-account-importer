import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const ignoredDirectories = new Set([".git", "dist", "node_modules"]);
const textExtensions = new Set(["", ".bat", ".cmd", ".js", ".json", ".md", ".mjs", ".ps1", ".sh", ".yaml", ".yml"]);
const patterns = [
  { name: "OpenAI-style refresh token", regex: /rt\.[A-Za-z0-9_-]{20,}/g },
  { name: "OpenAI API key", regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "JWT-like credential", regex: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g },
  { name: "Private key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "GitHub token", regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g },
  { name: "npm token", regex: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  { name: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
];

function filesUnder(directory) {
  const files = [];
  for (const name of readdirSync(directory)) {
    if (ignoredDirectories.has(name)) continue;
    const path = join(directory, name);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) files.push(...filesUnder(path));
    else if (textExtensions.has(extname(name).toLowerCase())) files.push(path);
  }
  return files;
}

const findings = [];
for (const path of filesUnder(root)) {
  const contents = readFileSync(path, "utf8");
  for (const pattern of patterns) {
    pattern.regex.lastIndex = 0;
    if (pattern.regex.test(contents)) findings.push(`${relative(root, path)}: ${pattern.name}`);
  }
}

if (findings.length > 0) {
  console.error(["Potential credentials found:", ...findings].join("\n"));
  process.exit(1);
}

console.log("Secret pattern scan passed.");
