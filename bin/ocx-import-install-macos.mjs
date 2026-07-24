#!/usr/bin/env node
import { accessSync, constants as fsConstants } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installMacosApp } from "../src/macos-installer.mjs";

function usage() {
  console.log("用法: ocx-import-install-macos [--no-enable-route] [--opencodex <路径>]");
}

function findExecutable(name) {
  for (const directory of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {}
  }
  return "";
}

function parseArgs(argv) {
  const options = { enableRoute: true };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") return { help: true };
    if (flag === "--no-enable-route") {
      options.enableRoute = false;
      continue;
    }
    if (flag !== "--opencodex") throw new Error(`未知参数: ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error("--opencodex 后必须提供路径");
    options.opencodexPath = value;
    index += 1;
  }
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(String(error.message || "参数错误"));
  process.exit(2);
}
if (options.help) {
  usage();
  process.exit(0);
}

try {
  const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const result = installMacosApp({
    ...options,
    sourceRoot,
    opencodexPath: options.opencodexPath ?? findExecutable("opencodex"),
  });
  console.log(`已安装: ${result.appPath}`);
  console.log(`OpenCodex 本地路由: ${result.route === "enabled" ? "已启用" : "未启用"}`);
  console.log("现在可在 Finder 中双击应用，或把 JSON 文件拖到应用图标上。");
} catch (error) {
  console.error(String(error.message || "安装失败").slice(0, 500));
  process.exit(1);
}
