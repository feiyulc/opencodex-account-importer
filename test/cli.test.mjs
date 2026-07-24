import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyLocalRoute } from "../src/codex-route-config.mjs";

const cli = new URL("../bin/ocx-import.mjs", import.meta.url);
const tempRoots = [];

test.afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function isolatedEnv() {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-cli-"));
  tempRoots.push(root);
  const codexConfigPath = join(root, "codex", "config.toml");
  const routeStatePath = join(root, "importer", "route-state.json");
  const catalogPath = join(root, "codex", "opencodex-catalog.json");
  const opencodexConfigPath = join(root, "opencodex", "config.json");
  mkdirSync(join(root, "codex"), { recursive: true });
  mkdirSync(join(root, "importer"), { recursive: true });
  mkdirSync(join(root, "opencodex"), { recursive: true });
  const fallback = `[model_providers.codex_local_access]
name = "fallback"
base_url = "http://192.0.2.10:8080/v1"
wire_api = "responses"
requires_openai_auth = true
`;
  writeFileSync(codexConfigPath, applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content);
  writeFileSync(routeStatePath, JSON.stringify({ schemaVersion: 1, previousProvider: "codex_local_access" }));
  writeFileSync(catalogPath, JSON.stringify({ models: [{ slug: "gpt-placeholder" }] }));
  writeFileSync(opencodexConfigPath, JSON.stringify({ hostname: "127.0.0.1", port: 10100 }));
  return {
    ...process.env,
    OCX_IMPORT_CODEX_CONFIG: codexConfigPath,
    OCX_IMPORT_ROUTE_STATE: routeStatePath,
    OCX_IMPORT_CATALOG: catalogPath,
    OCX_IMPORT_OPENCODEX_CONFIG: opencodexConfigPath,
  };
}

function runCli(args, env = isolatedEnv()) {
  return spawnSync(process.execPath, [cli.pathname, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("route status is isolated from account import arguments", () => {
  const result = runCli(["route", "status"]);

  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.command, "status");
  assert.equal(report.activeProvider, "opencodex_local");
  assert.equal(report.fallbackPreserved, true);
});

test("route command rejects import flags", () => {
  const result = runCli(["route", "enable", "--file", "fixture.json"]);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /未知 route 参数|不能与 route/);
});

test("route verify validates requested family names before network access", () => {
  const result = runCli(["route", "verify", "--require-families", "gpt,unknown"]);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown/);
});

test("help documents the route lifecycle", () => {
  const result = runCli(["--help"]);

  assert.equal(result.status, 0);
  for (const action of ["enable", "status", "reconcile", "verify", "disable"]) {
    assert.match(result.stdout, new RegExp(`route ${action}`));
  }
});
