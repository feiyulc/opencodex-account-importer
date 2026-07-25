import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  buildPortableMacosRelease,
  scanReleaseTree,
} from "../src/macos-release-builder.mjs";

if (process.platform !== "darwin") {
  console.log("Portable macOS release smoke test skipped outside macOS.");
  process.exit(0);
}

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(join(tmpdir(), "ocx-macos-release-smoke-"));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    ...options,
  });
  assert.equal(
    result.status,
    0,
    result.stderr || result.stdout || `Command failed: ${command}`,
  );
  return result.stdout || "";
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

try {
  const outputRoot = join(work, "build output");
  const release = buildPortableMacosRelease({
    sourceRoot: repositoryRoot,
    outputRoot,
  });
  const checksum = readFileSync(release.checksumPath, "utf8").trim().split(/\s+/)[0];
  assert.equal(checksum, sha256(release.zipPath));
  const repeated = buildPortableMacosRelease({
    sourceRoot: repositoryRoot,
    outputRoot: join(work, "second build output"),
  });
  assert.equal(sha256(repeated.zipPath), checksum);

  const archiveEntries = run("/usr/bin/unzip", ["-Z1", release.zipPath]);
  assert.match(archiveEntries, /^OpenCodex Account Importer\.app\//m);
  assert.doesNotMatch(
    archiveEntries,
    /(?:^|\/)(?:auth|config|codex-accounts|ocx-import-identities)\.json$/m,
  );

  const extractRoot = join(work, "移动 后");
  run("/usr/bin/unzip", ["-q", release.zipPath, "-d", extractRoot]);
  const appPath = join(extractRoot, "OpenCodex Account Importer.app");
  const runtime = join(appPath, "Contents", "Resources", "runtime");
  const infoPlist = join(appPath, "Contents", "Info.plist");
  assert.equal(
    run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", infoPlist]).trim(),
    "com.feiyulc.opencodex-account-importer",
  );
  assert.equal(existsSync(join(appPath, "Contents", "MacOS", "droplet")), true);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import.mjs")), true);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import-macos.mjs")), true);
  const bundledNode = join(runtime, "node", "bin", "node");
  assert.equal(existsSync(bundledNode), true);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import-install-macos.mjs")), false);
  assert.equal(existsSync(join(runtime, "src", "macos-installer.mjs")), false);

  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
  const decompiled = run("/usr/bin/osadecompile", [appPath]);
  assert.match(decompiled, /path to me/);
  assert.match(decompiled, /path to home folder/);
  assert.match(decompiled, /Contents\/Resources\//);
  assert.doesNotMatch(decompiled, new RegExp(escapeRegex(homedir())));
  assert.doesNotMatch(decompiled, /__[A-Z][A-Z0-9_]+__/);
  scanReleaseTree(appPath, { forbiddenPaths: [homedir(), repositoryRoot] });

  const inputPath = join(work, "account.json");
  const targetRoot = join(work, "isolated opencodex");
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const accessToken = `${encode({ alg: "none" })}.${encode({ exp: 2000000000 })}.signature`;
  const placeholderEmail = "release-smoke@example.invalid";
  const placeholderRefresh = "refresh-release-smoke-placeholder";
  writeFileSync(inputPath, JSON.stringify({
    type: "codex",
    account_id: "workspace-release-smoke",
    email: placeholderEmail,
    access_token: accessToken,
    refresh_token: placeholderRefresh,
  }));

  run(bundledNode, ["--version"], {
    env: { ...process.env, PATH: "/usr/bin:/bin", OCX_NODE_PATH: "/nonexistent/node" },
  });
  const result = spawnSync(bundledNode, [
    join(runtime, "bin", "ocx-import-macos.mjs"),
    "--input", inputPath,
    "--cli", join(runtime, "bin", "ocx-import.mjs"),
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: "/usr/bin:/bin",
      OCX_NODE_PATH: "/nonexistent/node",
      OPENCODEX_HOME: targetRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /导入账号: 1/);
  assert.match(result.stdout, /OpenCodex 验证: 通过/);
  assert.equal(result.stdout.includes(placeholderEmail), false);
  assert.equal(result.stdout.includes(placeholderRefresh), false);
  assert.equal(result.stderr.includes(placeholderEmail), false);
  assert.equal(result.stderr.includes(placeholderRefresh), false);
  run(bundledNode, [join(runtime, "bin", "ocx-import.mjs"), "--verify"], {
    env: { ...process.env, PATH: "/usr/bin:/bin", OPENCODEX_HOME: targetRoot },
  });

  console.log("Portable macOS release smoke test passed.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
