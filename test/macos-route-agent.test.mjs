import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ROUTE_AGENT_LABEL,
  buildRouteAgentPlist,
  installRouteAgent,
  removeRouteAgent,
  routeAgentStatus,
} from "../src/macos-route-agent.mjs";

const roots = [];
test.afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "ocx-route-agent-"));
  roots.push(home);
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return { status: args[0] === "print" ? 0 : 0, stdout: "", stderr: "" };
  };
  return { home, calls, run };
}

test("plist runs reconcile at load and watches Codex config", () => {
  const plist = buildRouteAgentPlist({
    nodePath: "/opt/example/node",
    cliPath: "/Users/example/Application Support/importer/bin/ocx-import.mjs",
    codexExecutable: "/Applications/ChatGPT.app/Contents/Resources/codex",
    codexConfigPath: "/Users/example/.codex/config.toml",
    logPath: "/Users/example/Application Support/importer/logs/route.log",
  });

  assert.match(plist, new RegExp(ROUTE_AGENT_LABEL));
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>WatchPaths<\/key>/);
  assert.match(plist, /<string>route<\/string>\s*<string>reconcile<\/string>/);
  assert.match(plist, /<key>OCX_IMPORT_CODEX_EXECUTABLE<\/key>/);
  assert.match(plist, /ChatGPT\.app\/Contents\/Resources\/codex/);
  assert.match(plist, /Application Support\/importer/);
});

test("plist escapes XML-sensitive absolute paths", () => {
  const plist = buildRouteAgentPlist({
    nodePath: "/opt/a&b/node",
    cliPath: "/tmp/<runtime>/cli",
    codexExecutable: "/Applications/A&B/Codex<Preview>",
    codexConfigPath: "/tmp/config.toml",
    logPath: "/tmp/route.log",
  });

  assert.match(plist, /a&amp;b/);
  assert.match(plist, /&lt;runtime&gt;/);
  assert.match(plist, /A&amp;B\/Codex&lt;Preview&gt;/);
});

test("install writes a private plist and bootstraps the exact user domain", () => {
  const { home, calls, run } = fixture();

  const result = installRouteAgent({
    platform: "darwin",
    home,
    uid: 501,
    nodePath: "/opt/example/node",
    cliPath: "/opt/example/ocx-import.mjs",
    codexExecutable: "/Applications/ChatGPT.app/Contents/Resources/codex",
    codexConfigPath: join(home, ".codex", "config.toml"),
    run,
  });

  assert.equal(existsSync(result.plistPath), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(result.plistPath).mode & 0o777, 0o600);
  }
  assert.deepEqual(calls.map(({ args }) => args), [
    ["bootout", "gui/501", result.plistPath],
    ["bootstrap", "gui/501", result.plistPath],
  ]);
  assert.match(readFileSync(result.plistPath, "utf8"), /route-reconciler/);
});

test("status and removal address only the importer label and plist", () => {
  const { home, calls, run } = fixture();
  const installed = installRouteAgent({
    platform: "darwin",
    home,
    uid: 501,
    nodePath: "/opt/example/node",
    cliPath: "/opt/example/ocx-import.mjs",
    codexExecutable: "/Applications/ChatGPT.app/Contents/Resources/codex",
    codexConfigPath: join(home, ".codex", "config.toml"),
    run,
  });
  calls.length = 0;

  const status = routeAgentStatus({ platform: "darwin", home, uid: 501, run });
  removeRouteAgent({ platform: "darwin", home, uid: 501, run });

  assert.equal(status.active, true);
  assert.deepEqual(calls.map(({ args }) => args), [
    ["print", `gui/501/${ROUTE_AGENT_LABEL}`],
    ["bootout", "gui/501", installed.plistPath],
  ]);
  assert.equal(existsSync(installed.plistPath), false);
});

test("removal preserves the plist when a still-loaded agent cannot be unloaded", () => {
  const { home, run } = fixture();
  const installed = installRouteAgent({
    platform: "darwin",
    home,
    uid: 501,
    nodePath: "/opt/example/node",
    cliPath: "/opt/example/ocx-import.mjs",
    codexExecutable: "/Applications/ChatGPT.app/Contents/Resources/codex",
    codexConfigPath: join(home, ".codex", "config.toml"),
    run,
  });
  const failingRun = (_command, args) => ({
    status: args[0] === "print" ? 0 : 1,
    stdout: "",
    stderr: "",
  });

  assert.throws(
    () => removeRouteAgent({ platform: "darwin", home, uid: 501, run: failingRun }),
    { code: "ROUTE_AGENT_BOOTOUT_FAILED" },
  );
  assert.equal(existsSync(installed.plistPath), true);
});

test("removal bootstraps unload even when the plist was deleted", () => {
  const { home, run } = fixture();
  const installed = installRouteAgent({
    platform: "darwin",
    home,
    uid: 501,
    nodePath: "/opt/example/node",
    cliPath: "/opt/example/ocx-import.mjs",
    codexExecutable: "/Applications/ChatGPT.app/Contents/Resources/codex",
    codexConfigPath: join(home, ".codex", "config.toml"),
    run,
  });
  unlinkSync(installed.plistPath);
  const failingRun = (_command, args) => ({
    status: args[0] === "print" ? 0 : 1,
    stdout: "",
    stderr: "",
  });

  assert.throws(
    () => removeRouteAgent({ platform: "darwin", home, uid: 501, run: failingRun }),
    { code: "ROUTE_AGENT_BOOTOUT_FAILED" },
  );
});

test("LaunchAgent operations reject non-macOS platforms", () => {
  assert.throws(
    () => installRouteAgent({ platform: "win32" }),
    { code: "MACOS_REQUIRED" },
  );
});
