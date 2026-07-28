#!/usr/bin/env node
import { delimiter, dirname } from "node:path";
import { formatMacResult, runMacImportWorkflow } from "../src/macos-workflow.mjs";

function usage() {
  console.log("用法: ocx-import-macos --input <JSON或文件夹> --cli <ocx-import.mjs> [--opencodex <路径>] [--codex <路径>] [--route]");
}

function parseArgs(argv) {
  const options = { routeEnabled: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") return { help: true };
    if (flag === "--route") {
      options.routeEnabled = true;
      continue;
    }
    if (!["--input", "--cli", "--opencodex", "--codex"].includes(flag)) {
      throw new Error(`未知参数: ${flag}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 后必须提供路径`);
    index += 1;
    if (flag === "--input") options.inputPath = value;
    if (flag === "--cli") options.cliPath = value;
    if (flag === "--opencodex") options.opencodexPath = value;
    if (flag === "--codex") options.codexPath = value;
  }
  if (!options.inputPath || !options.cliPath) throw new Error("必须提供 --input 和 --cli");
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(String(error.message || "参数错误").slice(0, 500));
  process.exit(2);
}

if (options.help) {
  usage();
  process.exit(0);
}

function prependExecutableDirectories(paths) {
  const existing = (process.env.PATH || "").split(delimiter).filter(Boolean);
  const required = paths
    .filter((value) => typeof value === "string" && value.length > 0)
    .map((value) => dirname(value));
  process.env.PATH = [...new Set([...required, ...existing])].join(delimiter);
}

// Finder launches applets with a minimal PATH. OpenCodex installed by npm uses
// `#!/usr/bin/env node`, so its own bin directory must be available when the
// resolved absolute executable is launched by the workflow.
prependExecutableDirectories([process.execPath, options.opencodexPath, options.codexPath]);

if (options.opencodexPath) {
  process.env.OCX_IMPORT_OPENCODEX_EXECUTABLE = options.opencodexPath;
}
if (options.codexPath) {
  process.env.OCX_IMPORT_CODEX_EXECUTABLE = options.codexPath;
}

try {
  const result = runMacImportWorkflow({ ...options, nodePath: process.execPath });
  console.log(formatMacResult(result));
} catch (error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code)
    ? `[${error.code}] `
    : "";
  console.error(`${code}${String(error.message || "导入未完成")}`.slice(0, 500));
  process.exit(1);
}
