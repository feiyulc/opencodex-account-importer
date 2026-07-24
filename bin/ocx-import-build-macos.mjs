#!/usr/bin/env node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPortableMacosRelease } from "../src/macos-release-builder.mjs";

const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)));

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
