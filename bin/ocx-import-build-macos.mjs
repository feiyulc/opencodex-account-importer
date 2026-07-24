#!/usr/bin/env node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPortableMacosRelease } from "../src/macos-release-builder.mjs";

const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)));

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("用法: ocx-import-build-macos");
  process.exit(0);
}
if (process.argv.length > 2) {
  console.error(`未知参数: ${process.argv[2]}`);
  process.exit(2);
}

try {
  const result = buildPortableMacosRelease({
    sourceRoot,
    outputRoot: join(sourceRoot, "dist"),
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(String(error.message || "macOS release 构建失败").slice(0, 500));
  process.exit(1);
}
