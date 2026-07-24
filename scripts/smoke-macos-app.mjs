import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const runtimeRoot = process.env.OCX_IMPORT_RUNTIME_ROOT || repositoryRoot;
const work = await mkdtemp(join(tmpdir(), "ocx-import-macos-smoke-"));

try {
  const inputPath = join(work, "account.json");
  const targetRoot = join(work, "opencodex");
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const accessToken = `${encode({ alg: "none" })}.${encode({ exp: 2000000000 })}.signature`;
  await writeFile(inputPath, JSON.stringify({
    type: "codex",
    account_id: "workspace-smoke",
    email: "smoke@example.invalid",
    access_token: accessToken,
    refresh_token: "refresh-placeholder",
  }));
  const result = spawnSync(process.execPath, [
    join(runtimeRoot, "bin", "ocx-import-macos.mjs"),
    "--input", inputPath,
    "--cli", join(runtimeRoot, "bin", "ocx-import.mjs"),
  ], {
    encoding: "utf8",
    env: { ...process.env, OPENCODEX_HOME: targetRoot },
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /导入账号: 1/);
  assert.match(result.stdout, /OpenCodex 验证: 通过/);
  assert.equal(result.stdout.includes("smoke@example.invalid"), false);
  assert.equal(result.stdout.includes("refresh-placeholder"), false);
  console.log("macOS workflow smoke test passed.");
} finally {
  await rm(work, { recursive: true, force: true });
}
