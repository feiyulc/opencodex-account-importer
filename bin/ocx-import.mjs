#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { detectAndParse, redactAccount } from "../src/parsers.mjs";
import { applyAccountsToOpenCodex, verifyOpenCodex } from "../src/opencodex-target.mjs";

const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function usage() {
  console.log(`用法:\n  ocx-import --file <export.json> [--dry-run] [--no-activate]\n  ocx-import --dir <directory> [--dry-run] [--no-activate] [--allow-partial]\n  ocx-import --verify\n  ocx-import --version\n\n环境变量:\n  OPENCODEX_HOME  OpenCodex 配置目录，默认 ~/.opencodex`);
}

function parseArgs(argv) {
  const args = { activate: true, dryRun: false };
  const valueFor = (flag, index) => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 后必须提供路径`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === "--file") args.file = valueFor(value, i++);
    else if (value === "--dir") args.dir = valueFor(value, i++);
    else if (value === "--dry-run") args.dryRun = true;
    else if (value === "--no-activate") args.activate = false;
    else if (value === "--allow-partial") args.allowPartial = true;
    else if (value === "--verify") args.verify = true;
    else if (value === "--version" || value === "-v") args.version = true;
    else if (value === "--help" || value === "-h") args.help = true;
    else throw new Error(`未知参数: ${value}`);
  }
  if (args.file && args.dir) throw new Error("--file 与 --dir 不能同时使用");
  if (args.verify && (args.file || args.dir)) throw new Error("--verify 不能与 --file/--dir 同时使用");
  if (args.version && (args.verify || args.file || args.dir)) throw new Error("--version 不能与导入或验证参数同时使用");
  if (args.allowPartial && !args.dir) throw new Error("--allow-partial 只适用于 --dir 批量导入");
  return args;
}

function inputFiles(args) {
  if (args.file) return [resolve(args.file)];
  if (args.dir) {
    const dir = resolve(args.dir);
    return readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".json")).map((name) => join(dir, name));
  }
  return [];
}

function safeErrorMessage(error) {
  return String(error?.message || error || "未知错误")
    .replace(/rt\.[^\s"'`]+/g, "<redacted-refresh-token>")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<redacted-jwt>");
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(JSON.stringify({ imported: 0, errors: [{ error: safeErrorMessage(error) }] }, null, 2));
  process.exit(2);
}
const root = process.env.OPENCODEX_HOME || join(process.env.HOME || process.env.USERPROFILE || ".", ".opencodex");
if (args.version) { console.log(packageVersion); process.exit(0); }
if (args.help || (!args.verify && !args.file && !args.dir)) { usage(); process.exit(args.help ? 0 : 2); }
if (args.verify) {
  try {
    const report = verifyOpenCodex(root);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    console.error(JSON.stringify({ ok: false, issues: [safeErrorMessage(error)] }, null, 2));
    process.exit(1);
  }
}

const accounts = [];
const errors = [];
let files;
try {
  files = inputFiles(args);
  for (const file of files) {
    if (!existsSync(file)) { errors.push({ file, error: "文件不存在" }); continue; }
    try {
      const value = JSON.parse(readFileSync(file, "utf8"));
      accounts.push(...detectAndParse(value, file));
    } catch (error) {
      errors.push({ file, code: error.code, error: safeErrorMessage(error) });
    }
  }
} catch (error) {
  console.error(JSON.stringify({ imported: 0, errors: [{ error: safeErrorMessage(error) }] }, null, 2));
  process.exit(1);
}
if (accounts.length === 0) {
  console.error(JSON.stringify({ imported: 0, errors }, null, 2));
  process.exit(1);
}
if (errors.length > 0 && !args.allowPartial) {
  console.error(JSON.stringify({ imported: 0, errors, message: "存在解析错误，默认不执行部分导入；如确认需要部分导入，请加 --allow-partial" }, null, 2));
  process.exit(1);
}
const deduped = [...new Map(accounts.map((account) => [`${account.provider}:${account.accountId || account.email || account.source}`, account])).values()];
let result;
try {
  result = applyAccountsToOpenCodex(root, deduped, args);
} catch (error) {
  console.error(JSON.stringify({ imported: 0, errors: [{ error: safeErrorMessage(error) }] }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ ...result, preview: deduped.map(redactAccount), errors }, null, 2));
if (errors.length > 0) process.exitCode = 1;
