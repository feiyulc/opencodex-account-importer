import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const runner = join(repositoryRoot, "bin", "ocx-import-macos.mjs");

test("macOS runner forwards resolved Codex and OpenCodex executables", () => {
  const work = mkdtempSync(join(tmpdir(), "ocx-macos-runner-"));
  try {
    const input = join(work, "input.json");
    const fakeCli = join(work, "fake-cli.mjs");
    writeFileSync(input, "{}\n");
    writeFileSync(fakeCli, `
if (process.env.OCX_IMPORT_CODEX_EXECUTABLE !== process.execPath) process.exit(11);
if (process.env.OCX_IMPORT_OPENCODEX_EXECUTABLE !== process.execPath) process.exit(12);
const args = process.argv.slice(2);
if (args.includes("--dry-run")) {
  console.log(JSON.stringify({ imported: [{ sourceFormat: "test-placeholder" }] }));
} else if (args.includes("--verify")) {
  console.log(JSON.stringify({ ok: true }));
} else {
  console.log(JSON.stringify({ imported: [{ sourceFormat: "test-placeholder" }], backupPath: null }));
}
`);

    const result = spawnSync(process.execPath, [
      runner,
      "--input", input,
      "--cli", fakeCli,
      "--opencodex", process.execPath,
      "--codex", process.execPath,
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /导入账号: 1/);
    assert.doesNotMatch(result.stdout, /OCX_IMPORT_|process\.execPath/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("macOS runner makes env-node OpenCodex executable under Finder PATH", {
  skip: process.platform === "win32",
}, () => {
  const work = mkdtempSync(join(tmpdir(), "ocx-macos-finder-path-"));
  try {
    const input = join(work, "input.json");
    const fakeCli = join(work, "fake-cli.mjs");
    const fakeBin = join(work, "bin");
    const fakeOpenCodex = join(fakeBin, "opencodex");
    const statePath = join(fakeBin, "state.json");
    const liveAccountId = "runner-live-account";
    const targetAccountFingerprint = createHash("sha256")
      .update(`opencodex-live-account:openai\0${liveAccountId}`)
      .digest("hex");
    mkdirSync(fakeBin);
    symlinkSync(process.execPath, join(fakeBin, "node"));
    writeFileSync(statePath, JSON.stringify({ running: true, pid: 100 }));
    writeFileSync(input, "{}\n");
    writeFileSync(fakeCli, `
const args = process.argv.slice(2);
if (args.includes("--dry-run")) {
  console.log(JSON.stringify({ imported: [{ sourceFormat: "test-placeholder" }] }));
} else if (args.includes("--verify")) {
  console.log(JSON.stringify({ ok: true }));
} else {
  console.log(JSON.stringify({ imported: [{ provider: "openai", sourceFormat: "test-placeholder", targetAccountFingerprint: "${targetAccountFingerprint}" }], backupPath: null }));
}
`);
    writeFileSync(fakeOpenCodex, `#!/usr/bin/env node
const fs = require("node:fs");
const statePath = ${JSON.stringify(statePath)};
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const command = process.argv[2];
if (command === "health") {
  console.log(JSON.stringify({ ok: state.running, pid: state.running ? state.pid : null }));
  process.exit(state.running ? 0 : 1);
}
if (command === "service" && process.argv[3] === "stop") {
  fs.writeFileSync(statePath, JSON.stringify({ running: false, pid: null }));
  process.exit(0);
}
if (command === "service" && process.argv[3] === "start") {
  fs.writeFileSync(statePath, JSON.stringify({ running: true, pid: 101 }));
  const child = require("node:child_process").spawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 2000)"],
    { detached: true, stdio: "inherit" },
  );
  child.unref();
  process.exit(0);
}
if (command === "account") {
  console.log(JSON.stringify({ accounts: [{ provider: "openai", id: "${liveAccountId}" }] }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(fakeOpenCodex, 0o755);

    const result = spawnSync(process.execPath, [
      runner,
      "--input", input,
      "--cli", fakeCli,
      "--opencodex", fakeOpenCodex,
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      timeout: 1_000,
    });

    assert.notEqual(result.error?.code, "ETIMEDOUT", "service children must not keep the Finder workflow pipe open");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /代理服务: 已重载/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("macOS runner exits instead of hanging after import when verification never returns", () => {
  const work = mkdtempSync(join(tmpdir(), "ocx-macos-runner-timeout-"));
  try {
    const input = join(work, "input.json");
    const fakeCli = join(work, "fake-cli.mjs");
    const importedMarker = join(work, "import-completed");
    writeFileSync(input, "{}\n");
    writeFileSync(fakeCli, `
import fs from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--dry-run")) {
  console.log(JSON.stringify({ imported: [{ sourceFormat: "test-placeholder" }] }));
} else if (args.includes("--verify")) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
} else {
  fs.writeFileSync(${JSON.stringify(importedMarker)}, "yes");
  console.log(JSON.stringify({ imported: [{ sourceFormat: "test-placeholder" }], backupPath: null }));
}
`);

    const result = spawnSync(process.execPath, [
      runner,
      "--input", input,
      "--cli", fakeCli,
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      timeout: 2_000,
      env: { ...process.env, OCX_IMPORT_COMMAND_TIMEOUT_MS: "250" },
    });

    assert.equal(existsSync(importedMarker), true, "fixture must prove the import phase completed");
    assert.notEqual(result.error?.code, "ETIMEDOUT", "runner must not leave the macOS app waiting indefinitely");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /验证.*超时|超时/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("macOS runner includes a safe workflow error code", () => {
  const work = mkdtempSync(join(tmpdir(), "ocx-macos-runner-error-code-"));
  try {
    const input = join(work, "input.json");
    const fakeCli = join(work, "fake-cli.mjs");
    writeFileSync(input, "{}\n");
    writeFileSync(fakeCli, "process.exit(1);\n");

    const result = spawnSync(process.execPath, [
      runner,
      "--input", input,
      "--cli", fakeCli,
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[DRY_RUN_FAILED\]/);
    assert.doesNotMatch(result.stderr, /input\.json|fake-cli/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
