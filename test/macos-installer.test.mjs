import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  installMacosApp,
  replacePair,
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
  assert.match(script, /display notification "正在校验、导入并重载 OpenCodex/);
  assert.match(script, /Node \\"Stable\\"/);
  assert.match(script, /--route/);
  assert.doesNotMatch(script, /__NODE_PATH__|__RUNNER_PATH__|__CLI_PATH__|__OPENCODEX_PATH__/);
});

test("pair replacement restores runtime when app backup creation fails", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-macos-replace-"));
  roots.push(root);
  const temporaryRuntime = join(root, "runtime-new");
  const runtimePath = join(root, "runtime");
  const temporaryApp = join(root, "app-new");
  const appPath = join(root, "app");
  for (const path of [temporaryRuntime, runtimePath, temporaryApp, appPath]) mkdirSync(path);
  writeFileSync(join(runtimePath, "original-runtime"), "original");
  writeFileSync(join(appPath, "original-app"), "original");
  const rename = (from, to) => {
    if (from === appPath && to.includes(".previous-")) throw new Error("synthetic app backup failure");
    renameSync(from, to);
  };

  assert.throws(
    () => replacePair(
      { temporaryRuntime, runtimePath, temporaryApp, appPath },
      { rename },
    ),
    /synthetic app backup failure/,
  );
  assert.equal(existsSync(join(runtimePath, "original-runtime")), true);
  assert.equal(existsSync(join(appPath, "original-app")), true);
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
