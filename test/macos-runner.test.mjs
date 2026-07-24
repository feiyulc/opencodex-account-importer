import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
