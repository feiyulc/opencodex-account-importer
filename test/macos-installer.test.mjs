import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  installMacosApp,
  renderAppleScript,
} from "../src/macos-installer.mjs";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const roots = [];
test.afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("installer rejects non-macOS platforms", () => {
  assert.throws(
    () => installMacosApp({ platform: "win32", home: "/tmp/example", sourceRoot: repositoryRoot }),
    { code: "MACOS_REQUIRED" },
  );
});

test("rendered AppleScript embeds escaped absolute paths and both handlers", () => {
  const template = readFileSync(join(repositoryRoot, "assets", "OpenCodex Account Importer.applescript"), "utf8");
  const script = renderAppleScript(template, {
    nodePath: '/Applications/Node "Stable"/node',
    runnerPath: "/Users/example/Library/Application Support/Importer/bin/runner.mjs",
    cliPath: "/Users/example/Library/Application Support/Importer/bin/cli.mjs",
    opencodexPath: "/opt/local/bin/opencodex",
    routeEnabled: true,
  });

  assert.match(script, /on run/);
  assert.match(script, /choose file/);
  assert.match(script, /choose folder/);
  assert.match(script, /on open droppedItems/);
  assert.match(script, /quoted form of inputPath/);
  assert.match(script, /Node \\"Stable\\"/);
  assert.match(script, /--route/);
  assert.doesNotMatch(script, /__NODE_PATH__|__RUNNER_PATH__|__CLI_PATH__|__OPENCODEX_PATH__/);
});

test("installer compiles a user-local application without administrator access", {
  skip: process.platform !== "darwin",
}, () => {
  const home = mkdtempSync(join(tmpdir(), "ocx-macos-installer-"));
  roots.push(home);

  const result = installMacosApp({
    platform: "darwin",
    home,
    sourceRoot: repositoryRoot,
    nodePath: process.execPath,
    opencodexPath: "",
    enableRoute: false,
  });

  assert.equal(existsSync(join(result.appPath, "Contents", "MacOS", "droplet")), true);
  assert.equal(existsSync(join(result.runtimePath, "bin", "ocx-import.mjs")), true);
  assert.equal(existsSync(join(result.runtimePath, "src", "account-identity.mjs")), true);
  assert.match(result.appPath, /Applications\/OpenCodex Account Importer\.app$/);
});
