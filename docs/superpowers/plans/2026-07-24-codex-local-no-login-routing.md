# Codex Local No-Login Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Codex use the loopback OpenCodex proxy without an OpenAI login, preserve the current LAN provider as a fallback, and automatically restore the route after OpenCodex rewrites Codex configuration.

**Architecture:** A pure text-preserving config module owns one marked provider block and the root provider selector. A controller backs up configuration, manages OpenCodex health/service state, persists the previous selector, and verifies the active catalog. A macOS LaunchAgent invokes the same idempotent reconciler at login and whenever Codex configuration changes; the existing macOS importer runs reconcile after restarting OpenCodex.

**Tech Stack:** Node.js 20+ ESM, built-in `node:test`, `fs`, `child_process`, Fetch API, macOS `launchctl`, existing OpenCodex CLI and Codex diagnostics.

---

## Dependency and File Map

Tasks 1-3 work on the current repository immediately. Task 4 integrates with files created by Tasks 4-5 of `docs/superpowers/plans/2026-07-24-team-account-identity-and-macos-importer.md`; execute those prerequisite tasks before Task 4 here.

- Create `src/codex-route-config.mjs`: marked-block and root-provider transforms with strict conflict detection.
- Create `test/codex-route-config.test.mjs`: config preservation, idempotence, fallback, CRLF, conflicts, and disable tests.
- Create `src/codex-route-controller.mjs`: paths, backups, state, service/health/catalog lifecycle, verification, and model-family classification.
- Create `test/codex-route-controller.test.mjs`: injected adapter tests that never touch real Codex/OpenCodex homes.
- Modify `bin/ocx-import.mjs`: add `route enable|status|reconcile|verify|disable` dispatch without changing import semantics.
- Modify `test/cli.test.mjs`: process-level route parsing and isolated status/verify tests after the Team/K12 plan creates this file.
- Create `src/macos-route-agent.mjs`: LaunchAgent plist generation, install/load, status, and removal.
- Create `test/macos-route-agent.test.mjs`: path escaping and lifecycle command tests.
- Modify `src/macos-workflow.mjs`: reconcile and route-verify after OpenCodex restart.
- Modify `src/macos-installer.mjs`: install and explicitly enable local mode after user-local runtime setup.
- Modify `test/macos-workflow.test.mjs` and `test/macos-installer.test.mjs`: route ordering and failure behavior.
- Modify `package.json`, `scripts/smoke-package.mjs`, `README.md`, `CHANGELOG.md`, and `RELEASING.md`: package, checks, beginner instructions, and release criteria.

### Task 1: Text-Preserving Codex Route Configuration

**Files:**
- Create: `src/codex-route-config.mjs`
- Create: `test/codex-route-config.test.mjs`

- [ ] **Step 1: Write failing transform tests**

Create tests with placeholder-only configuration:

```js
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLocalRoute,
  disableLocalRoute,
  inspectLocalRoute,
} from "../src/codex-route-config.mjs";

const fallback = `[model_providers.codex_local_access]\nname = "LAN fallback"\nbase_url = "http://192.0.2.10:8080/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n`;

test("enables OpenCodex local route and preserves fallback", () => {
  const input = `model = "model-placeholder"\nmodel_provider = "codex_local_access"\n\n${fallback}`;
  const result = applyLocalRoute(input, { previousProvider: "codex_local_access" });
  assert.match(result.content, /^model_provider = "opencodex_local"$/m);
  assert.match(result.content, /\[model_providers\.opencodex_local\]/);
  assert.match(result.content, /\[model_providers\.codex_local_access\]/);
  assert.equal(result.changed, true);
});

test("reconcile is byte-idempotent", () => {
  const first = applyLocalRoute(fallback, { previousProvider: null });
  const second = applyLocalRoute(first.content, { previousProvider: null });
  assert.equal(second.content, first.content);
  assert.equal(second.changed, false);
});

test("rejects an unmarked conflicting provider table", () => {
  const input = `[model_providers.opencodex_local]\nbase_url = "http://example.invalid/v1"\n`;
  assert.throws(() => applyLocalRoute(input, { previousProvider: null }), { code: "ROUTE_PROVIDER_CONFLICT" });
});

test("does not fight an intentional third provider selection", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content;
  const changed = enabled.replace('model_provider = "opencodex_local"', 'model_provider = "manual_provider"');
  assert.throws(() => applyLocalRoute(changed, { previousProvider: "codex_local_access" }), { code: "ROUTE_SELECTOR_CONFLICT" });
});

test("disable restores the previous selector and removes only the managed block", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content;
  const disabled = disableLocalRoute(enabled, { previousProvider: "codex_local_access" });
  assert.match(disabled.content, /^model_provider = "codex_local_access"$/m);
  assert.doesNotMatch(disabled.content, /model_providers\.opencodex_local/);
  assert.match(disabled.content, /model_providers\.codex_local_access/);
});

test("preserves CRLF line endings", () => {
  const input = fallback.replaceAll("\n", "\r\n");
  const output = applyLocalRoute(input, { previousProvider: null }).content;
  assert.equal(/(^|[^\r])\n/.test(output), false);
});

test("inspect reports no-login route fields", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: null }).content;
  assert.deepEqual(inspectLocalRoute(enabled), {
    activeProvider: "opencodex_local",
    managedBlock: true,
    baseUrl: "http://127.0.0.1:10100/v1",
    requiresOpenaiAuth: false,
  });
});
```

- [ ] **Step 2: Run the focused test and confirm failure**

Run:

```bash
node --test test/codex-route-config.test.mjs
```

Expected: FAIL because `src/codex-route-config.mjs` does not exist.

- [ ] **Step 3: Implement the strict managed transform**

Create `src/codex-route-config.mjs` with these public constants and the following transform structure:

```js
export const ROUTE_PROVIDER = "opencodex_local";
export const ROUTE_BASE_URL = "http://127.0.0.1:10100/v1";
export const ROUTE_BEGIN = "# Managed by opencodex-account-importer: local-route begin";
export const ROUTE_END = "# Managed by opencodex-account-importer: local-route end";

export class CodexRouteConfigError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "CodexRouteConfigError";
    this.code = code;
  }
}

function dominantEol(content) {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function managedBlock() {
  return [
    ROUTE_BEGIN,
    "[model_providers.opencodex_local]",
    'name = "OpenCodex Local"',
    `base_url = "${ROUTE_BASE_URL}"`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    ROUTE_END,
  ];
}

function rootProviderIndexes(lines) {
  const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
  const rootEnd = firstTable === -1 ? lines.length : firstTable;
  return lines
    .map((line, index) => ({ line, index }))
    .filter(({ line, index }) => index < rootEnd && /^\s*model_provider\s*=/.test(line));
}

function providerValue(line) {
  return line?.match(/^\s*model_provider\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/)?.[1] ?? null;
}

function removeManagedBlock(lines) {
  const begins = lines.flatMap((line, index) => line === ROUTE_BEGIN ? [index] : []);
  const ends = lines.flatMap((line, index) => line === ROUTE_END ? [index] : []);
  if (begins.length !== ends.length || begins.length > 1 || (begins.length === 1 && begins[0] >= ends[0])) {
    throw new CodexRouteConfigError("OpenCodex local route markers are incomplete or duplicated", "ROUTE_MARKER_CONFLICT");
  }
  if (begins.length === 0) return { lines, hadBlock: false };
  return { lines: lines.filter((_, index) => index < begins[0] || index > ends[0]), hadBlock: true };
}

function assertNoUnmanagedProvider(lines, hadBlock) {
  if (!hadBlock && lines.some((line) => line.trim() === "[model_providers.opencodex_local]")) {
    throw new CodexRouteConfigError("Unmanaged opencodex_local provider already exists", "ROUTE_PROVIDER_CONFLICT");
  }
}

export function applyLocalRoute(content, { previousProvider }) {
  const eol = dominantEol(content);
  const normalized = content.replaceAll("\r\n", "\n");
  const removed = removeManagedBlock(normalized.split("\n"));
  assertNoUnmanagedProvider(removed.lines, removed.hadBlock);
  const roots = rootProviderIndexes(removed.lines);
  if (roots.length > 1) throw new CodexRouteConfigError("Duplicate root model_provider keys", "ROUTE_SELECTOR_DUPLICATE");
  const current = providerValue(roots[0]?.line);
  if (current && current !== ROUTE_PROVIDER && current !== previousProvider) {
    throw new CodexRouteConfigError("Codex provider was changed outside the importer", "ROUTE_SELECTOR_CONFLICT");
  }
  const lines = [...removed.lines];
  if (roots.length === 1) lines[roots[0].index] = `model_provider = "${ROUTE_PROVIDER}"`;
  else {
    const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
    lines.splice(firstTable === -1 ? lines.length : firstTable, 0, `model_provider = "${ROUTE_PROVIDER}"`, "");
  }
  while (lines.at(-1) === "") lines.pop();
  lines.push("", ...managedBlock(), "");
  const next = lines.join("\n").replaceAll("\n", eol);
  return { content: next, changed: next !== content, previousProvider: previousProvider ?? current };
}

export function disableLocalRoute(content, { previousProvider }) {
  const eol = dominantEol(content);
  const normalized = content.replaceAll("\r\n", "\n");
  const removed = removeManagedBlock(normalized.split("\n"));
  const roots = rootProviderIndexes(removed.lines);
  if (roots.length > 1) throw new CodexRouteConfigError("Duplicate root model_provider keys", "ROUTE_SELECTOR_DUPLICATE");
  if (providerValue(roots[0]?.line) === ROUTE_PROVIDER) {
    if (previousProvider) roots[0].line = `model_provider = "${previousProvider}"`;
    else removed.lines.splice(roots[0].index, 1);
    if (previousProvider) removed.lines[roots[0].index] = roots[0].line;
  }
  const next = `${removed.lines.join("\n").trimEnd()}\n`.replaceAll("\n", eol);
  return { content: next, changed: next !== content, restoredProvider: previousProvider ?? null };
}

export function inspectLocalRoute(content) {
  const normalized = content.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  const activeProvider = providerValue(rootProviderIndexes(lines)[0]?.line);
  const begin = lines.indexOf(ROUTE_BEGIN);
  const end = lines.indexOf(ROUTE_END);
  const block = begin >= 0 && end > begin ? lines.slice(begin, end + 1).join("\n") : "";
  return {
    activeProvider,
    managedBlock: Boolean(block),
    baseUrl: block.match(/^\s*base_url\s*=\s*"([^"]+)"/m)?.[1] ?? null,
    requiresOpenaiAuth: block.match(/^\s*requires_openai_auth\s*=\s*(true|false)/m)?.[1] === "true",
  };
}
```

Implementation requirements:

- Find root keys only before the first TOML table.
- Reject multiple root `model_provider` keys.
- Require exactly zero or one complete marker pair.
- Reject an unmarked `[model_providers.opencodex_local]` table.
- During reconcile, accept only absent selector, `opencodex_local`, or the saved previous selector.
- Insert root selector before the first table and append the managed block after existing content.
- Preserve dominant LF/CRLF and return `{ content, changed, previousProvider }`.
- Do not read tokens or other files.

- [ ] **Step 4: Run focused tests and syntax checks**

Run:

```bash
node --check src/codex-route-config.mjs
node --test test/codex-route-config.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add src/codex-route-config.mjs test/codex-route-config.test.mjs
git commit -m "feat: manage no-login Codex local route"
```

### Task 2: Guarded Route Controller and Verification

**Files:**
- Create: `src/codex-route-controller.mjs`
- Create: `test/codex-route-controller.test.mjs`

- [ ] **Step 1: Write failing controller tests**

Use temporary directories and injected adapters:

```js
test("enable waits for service health before writing config", async () => {
  const events = [];
  const controller = createRouteController(fixtureOptions({
    run: async (command, args) => { events.push([command, ...args]); return { status: 0, stdout: "" }; },
    requestJson: async (url) => {
      events.push(["GET", url]);
      if (url.endsWith("/healthz")) return { status: "ok" };
      return { data: [{ id: "gpt-placeholder" }] };
    },
  }));
  const result = await controller.enable();
  assert.equal(result.ok, true);
  assert.ok(events.findIndex((row) => row[0] === "GET") < events.findIndex((row) => row[0] === "write-config"));
});

test("enable refuses non-loopback OpenCodex binding", async () => {
  const controller = createRouteController(fixtureOptions({ opencodexHostname: "0.0.0.0" }));
  await assert.rejects(() => controller.enable(), { code: "NON_LOOPBACK_NO_LOGIN" });
});

test("unhealthy service leaves Codex selector unchanged", async () => {
  const options = fixtureOptions({ requestJson: async () => { throw new Error("offline"); }, healthAttempts: 2 });
  const before = readFileSync(options.codexConfigPath, "utf8");
  await assert.rejects(() => createRouteController(options).enable(), { code: "OPENCODEX_UNHEALTHY" });
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("verify classifies GPT, Grok, and Gemini without identities", async () => {
  const controller = createRouteController(fixtureOptions({ models: [
    "gpt-placeholder", "xai/grok-placeholder", "google-antigravity/gemini-placeholder",
  ] }));
  const report = await controller.verify();
  assert.deepEqual(report.modelFamilies, { gpt: true, grok: true, gemini: true });
  assert.equal(JSON.stringify(report).includes("@"), false);
});

test("disable restores saved provider and retains account stores", async () => {
  const controller = createRouteController(fixtureOptions());
  await controller.enable();
  const result = await controller.disable();
  assert.equal(result.restoredProvider, "codex_local_access");
});
```

- [ ] **Step 2: Run controller tests and confirm failure**

Run:

```bash
node --test test/codex-route-controller.test.mjs
```

Expected: FAIL because the controller does not exist.

- [ ] **Step 3: Implement controller boundaries**

Export:

```js
export function classifyModelFamilies(modelIds) {
  return {
    gpt: modelIds.some((id) => /(^|\/)gpt[-/]/i.test(id)),
    grok: modelIds.some((id) => /(^|\/)(grok|xai)[-/]/i.test(id) || /^xai\//i.test(id)),
    gemini: modelIds.some((id) => /(^|\/)(gemini|google-antigravity)[-/]/i.test(id) || /^google-antigravity\//i.test(id)),
  };
}

export function createRouteController(options) {
  return {
    enable: () => enableRoute(options),
    status: () => routeStatus(options),
    reconcile: () => reconcileRoute(options),
    verify: () => verifyRoute(options),
    disable: () => disableRoute(options),
  };
}
```

Controller requirements:

- Use explicit `codexConfigPath`, `statePath`, `backupRoot`, `opencodexExecutable`, `codexExecutable`, `run`, `requestJson`, `sleep`, and `now` options so tests are isolated.
- Production defaults resolve from the current user's home without accepting credential values.
- Read OpenCodex hostname/port from its config; allow only loopback no-login mode.
- Run `[opencodexExecutable, "service"]`, then bounded condition polling of `/healthz` and `/v1/models`.
- Store only schema version, previous provider, enabled timestamp, and managed paths in route state with mode `0600`.
- Back up only `config.toml` before atomic writes; use directory/file mode `0700`/`0600`.
- Run `codex doctor --json` before enable to reject an already-malformed config, and after write to require `config.load=ok`, active provider `opencodex_local`, and `auth.credentials` reporting no OpenAI auth requirement. Roll back on post-write failure.
- `verify` checks the managed config, loopback health, non-empty model list, catalog path/file presence, and returns only model IDs/families and status fields.
- `disable` does not stop OpenCodex or alter `~/.codex/auth.json` or OpenCodex account files.

- [ ] **Step 4: Run focused tests**

Run:

```bash
node --check src/codex-route-controller.mjs
node --test test/codex-route-config.test.mjs test/codex-route-controller.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/codex-route-controller.mjs test/codex-route-controller.test.mjs
git commit -m "feat: control and verify OpenCodex local routing"
```

### Task 3: Route CLI Surface

**Files:**
- Modify: `bin/ocx-import.mjs`
- Create or modify: `test/cli.test.mjs`

- [ ] **Step 1: Add failing CLI tests**

Cover:

```js
test("route status is isolated from account import arguments", () => {
  const result = runCli(["route", "status"], isolatedEnv());
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).command, "status");
});

test("route command rejects import flags", () => {
  const result = runCli(["route", "enable", "--file", "fixture.json"], isolatedEnv());
  assert.equal(result.status, 2);
});

test("route verify can require local model families", () => {
  const result = runCli(["route", "verify", "--require-families", "gpt,grok,gemini"], isolatedEnv());
  assert.equal(result.status, 0);
});
```

- [ ] **Step 2: Run CLI tests and confirm failure**

Run:

```bash
node --test test/cli.test.mjs
```

Expected: route commands are rejected as unknown arguments.

- [ ] **Step 3: Implement explicit command dispatch**

At the start of `bin/ocx-import.mjs`, parse a leading `route` command separately from existing import flags:

```js
const ROUTE_ACTIONS = new Set(["enable", "status", "reconcile", "verify", "disable"]);

async function runRouteCommand(argv) {
  const action = argv[1];
  if (!ROUTE_ACTIONS.has(action)) throw new Error("route 需要 enable/status/reconcile/verify/disable");
  // Parse only --require-families for verify; reject every import flag.
  const controller = createRouteController(defaultRouteOptions());
  return controller[action]();
}
```

Requirements:

- Keep existing `--file`, `--dir`, `--dry-run`, and `--verify` behavior unchanged.
- Output JSON with no credentials or identities.
- Exit `0` only on requested state/verification success, `1` on operational failure, and `2` on arguments.
- Add the five commands and the explicit activation behavior to `--help`.
- Use `OCX_IMPORT_CODEX_CONFIG`, `OCX_IMPORT_ROUTE_STATE`, and `OCX_IMPORT_ROUTE_TEST_ADAPTER` only in test fixtures; never reuse `HOME` or `CODEX_HOME` for isolation.

- [ ] **Step 4: Run route and import regressions**

Run:

```bash
node --check bin/ocx-import.mjs
node --test test/cli.test.mjs test/parsers.test.mjs test/target.test.mjs
```

Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add bin/ocx-import.mjs test/cli.test.mjs
git commit -m "feat: expose Codex local route commands"
```

### Task 4: macOS LaunchAgent and One-Click Integration

**Prerequisite:** Complete Tasks 4-5 from `2026-07-24-team-account-identity-and-macos-importer.md` first.

**Files:**
- Create: `src/macos-route-agent.mjs`
- Create: `test/macos-route-agent.test.mjs`
- Modify: `src/macos-workflow.mjs`
- Modify: `src/macos-installer.mjs`
- Modify: `test/macos-workflow.test.mjs`
- Modify: `test/macos-installer.test.mjs`

- [ ] **Step 1: Write failing LaunchAgent and workflow tests**

```js
test("plist runs reconcile at load and watches Codex config", () => {
  const plist = buildRouteAgentPlist({
    nodePath: "/opt/example/node",
    cliPath: "/Users/example/Application Support/importer/bin/ocx-import.mjs",
    codexConfigPath: "/Users/example/.codex/config.toml",
    logPath: "/Users/example/Application Support/importer/logs/route.log",
  });
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>WatchPaths<\/key>/);
  assert.match(plist, /<string>route<\/string>\s*<string>reconcile<\/string>/);
});

test("successful import restarts OpenCodex before route reconcile", async () => {
  const events = [];
  await runMacosImportWorkflow(fixture({ events, routeEnabled: true }));
  assert.deepEqual(events.slice(-3), ["opencodex-restart", "route-reconcile", "route-verify"]);
});

test("restart failure does not claim route verification", async () => {
  const result = await runMacosImportWorkflow(fixture({ restartStatus: 1, routeEnabled: true }));
  assert.equal(result.routeVerification, "skipped");
});
```

- [ ] **Step 2: Run focused tests and confirm failure**

Run:

```bash
node --test test/macos-route-agent.test.mjs test/macos-workflow.test.mjs test/macos-installer.test.mjs
```

Expected: FAIL because route-agent/integration functions are absent.

- [ ] **Step 3: Implement the LaunchAgent**

Create `src/macos-route-agent.mjs` with the exact label and plist builder below, then implement lifecycle functions using argument-array `launchctl` calls:

```js
export const ROUTE_AGENT_LABEL = "com.opencodex-account-importer.route-reconciler";

function xml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildRouteAgentPlist({ nodePath, cliPath, codexConfigPath, logPath }) {
  const args = [nodePath, cliPath, "route", "reconcile"]
    .map((value) => `      <string>${xml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${ROUTE_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key><true/>
  <key>WatchPaths</key>
  <array><string>${xml(codexConfigPath)}</string></array>
  <key>ThrottleInterval</key><integer>2</integer>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

```

Implement `installRouteAgent(options)` by generating the plist above, atomically writing `options.plistPath` with mode `0600`, running `launchctl bootout gui/<uid> <plistPath>` while accepting only status `0` or the documented not-loaded status, and then requiring `launchctl bootstrap gui/<uid> <plistPath>` to return `0`.

Implement `routeAgentStatus(options)` by running `launchctl print gui/<uid>/com.opencodex-account-importer.route-reconciler` and returning `{ active: status === 0 }` plus no raw stdout.

Implement `removeRouteAgent(options)` by booting out the exact plist path and unlinking only `options.plistPath`; a missing owned file is an idempotent success.

Use `ProgramArguments` for absolute Node path, installed CLI path, `route`, and `reconcile`. Set `RunAtLoad`, `WatchPaths`, `ThrottleInterval=2`, and user-local stdout/stderr paths. Never use `Program` with a shell command string.

- [ ] **Step 4: Integrate installer and workflow ordering**

- Installer copies route modules into the installed runtime, calls `route enable` after application compilation, and offers `--no-enable-route` for users who explicitly decline.
- Workflow calls `route reconcile` only after successful OpenCodex restart, then calls `route verify`.
- Route failure is reported separately from a verified account import; it never rewrites the source export or claims routing success.
- Finder dialogs remain identity/token-free.

- [ ] **Step 5: Run macOS tests and smoke**

Run:

```bash
node --test test/macos-route-agent.test.mjs test/macos-workflow.test.mjs test/macos-installer.test.mjs
npm run check:macos
```

Expected: PASS on macOS; platform guard remains deterministic in injected non-macOS tests.

- [ ] **Step 6: Commit Task 4**

```bash
git add src/macos-route-agent.mjs src/macos-workflow.mjs src/macos-installer.mjs test/macos-route-agent.test.mjs test/macos-workflow.test.mjs test/macos-installer.test.mjs
git commit -m "feat: keep OpenCodex local route active on macOS"
```

### Task 5: Documentation, Packaging, and Release Checks

**Files:**
- Modify: `package.json`
- Modify: `scripts/smoke-package.mjs`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `RELEASING.md`
- Modify: `docs/superpowers/specs/2026-07-24-codex-local-no-login-routing-design.md`

- [ ] **Step 1: Extend package and secret checks**

- Include route modules and macOS agent assets in the npm package.
- Add route source files to `check:syntax`.
- Make package smoke run `ocx-import route status` against isolated paths and confirm help lists all route actions.
- Keep the combined unreleased version at `0.3.0`; this feature ships with the already planned Team/K12 and macOS workflow rather than creating an intermediate release.

- [ ] **Step 2: Update public documentation**

Document these exact beginner commands:

```bash
ocx-import route enable
ocx-import route status
ocx-import route verify
ocx-import route disable
```

Explain that account import targets `~/.opencodex`, route enable targets `~/.codex/config.toml`, no GPT login is created, `codex_local_access` is preserved, and no-login mode is loopback-only. Update the one-sentence Codex/Claude installation prompt so it formally imports accounts, enables local mode, verifies, and reports only redacted status.

- [ ] **Step 3: Run full local gates**

Run:

```bash
npm run check
npm run check:package
npm run check:macos
npm pack --dry-run
git diff --check
```

Expected: all PASS and package contents contain no fixtures with real identities or credentials.

- [ ] **Step 4: Mark both approved specs implemented and commit**

Update spec status only after all automated tests pass, then:

```bash
git add package.json package-lock.json scripts/smoke-package.mjs README.md CHANGELOG.md RELEASING.md docs/superpowers/specs
git commit -m "docs: release local no-login routing workflow"
```

### Task 6: Install and Verify on This Mac

**Files affected outside repository after tests pass:**
- `~/Library/Application Support/OpenCodex Account Importer/`
- `~/Library/LaunchAgents/com.opencodex-account-importer.route-reconciler.plist`
- `~/.codex/config.toml` and timestamped route backups

- [ ] **Step 1: Capture redacted pre-install state**

Run status commands that report only executable versions, active provider names, proxy health, model IDs/families, and whether the fallback table exists. Never print auth/account JSON.

- [ ] **Step 2: Install the user-local app and enable route**

Run the repository's tested macOS installer. It must start/update the OpenCodex user service, wait for health, back up Codex configuration, activate `opencodex_local`, and load the reconciler LaunchAgent.

- [ ] **Step 3: Verify before restarting Codex**

Run:

```bash
ocx-import route status
ocx-import route verify --require-families gpt,grok,gemini
```

Expected: active provider `opencodex_local`, no OpenAI auth required, health OK, all three model families present, and `codex_local_access` preserved.

- [ ] **Step 4: Restart Codex and re-verify**

Close and reopen Codex, then verify the application reaches the workspace without the OpenAI login gate. Re-run route verification and make one minimal model request through each available family without printing request credentials or account identity.

- [ ] **Step 5: Test OpenCodex rewrite recovery**

Run OpenCodex restart, wait for the LaunchAgent reconciler, and re-run route verification. Expected: `opencodex_local` remains active and GPT/Grok/Gemini remain visible.

- [ ] **Step 6: Final repository and release verification**

Confirm clean worktree, commit list, local tests, GitHub CI, and CodeQL. Push only because the user previously authorized publishing this repository; do not publish to npm unless separately authorized.
