# Team Account Identity and macOS Importer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve every OpenAI Team/K12 user in a shared workspace and provide a local macOS application that safely imports any supported export into OpenCodex without terminal interaction.

**Architecture:** A new identity module owns canonical account keys and fingerprints. Parsers add an internal OpenAI `userId`, the CLI and OpenCodex target consume the same key, and constrained legacy matching preserves records created by earlier importer versions. A testable Node workflow runs dry-run, formal import, verification, health detection, and restart; a small compiled AppleScript application handles Finder selection and drag-and-drop while delegating all credential work to that workflow.

**Tech Stack:** Node.js 20+ ESM, built-in `node:test`, `child_process`, `fs`, macOS AppleScript/`osacompile`, npm package scripts, GitHub Actions and CodeQL.

---

## File Map

- Create `src/account-identity.mjs`: normalized email, canonical identity key, stable fingerprint, and deterministic importer ID.
- Modify `src/parsers.mjs`: strict user-ID claim extraction, conflict detection, normalized `userId`, and redacted fingerprint integration.
- Modify `src/opencodex-target.mjs`: shared identity use and constrained legacy OpenAI pool lookup.
- Modify `bin/ocx-import.mjs`: CLI deduplication through the shared identity helper.
- Create `test/identity.test.mjs`: identity precedence and serialization tests.
- Modify `test/parsers.test.mjs`: CPA, Cockpit, and Sub2API user-ID parsing tests.
- Modify `test/target.test.mjs`: five-user Team/K12 pool, re-import, and legacy migration tests.
- Create `test/cli.test.mjs`: process-level dry-run count and duplicate elimination tests.
- Create `src/macos-workflow.mjs`: safe command orchestration and summary generation.
- Create `bin/ocx-import-macos.mjs`: argument parsing and production entry point for the application.
- Create `test/macos-workflow.test.mjs`: command ordering, fail-closed behavior, and restart-state tests.
- Create `src/macos-installer.mjs`: user-local runtime installation and AppleScript compilation.
- Create `assets/OpenCodex Account Importer.applescript`: double-click chooser and drag-and-drop handlers.
- Create `bin/ocx-import-install-macos.mjs`: macOS installer entry point.
- Create `test/macos-installer.test.mjs`: platform validation, path escaping, and compile smoke tests.
- Create `scripts/smoke-macos-app.mjs`: placeholder-only end-to-end workflow smoke test for source or installed runtime.
- Modify `package.json` and `package-lock.json`: add macOS bins/assets/checks and bump to `0.3.0`.
- Modify `scripts/smoke-package.mjs`: verify both packaged entry points.
- Modify `README.md`, `docs/FORMATS.md`, `CHANGELOG.md`, and `RELEASING.md`: beginner workflow, Team/K12 identity behavior, release notes, and checks.

### Task 1: Canonical Team/K12 Identity and Parser Extraction

**Files:**
- Create: `src/account-identity.mjs`
- Create: `test/identity.test.mjs`
- Modify: `src/parsers.mjs:1-104`
- Modify: `test/parsers.test.mjs`

- [ ] **Step 1: Write failing identity and parser tests**

Add tests that use placeholder-only data:

```js
test("OpenAI OAuth identity includes workspace and user", () => {
  const first = accountIdentityKey({
    provider: "openai", kind: "codex-oauth", accountId: "workspace-shared",
    userId: "user-one", email: "ONE@EXAMPLE.INVALID",
  });
  const second = accountIdentityKey({
    provider: "openai", kind: "codex-oauth", accountId: "workspace-shared",
    userId: "user-two", email: "two@example.invalid",
  });
  assert.notEqual(first, second);
});

test("OpenAI OAuth identity falls back to normalized email", () => {
  assert.equal(
    accountIdentityKey({ provider: "openai", kind: "codex-oauth", accountId: "workspace-shared", email: " User@Example.Invalid " }),
    accountIdentityKey({ provider: "openai", kind: "codex-oauth", accountId: "workspace-shared", email: "user@example.invalid" }),
  );
});

test("deterministic user ID does not change when email changes", () => {
  const base = { provider: "openai", kind: "codex-oauth", accountId: "workspace-shared", userId: "user-one" };
  assert.equal(
    deterministicImporterId({ ...base, email: "old@example.invalid" }),
    deterministicImporterId({ ...base, email: "new@example.invalid" }),
  );
});

test("Sub2API reads explicit chatgpt_user_id", () => {
  const [account] = parseSub2ApiExport({ accounts: [{ platform: "openai", credentials: {
    access_token: jwt({ exp: 2000000000, chatgpt_account_id: "workspace-shared" }),
    refresh_token: "refresh-placeholder",
    chatgpt_account_id: "workspace-shared",
    chatgpt_user_id: "user-one",
    email: "one@example.invalid",
  } }] });
  assert.equal(account.userId, "user-one");
});

test("conflicting explicit and token user IDs fail closed", () => {
  assert.throws(() => parseSub2ApiExport({ accounts: [{ platform: "openai", credentials: {
    access_token: jwt({ exp: 2000000000, chatgpt_account_id: "workspace-shared", chatgpt_user_id: "user-two" }),
    refresh_token: "refresh-placeholder",
    chatgpt_account_id: "workspace-shared",
    chatgpt_user_id: "user-one",
    email: "one@example.invalid",
  } }] }), { code: "USER_IDENTITY_MISMATCH" });
});
```

Add these CPA/Cockpit and redaction assertions:

```js
test("CPA reads top-level chatgpt_user_id", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex", account_id: "workspace-shared", chatgpt_user_id: "user-one",
    email: "one@example.invalid", access_token: jwt({ exp: 2000000000 }),
    refresh_token: "refresh-placeholder",
  });
  assert.equal(account.userId, "user-one");
});

test("Cockpit reads namespaced token chatgpt_user_id", () => {
  const [account] = parseCockpitTools([{
    type: "codex", account_id: "workspace-shared", email: "one@example.invalid",
    access_token: jwt({ exp: 2000000000 }),
    id_token: jwt({ "https://api.openai.com/auth": { chatgpt_user_id: "user-one" } }),
    refresh_token: "refresh-placeholder",
  }]);
  assert.equal(account.userId, "user-one");
  const publicResult = JSON.stringify(redactAccount(account));
  for (const secretIdentity of ["user-one", "workspace-shared", "one@example.invalid"]) {
    assert.equal(publicResult.includes(secretIdentity), false);
  }
});

test("OpenAI OAuth without a user claim uses email identity", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex", account_id: "workspace-shared", email: "One@Example.Invalid",
    access_token: jwt({ exp: 2000000000 }), refresh_token: "refresh-placeholder",
  });
  assert.equal(account.userId, undefined);
  assert.equal(account.email, "one@example.invalid");
});
```

- [ ] **Step 2: Run the focused tests and confirm failure**

Run:

```bash
node --test test/identity.test.mjs test/parsers.test.mjs
```

Expected: FAIL because `src/account-identity.mjs` and normalized `userId` do not exist.

- [ ] **Step 3: Implement the canonical identity helper**

Create `src/account-identity.mjs` with these public functions and no token inputs:

```js
import { createHash } from "node:crypto";

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function accountIdentityKey(account) {
  const provider = String(account?.provider || "");
  const kind = String(account?.kind || "");
  const accountId = String(account?.accountId || "");
  const email = normalizeEmail(account?.email);
  if (provider === "openai" && kind === "codex-oauth") {
    const userId = String(account?.userId || "").trim();
    return JSON.stringify(userId
      ? [provider, kind, "workspace-user", accountId, userId]
      : [provider, kind, "workspace-email", accountId, email]);
  }
  return JSON.stringify([provider, kind, accountId ? "account" : "email", accountId || email]);
}

export function stableFingerprint(account) {
  return createHash("sha256").update(accountIdentityKey(account)).digest("hex").slice(0, 16);
}

export function deterministicImporterId(account) {
  const prefix = `${account?.provider || "account"}-${account?.kind || "credential"}`
    .toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `import-${prefix || "account"}-${stableFingerprint(account).slice(0, 12)}`;
}
```

- [ ] **Step 4: Implement strict user-ID extraction in parsers**

In `src/parsers.mjs`, import `normalizeEmail` and `stableFingerprint`, remove its local hash implementation, and add:

```js
function tokenUserIds(accessToken, idToken) {
  return [jwtMetadata(accessToken).payload, jwtMetadata(idToken).payload]
    .flatMap((payload) => [
      text(payload?.chatgpt_user_id),
      text(payload?.["https://api.openai.com/auth"]?.chatgpt_user_id),
    ])
    .filter(Boolean);
}

function resolveUserId(explicit, accessToken, idToken) {
  const declared = text(explicit);
  const values = [declared, ...tokenUserIds(accessToken, idToken)].filter(Boolean);
  if (new Set(values).size > 1) {
    throw new ImportFormatError("导出字段与令牌中的 ChatGPT user ID 不一致", "USER_IDENTITY_MISMATCH");
  }
  return declared || values[0] || undefined;
}
```

Set `userId: resolveUserId(...)` in CPA/Cockpit and Sub2API OpenAI OAuth normalized records. Use `normalizeEmail` wherever OpenAI email is normalized. Keep `userId` absent from `redactAccount` and re-export `stableFingerprint` from the identity module for compatibility.

- [ ] **Step 5: Run focused tests and confirm success**

Run:

```bash
node --test test/identity.test.mjs test/parsers.test.mjs
```

Expected: all identity/parser tests PASS; passing output contains no raw placeholder user IDs.

- [ ] **Step 6: Commit Task 1**

```bash
git add src/account-identity.mjs src/parsers.mjs test/identity.test.mjs test/parsers.test.mjs
git commit -m "fix: distinguish users in shared OpenAI workspaces"
```

### Task 2: OpenCodex Pool Upsert and Legacy Migration

**Files:**
- Modify: `src/opencodex-target.mjs:1-168`
- Modify: `test/target.test.mjs`

- [ ] **Step 1: Write failing target tests for shared workspaces**

Add a helper that builds five placeholder OpenAI accounts with one workspace and distinct users. Test:

```js
test("five Team users in one workspace create five pool records", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const accounts = Array.from({ length: 5 }, (_, index) => ({
    provider: "openai", kind: "codex-oauth", sourceFormat: "sub2api-openai-oauth",
    accountId: "workspace-shared", userId: `user-${index + 1}`,
    email: `user-${index + 1}@example.invalid`, accessToken: `access-${index + 1}`,
    refreshToken: `refresh-${index + 1}`, expiresAt: 2000000000000,
  }));
  applyAccountsToOpenCodex(root, accounts);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(config.codexAccounts.filter((row) => !row.isMain).length, 5);
  assert.equal(new Set(config.codexAccounts.map((row) => row.id)).size, 5);
  assert.ok(config.codexAccounts.every((row) => row.chatgptAccountId === "workspace-shared"));
  assert.ok(config.codexAccounts.some((row) => row.id === config.activeCodexAccountId));
});
```

Use a shared `teamAccounts()` helper for the five placeholder rows, then add these regression tests:

```js
test("re-import keeps five records and refreshes only the matching user", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const accounts = teamAccounts();
  applyAccountsToOpenCodex(root, accounts);
  const before = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  applyAccountsToOpenCodex(root, accounts.map((account, index) => index === 2
    ? { ...account, refreshToken: "refresh-user-three-new" }
    : account));
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const after = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 5);
  assert.equal(Object.keys(after).length, 5);
  assert.equal(Object.values(after).filter((row) => row.generation === 1).length, 5);
  assert.equal(Object.keys(before).every((id) => Object.hasOwn(after, id)), true);
  assert.equal(Object.keys(after).filter((id) =>
    before[id].refreshGrantFingerprint !== after[id].refreshGrantFingerprint).length, 1);
});

test("legacy migration requires exact workspace and normalized email", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({
    codexAccounts: [{ id: "legacy-one", email: "One@Example.Invalid", chatgptAccountId: "workspace-shared", isMain: false }],
  }));
  writeFileSync(join(root, "codex-accounts.json"), JSON.stringify({
    "legacy-one": { credential: { accessToken: "old", refreshToken: "old", expiresAt: 1, chatgptAccountId: "workspace-shared" } },
  }));
  applyAccountsToOpenCodex(root, [teamAccounts()[0]]);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const store = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  assert.deepEqual(config.codexAccounts.map((row) => row.id), ["legacy-one"]);
  assert.equal(store["legacy-one"].credential.refreshToken, "refresh-1");
});

test("ambiguous legacy records fail closed", () => {
  const root = seedLegacyPool([
    { id: "legacy-one", email: "one@example.invalid", chatgptAccountId: "workspace-shared" },
    { id: "legacy-two", email: "ONE@EXAMPLE.INVALID", chatgptAccountId: "workspace-shared" },
  ]);
  assert.throws(() => applyAccountsToOpenCodex(root, [teamAccounts()[0]]), /多个匹配的旧 OpenAI 账号/);
});

test("same email in another workspace is not migrated", () => {
  const root = seedLegacyPool([
    { id: "legacy-other", email: "one@example.invalid", chatgptAccountId: "workspace-other" },
  ]);
  applyAccountsToOpenCodex(root, [teamAccounts()[0]]);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 2);
  assert.equal(new Set(config.codexAccounts.map((row) => row.chatgptAccountId)).size, 2);
});

test("two user IDs remain distinct even when workspace and email match", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const first = teamAccounts()[0];
  const second = { ...first, userId: "user-two", accessToken: "access-two", refreshToken: "refresh-two" };
  applyAccountsToOpenCodex(root, [first, second]);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 2);
  assert.equal(new Set(config.codexAccounts.map((row) => row.id)).size, 2);
});

test("a later user ID upgrades its exact email-fallback record", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const withUser = teamAccounts()[0];
  const withoutUser = { ...withUser, userId: undefined };
  applyAccountsToOpenCodex(root, [withoutUser]);
  const beforeId = JSON.parse(readFileSync(join(root, "config.json"), "utf8")).codexAccounts[0].id;
  applyAccountsToOpenCodex(root, [withUser]);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 1);
  assert.equal(config.codexAccounts[0].id, beforeId);
});

test("user-less input does not guess among user-key records", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const withUser = teamAccounts()[0];
  applyAccountsToOpenCodex(root, [withUser]);
  assert.throws(
    () => applyAccountsToOpenCodex(root, [{ ...withUser, userId: undefined }]),
    /缺少 ChatGPT user ID，无法确定要更新的账号/,
  );
});
```

Define this helper immediately above the tests:

```js
function seedLegacyPool(rows) {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({
    codexAccounts: rows.map((row) => ({ ...row, isMain: false })),
  }));
  writeFileSync(join(root, "codex-accounts.json"), JSON.stringify(Object.fromEntries(
    rows.map((row) => [row.id, { credential: {
      accessToken: "legacy-access", refreshToken: "legacy-refresh", expiresAt: 1,
      chatgptAccountId: row.chatgptAccountId,
    } }]),
  )));
  return root;
}
```

- [ ] **Step 2: Run the target tests and confirm failure**

Run:

```bash
node --test test/target.test.mjs
```

Expected: the shared-workspace test FAILS with one pool record instead of five.

- [ ] **Step 3: Replace workspace-only lookup with canonical and constrained lookup**

Import `accountIdentityKey`, `deterministicImporterId`, `normalizeEmail`, and `stableFingerprint` directly from `src/account-identity.mjs`. Change OpenAI lookup to receive both config and store:

```js
function credentialKind(store, id) {
  return store?.[id]?.credential?.authMode === "agentIdentity" ? "codex-agent-identity" : "codex-oauth";
}

function isCurrentImporterId(id) {
  return /^import-.+-[0-9a-f]{12}$/.test(String(id || ""));
}

function findCodexId(config, store, account) {
  const rows = (Array.isArray(config.codexAccounts) ? config.codexAccounts : [])
    .filter((row) => row && !row.isMain);
  const deterministic = deterministicImporterId(account);
  if (rows.some((row) => row.id === deterministic)) return deterministic;
  if (account.kind !== "codex-oauth") {
    return rows.find((row) => row.chatgptAccountId === account.accountId)?.id;
  }
  if (account.userId) {
    const emailFallbackId = deterministicImporterId({ ...account, userId: undefined });
    if (rows.some((row) => row.id === emailFallbackId)) return emailFallbackId;
  }
  const identityMatches = rows.filter((row) =>
    credentialKind(store, row.id) === "codex-oauth"
    && row.chatgptAccountId === account.accountId
    && normalizeEmail(row.email) === normalizeEmail(account.email));
  const legacyMatches = identityMatches.filter((row) => !isCurrentImporterId(row.id));
  if (legacyMatches.length > 1) throw new Error("发现多个匹配的旧 OpenAI 账号，已拒绝自动覆盖");
  if (legacyMatches.length === 1) return legacyMatches[0].id;
  if (!account.userId && identityMatches.some((row) => isCurrentImporterId(row.id))) {
    throw new Error("导出缺少 ChatGPT user ID，无法确定要更新的账号");
  }
  return undefined;
}

function uniqueCodexId(config, store, account) {
  return findCodexId(config, store, account) || deterministicImporterId(account);
}
```

Pass `store` into lookup, keep the shared workspace in every `chatgptAccountId`, and do not persist `userId`. Keep non-OpenAI OAuth legacy matching by provider/account ID or normalized email while using the canonical key for new deterministic IDs.

- [ ] **Step 4: Run target and parser tests**

Run:

```bash
node --test test/identity.test.mjs test/parsers.test.mjs test/target.test.mjs
```

Expected: all tests PASS; the Team fixture writes five records, re-import remains five, same-email users remain distinct, and ambiguous user-less input fails closed.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/opencodex-target.mjs test/target.test.mjs
git commit -m "fix: upsert Team accounts by workspace user"
```

### Task 3: CLI Deduplication and Process-Level Regression

**Files:**
- Modify: `bin/ocx-import.mjs:1-109`
- Create: `test/cli.test.mjs`

- [ ] **Step 1: Write failing CLI tests**

Create temporary Sub2API JSON with five users sharing `workspace-shared`, then invoke the CLI with an isolated `OPENCODEX_HOME`:

```js
const result = spawnSync(process.execPath, [cliPath, "--file", exportPath, "--dry-run"], {
  encoding: "utf8",
  env: { ...process.env, OPENCODEX_HOME: targetRoot },
});
assert.equal(result.status, 0);
const report = JSON.parse(result.stdout);
assert.equal(report.imported.length, 5);
assert.equal(report.preview.length, 5);
assert.equal(existsSync(join(targetRoot, "config.json")), false);
```

Add the exact-duplicate and output-safety assertions:

```js
const duplicateReport = runCliWithRows([rows[0], structuredClone(rows[0])], "--dry-run");
assert.equal(duplicateReport.status, 0);
const duplicateJson = JSON.parse(duplicateReport.stdout);
assert.equal(duplicateJson.preview.length, 1);
assert.equal(duplicateJson.imported.length, 1);
for (const privateValue of ["access-user-1", "refresh-user-1", "user-1"]) {
  assert.equal(`${duplicateReport.stdout}\n${duplicateReport.stderr}`.includes(privateValue), false);
}
```

Define the helper as:

```js
function runCliWithRows(rows, ...extraArgs) {
  const work = mkdtempSync(join(tmpdir(), "ocx-import-cli-test-"));
  const exportPath = join(work, "export.json");
  const targetRoot = join(work, "target");
  writeFileSync(exportPath, JSON.stringify({ accounts: rows }));
  return spawnSync(process.execPath, [cliPath, "--file", exportPath, ...extraArgs], {
    encoding: "utf8",
    env: { ...process.env, OPENCODEX_HOME: targetRoot },
  });
}
```

- [ ] **Step 2: Run and confirm the five-user test fails**

Run:

```bash
node --test test/cli.test.mjs
```

Expected: FAIL because current deduplication uses provider plus workspace `accountId` and reports one account.

- [ ] **Step 3: Use the canonical identity helper in the CLI**

Import `accountIdentityKey` and replace the current Map key:

```js
const deduped = [...new Map(accounts.map((account) => [accountIdentityKey(account), account])).values()];
```

Do not change fail-closed directory semantics or error redaction.

- [ ] **Step 4: Run CLI and full unit tests**

Run:

```bash
node --test test/cli.test.mjs
npm test
```

Expected: CLI regression tests and the full suite PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add bin/ocx-import.mjs test/cli.test.mjs
git commit -m "fix: align CLI deduplication with account identity"
```

### Task 4: Safe macOS Import Workflow

**Files:**
- Create: `src/macos-workflow.mjs`
- Create: `bin/ocx-import-macos.mjs`
- Create: `test/macos-workflow.test.mjs`

- [ ] **Step 1: Write failing workflow tests with an injected command runner**

Test file and directory flag selection, dry-run failure stopping all later commands, successful ordering, verify failure, unavailable OpenCodex, stopped proxy, and successful restart. The main success assertion is:

```js
assert.deepEqual(calls.map(({ args }) => args), [
  [cliPath, "--file", inputPath, "--dry-run"],
  [cliPath, "--file", inputPath],
  [cliPath, "--verify"],
  ["health", "--json"],
  ["restart"],
]);
assert.deepEqual(result, {
  imported: 5,
  formats: ["sub2api-openai-oauth"],
  backupPath: "/safe/backup/location",
  verified: true,
  restart: "restarted",
});
```

Use only fake command results. Add a failure result containing a fake input path and identity, and assert the returned display error contains neither value and is at most 500 characters.

- [ ] **Step 2: Run the workflow test and confirm failure**

Run:

```bash
node --test test/macos-workflow.test.mjs
```

Expected: FAIL because the workflow module does not exist.

- [ ] **Step 3: Implement workflow orchestration**

Export `runMacImportWorkflow` and `formatMacResult` from `src/macos-workflow.mjs`. Use `statSync` to require one existing `.json` file or one directory, `spawnSync` with argument arrays and `shell: false`, and parse only JSON CLI output. The sequence must be:

```js
const mode = stat.isDirectory() ? "--dir" : "--file";
const dryRun = runJson(nodePath, [cliPath, mode, inputPath, "--dry-run"]);
const imported = runJson(nodePath, [cliPath, mode, inputPath]);
const verified = runJson(nodePath, [cliPath, "--verify"]);
if (!verified.ok) {
  throw new SafeWorkflowError(
    `导入已写入，但 OpenCodex 验证未通过。备份: ${imported.backupPath || "未生成"}`,
    "VERIFY_FAILED",
  );
}
```

When `opencodexPath` exists, run `["health", "--json"]`; restart only when health exits zero and returns `{ ok: true }`. A restart failure returns `restart: "failed"` while preserving `verified: true`; it must not turn a verified import into a claimed total failure. Ignore raw stdout/stderr on failures and expose a stable error code plus a short Chinese message. Format the success dialog from counts, unique source formats, backup path, verification, and restart status only.

- [ ] **Step 4: Add the production runner bin**

`bin/ocx-import-macos.mjs` must accept exactly `--input`, `--cli`, and optional `--opencodex`, call the workflow with `process.execPath`, print only `formatMacResult(result)`, and print only the safe workflow message on failure. Unknown arguments and missing values exit `2`; import failures exit `1`.

- [ ] **Step 5: Run workflow tests and syntax checks**

Run:

```bash
node --test test/macos-workflow.test.mjs
node --check src/macos-workflow.mjs
node --check bin/ocx-import-macos.mjs
```

Expected: all commands PASS.

- [ ] **Step 6: Commit Task 4**

```bash
git add src/macos-workflow.mjs bin/ocx-import-macos.mjs test/macos-workflow.test.mjs
git commit -m "feat: add guarded macOS import workflow"
```

### Task 5: Finder Application and User-Local Installer

**Files:**
- Create: `assets/OpenCodex Account Importer.applescript`
- Create: `src/macos-installer.mjs`
- Create: `bin/ocx-import-install-macos.mjs`
- Create: `test/macos-installer.test.mjs`
- Create: `scripts/smoke-macos-app.mjs`
- Modify: `package.json`
- Modify: `scripts/smoke-package.mjs`

- [ ] **Step 1: Write failing installer tests**

Test that non-macOS platforms throw `MACOS_REQUIRED`, that rendered AppleScript uses absolute embedded executable paths, and that quotes/backslashes in paths are escaped. On macOS, compile a temporary app and assert `Contents/MacOS/applet` exists. Also inspect the rendered script for both handlers:

```js
assert.match(script, /on run/);
assert.match(script, /choose file/);
assert.match(script, /choose folder/);
assert.match(script, /on open droppedItems/);
assert.match(script, /quoted form of inputPath/);
```

- [ ] **Step 2: Run and confirm installer tests fail**

Run:

```bash
node --test test/macos-installer.test.mjs
```

Expected: FAIL because installer and template files do not exist.

- [ ] **Step 3: Add the AppleScript template**

Use this template shape; `renderAppleScript` replaces the four `__...__` string values with escaped absolute paths before compilation:

```applescript
property nodePath : "__NODE_PATH__"
property runnerPath : "__RUNNER_PATH__"
property cliPath : "__CLI_PATH__"
property opencodexPath : "__OPENCODEX_PATH__"

on run
  set choice to choose from list {"选择 JSON 文件", "选择文件夹"} with prompt "选择导入来源" default items {"选择 JSON 文件"}
  if choice is false then return
  if item 1 of choice is "选择 JSON 文件" then
    set selectedItem to choose file of type {"public.json"} with prompt "选择账号导出 JSON"
  else
    set selectedItem to choose folder with prompt "选择包含账号 JSON 的文件夹"
  end if
  my runImport(selectedItem)
end run

on open droppedItems
  if (count of droppedItems) is not 1 then
    display alert "一次只能导入一个文件或文件夹" as critical
    return
  end if
  my runImport(item 1 of droppedItems)
end open

on runImport(inputAlias)
  set inputPath to POSIX path of inputAlias
  set commandText to quoted form of nodePath & " " & quoted form of runnerPath & " --input " & quoted form of inputPath & " --cli " & quoted form of cliPath
  if opencodexPath is not "" then set commandText to commandText & " --opencodex " & quoted form of opencodexPath
  try
    set safeSummary to do shell script commandText
    display dialog safeSummary with title "OpenCodex Account Importer" buttons {"完成"} default button "完成"
  on error safeMessage number errorNumber
    display alert "导入未完成" message safeMessage as critical
  end try
end runImport
```

The application does not write logs and the runner guarantees that `safeMessage` does not contain input paths or identities.

- [ ] **Step 4: Implement atomic user-local installation**

`src/macos-installer.mjs` must:

```js
const supportRoot = join(home, "Library", "Application Support", "OpenCodex Account Importer");
const appPath = join(home, "Applications", "OpenCodex Account Importer.app");
```

Copy only `package.json`, `bin/ocx-import.mjs`, `bin/ocx-import-macos.mjs`, and `src/` into a temporary runtime sibling directory with mode `0700`. Resolve `process.execPath`, resolve `opencodex` during terminal installation when available, render the AppleScript, compile a temporary `.app` with `/usr/bin/osacompile`, then rename temporary runtime/app into place. On failure, leave the previous installed runtime/app intact and clean temporary paths. Never request `sudo`.

- [ ] **Step 5: Add the installer entry point and package bins**

Add:

```json
"bin": {
  "ocx-import": "bin/ocx-import.mjs",
  "ocx-import-install-macos": "bin/ocx-import-install-macos.mjs"
}
```

The installer bin accepts `--help` without installing, otherwise calls the module and prints only the installed application path and next action. Include `assets/` and both new bins in `files`, add all new `.mjs` files to `check:syntax`, and update package smoke to run both bins with `--help` without installing into the real home directory.

Create `scripts/smoke-macos-app.mjs` so it writes a placeholder CPA export and isolated `OPENCODEX_HOME` under a temporary directory, invokes either the repository runtime or `OCX_IMPORT_RUNTIME_ROOT`, omits `--opencodex` to prevent restart, asserts the safe success summary, and deletes the temporary directory in `finally`. Add `"check:macos-app": "node scripts/smoke-macos-app.mjs"` to package scripts.

The smoke script uses this execution core:

```js
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const runtimeRoot = process.env.OCX_IMPORT_RUNTIME_ROOT || repositoryRoot;
const work = await mkdtemp(join(tmpdir(), "ocx-import-macos-smoke-"));
try {
  const inputPath = join(work, "account.json");
  const targetRoot = join(work, "opencodex");
  const payload = Buffer.from(JSON.stringify({ exp: 2000000000 })).toString("base64url");
  await writeFile(inputPath, JSON.stringify({
    type: "codex", account_id: "workspace-smoke", email: "smoke@example.invalid",
    access_token: `header.${payload}.signature`, refresh_token: "refresh-placeholder",
  }));
  const result = spawnSync(process.execPath, [
    join(runtimeRoot, "bin", "ocx-import-macos.mjs"),
    "--input", inputPath,
    "--cli", join(runtimeRoot, "bin", "ocx-import.mjs"),
  ], { encoding: "utf8", env: { ...process.env, OPENCODEX_HOME: targetRoot } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /导入账号: 1/);
  assert.equal(result.stdout.includes("smoke@example.invalid"), false);
} finally {
  await rm(work, { recursive: true, force: true });
}
```

- [ ] **Step 6: Run installer, package, and full tests**

Run:

```bash
node --test test/macos-installer.test.mjs test/macos-workflow.test.mjs
npm run check
npm run check:macos-app
npm run check:package
npm pack --dry-run
```

Expected: all tests/checks PASS; package listing contains the installer, workflow runner, identity module, and AppleScript template, and contains no local exports.

- [ ] **Step 7: Commit Task 5**

```bash
git add assets src/macos-installer.mjs bin/ocx-import-install-macos.mjs test/macos-installer.test.mjs package.json package-lock.json scripts/smoke-package.mjs scripts/smoke-macos-app.mjs
git commit -m "feat: add macOS one-click importer app"
```

### Task 6: Public Documentation and Version 0.3.0

**Files:**
- Modify: `README.md`
- Modify: `docs/FORMATS.md`
- Modify: `CHANGELOG.md`
- Modify: `RELEASING.md`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `docs/superpowers/specs/2026-07-23-team-account-identity-and-macos-importer-design.md`

- [ ] **Step 1: Add the beginner macOS installation command**

Place this near the top of README installation:

```bash
npx --yes --package=github:feiyulc/opencodex-account-importer ocx-import-install-macos
```

Explain that users then open `~/Applications/OpenCodex Account Importer.app`, choose or drag one supported JSON/file folder, and the app automatically performs dry-run, formal import, verify, and restart when the proxy is running. State explicitly that “supported JSON” means CPA, Cockpit Tools, Sub2API, or Antigravity Tools, not arbitrary JSON.

- [ ] **Step 2: Update the Codex/Claude one-message instruction**

Keep the existing formal-import requirement and add: restart only when `opencodex health --json` reports a running proxy; do not stop after preview; never print identities or tokens. Add a separate one-message request that asks the agent to install the local macOS application with `ocx-import-install-macos`, not merely preview an export.

- [ ] **Step 3: Document Team/K12 identity semantics and release notes**

In `docs/FORMATS.md`, add `chatgpt_user_id` as an optional explicit field for CPA/Cockpit/Sub2API and explain that the importer uses workspace + user ID, then workspace + normalized email. State that token `sub` and `chatgpt_account_user_id` are not used as person identity. Add `0.3.0 - 2026-07-24` to the changelog with the identity fix and macOS app. Update the release checklist with the macOS compile/workflow smoke commands and mark the approved design status as implementation in progress.

- [ ] **Step 4: Bump version and audit the public page**

Run:

```bash
npm version 0.3.0 --no-git-tag-version
rg -n -i "test field|fixture|TBD|TODO|wiki_89|c00437|eyJ|rt\.1\." README.md docs/FORMATS.md CHANGELOG.md RELEASING.md package.json
```

Expected: version files show `0.3.0`; no test-only labels, real credential/identity fragments, or unfinished copy appear on the public overview and format pages.

- [ ] **Step 5: Run documentation/package checks and commit**

```bash
npm run check
npm run check:package
npm pack --dry-run
git diff --check
git add README.md docs CHANGELOG.md RELEASING.md package.json package-lock.json
git commit -m "docs: publish Team account and macOS import workflow"
```

Expected: checks PASS and the commit contains no credential exports or generated `.app` bundle.

### Task 7: Local Application Installation and Placeholder Smoke Test

**Files:**
- No repository source changes expected.
- Install target: `~/Applications/OpenCodex Account Importer.app`
- Runtime target: `~/Library/Application Support/OpenCodex Account Importer`

- [ ] **Step 1: Install the app from the checked-out source**

Run:

```bash
node bin/ocx-import-install-macos.mjs
```

Expected: installer reports the app path only; both app and user-local runtime exist; no administrator prompt appears.

- [ ] **Step 2: Verify the installed bundle and runtime without opening user data**

Run:

```bash
test -x "$HOME/Applications/OpenCodex Account Importer.app/Contents/MacOS/applet"
test -f "$HOME/Library/Application Support/OpenCodex Account Importer/runtime/bin/ocx-import.mjs"
codesign --verify --deep --strict "$HOME/Applications/OpenCodex Account Importer.app"
```

Expected: file checks and ad-hoc AppleScript bundle verification PASS.

- [ ] **Step 3: Run the installed workflow against a placeholder export and isolated target**

Run the checked-in smoke script against the installed runtime. Do not launch Finder against the real `~/.opencodex` during this test:

```bash
OCX_IMPORT_RUNTIME_ROOT="$HOME/Library/Application Support/OpenCodex Account Importer/runtime" npm run check:macos-app
```

Expected: dry-run, formal import, and verify succeed in the temporary target; restart is disabled for the smoke invocation; output contains counts and format only.

### Task 8: Real Five-Account Import and OpenCodex Reload

**Files:**
- Secret input: the user-provided `sub2api-20260723151902-plus.json` outside the repository.
- Target: `~/.opencodex` with automatic timestamped backup.

- [ ] **Step 1: Run a count-only dry-run through the updated CLI**

Use a small `node -e` wrapper around `spawnSync` to parse CLI JSON and print only `{ ok, importedCount, formatCounts, errorCount }`. Do not print preview rows, email, account IDs, user IDs, tokens, or the source JSON.

Expected: `ok: true`, `importedCount: 5`, one Sub2API OpenAI source format, and zero errors. If the count is not five, stop without writing.

- [ ] **Step 2: Formally import and record only safe verification facts**

Run the same CLI command without `--dry-run` through a count-only wrapper. Print only imported count, whether a backup was created, and the backup directory basename.

Expected: five imported/updated accounts and a new `ocx-import-*` backup under `~/.opencodex/backups`.

- [ ] **Step 3: Verify all five source identities map to distinct target records**

Use an in-memory Node check that reads the source and target, compares normalized identities without printing them, and outputs only `{ sourceUsers: 5, matchedTargetRecords: 5, distinctRecordIds: 5, sharedWorkspacePreserved: true }`.

Expected: every boolean/count matches exactly; otherwise restore from the new backup before continuing.

If this check fails, restore the two OpenAI files from the backup before restarting OpenCodex:

```bash
opencodex stop
cp "$BACKUP_PATH/config.json" "$HOME/.opencodex/config.json"
cp "$BACKUP_PATH/codex-accounts.json" "$HOME/.opencodex/codex-accounts.json"
chmod 600 "$HOME/.opencodex/config.json" "$HOME/.opencodex/codex-accounts.json"
opencodex ensure
```

- [ ] **Step 4: Verify and restart the running proxy**

Run `ocx-import --verify`, then `opencodex health --json`. Only if both succeed, run `opencodex restart`, wait for command completion, and run health again.

Expected: OpenCodex verification is `ok`, the proxy restarts, and post-restart health returns `{ ok: true }` without exposing account details.

### Task 9: Final Quality Gate and GitHub Update

**Files:**
- No new files expected; fix only failures attributable to this release.

- [ ] **Step 1: Run the complete local quality gate**

```bash
npm run check
npm run check:package
npm pack --dry-run
git diff --check
git status --short
```

Expected: all checks PASS; worktree is clean; package contains only intended source/docs/assets.

- [ ] **Step 2: Run credential and repository-history checks**

```bash
npm run check:secrets
if git log --all -p --no-ext-diff -- . ':!docs/superpowers/plans/*' | rg -q 'rt\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{20,}'; then
  echo "Potential credential pattern found in git history" >&2
  exit 1
fi
```

Expected: zero findings. The history command prints only a generic failure and never prints matching credential text.

- [ ] **Step 3: Push main when GitHub connectivity is available**

```bash
git push origin main
```

Expected: `origin/main` advances through the `0.3.0` documentation commit; no force push.

- [ ] **Step 4: Verify GitHub CI and CodeQL**

Resolve and watch the runs for the exact pushed commit:

```bash
HEAD_SHA=$(git rev-parse HEAD)
CI_RUN=$(gh run list --repo feiyulc/opencodex-account-importer --workflow ci.yml --commit "$HEAD_SHA" --limit 1 --json databaseId --jq '.[0].databaseId')
CODEQL_RUN=$(gh run list --repo feiyulc/opencodex-account-importer --workflow codeql.yml --commit "$HEAD_SHA" --limit 1 --json databaseId --jq '.[0].databaseId')
test -n "$CI_RUN" && test -n "$CODEQL_RUN"
gh run watch "$CI_RUN" --repo feiyulc/opencodex-account-importer --exit-status
gh run watch "$CODEQL_RUN" --repo feiyulc/opencodex-account-importer --exit-status
```

Expected: Node 20/22 jobs on Linux/macOS/Windows and CodeQL all complete successfully. Do not create a tag, GitHub Release, or npm publication without separate explicit authorization.
