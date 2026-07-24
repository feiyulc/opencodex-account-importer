import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { detectAndParse } from "../src/parsers.mjs";
import { applyAccountsToOpenCodex, verifyOpenCodex } from "../src/opencodex-target.mjs";

const fixtureRoot = fileURLToPath(new URL("./fixtures/opencodex-2.7.35", import.meta.url));

const oauth = {
  provider: "openai", kind: "codex-oauth", sourceFormat: "cliproxyapi-codex", accountId: "acct-target", email: "target@example.com",
  accessToken: "access-placeholder", refreshToken: "refresh-placeholder", expiresAt: 2000000000000,
};

test("CPA OAuth is written to Codex pool and verifies without exposing token in preview", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const result = applyAccountsToOpenCodex(root, [oauth], { dryRun: true });
  assert.equal(result.backupPath, null);
  assert.equal(readFileSafe(join(root, "config.json")), "");

  const applied = applyAccountsToOpenCodex(root, [oauth]);
  assert.ok(applied.backupPath);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const store = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  const id = config.codexAccounts[0].id;
  assert.equal(store[id].credential.refreshToken, "refresh-placeholder");
  assert.equal(verifyOpenCodex(root).ok, true);
  assert.equal(JSON.stringify(result).includes("access-placeholder"), false);
});

test("Cockpit Tools Codex account is written to OpenCodex pool", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const [account] = detectAndParse([{
    type: "codex",
    account_id: "cockpit-target",
    email: "cockpit-target@example.com",
    access_token: "header.eyJleHAiOjIwMDAwMDAwMDB9.signature",
    refresh_token: "cockpit-refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }], "cockpit.json");
  const result = applyAccountsToOpenCodex(root, [account]);
  assert.equal(result.imported.length, 1);
  assert.equal(verifyOpenCodex(root).ok, true);
});

test("refresh-only Antigravity account is retained in OAuth pool", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  applyAccountsToOpenCodex(root, [{
    provider: "google-antigravity", kind: "oauth", sourceFormat: "antigravity-tools", email: "google@example.com",
    refreshToken: "google-refresh", accessToken: "", expiresAt: 0,
  }]);
  const auth = JSON.parse(readFileSync(join(root, "auth.json"), "utf8"));
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(auth["google-antigravity"].accounts[0].credential.refresh, "google-refresh");
  assert.equal(auth["google-antigravity"].accounts[0].credential.access, "");
  assert.equal(config.providers["google-antigravity"].adapter, "google");
  assert.equal(config.providers["google-antigravity"].authMode, "oauth");
  assert.equal(verifyOpenCodex(root).ok, true);
});

test("unsupported provider is skipped without returning credentials", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const result = applyAccountsToOpenCodex(root, [{
    provider: "unsupported", kind: "oauth", sourceFormat: "fixture", email: "x@example.com", accountId: "x",
    accessToken: "access-secret-placeholder", refreshToken: "refresh-secret-placeholder", expiresAt: 1,
  }], { dryRun: true });
  assert.equal(result.skipped[0].reason, "目标不支持的 provider");
  assert.equal(JSON.stringify(result).includes("access-secret-placeholder"), false);
  assert.equal(JSON.stringify(result).includes("refresh-secret-placeholder"), false);
});

test("no-activate preserves the existing active OAuth account", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const base = { provider: "xai", kind: "oauth", sourceFormat: "fixture", refreshToken: "refresh-a", accessToken: "access-a", expiresAt: 1 };
  applyAccountsToOpenCodex(root, [{ ...base, email: "a@example.com", accountId: "a" }]);
  const first = JSON.parse(readFileSync(join(root, "auth.json"), "utf8"))["xai"].activeAccountId;
  applyAccountsToOpenCodex(root, [{ ...base, email: "b@example.com", accountId: "b", refreshToken: "refresh-b", accessToken: "access-b" }], { activate: false });
  const auth = JSON.parse(readFileSync(join(root, "auth.json"), "utf8"));
  assert.equal(auth.xai.activeAccountId, first);
  assert.equal(auth.xai.accounts.length, 2);
});

test("re-import refresh token refreshes fingerprint and clears old validation", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  const account = { provider: "openai", kind: "codex-oauth", sourceFormat: "fixture", email: "gpt@example.com", accountId: "acct", accessToken: "access-a", refreshToken: "refresh-a", expiresAt: 2000000000000 };
  applyAccountsToOpenCodex(root, [account]);
  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const id = config.codexAccounts[0].id;
  const storePath = join(root, "codex-accounts.json");
  const first = JSON.parse(readFileSync(storePath, "utf8"));
  first[id].lastCodexValidatedAt = 123;
  first[id].lastCodexValidationStatus = "ok";
  first[id].refreshGrantFingerprint = "old-fingerprint";
  writeFileSync(storePath, `${JSON.stringify(first)}\n`);
  applyAccountsToOpenCodex(root, [{ ...account, accessToken: "access-b", refreshToken: "refresh-b" }]);
  const second = JSON.parse(readFileSync(storePath, "utf8"))[id];
  assert.equal(second.refreshGrantFingerprint, createHash("sha256").update("codex-refresh-grant:refresh-b").digest("hex"));
  assert.equal(second.lastCodexValidatedAt, undefined);
  assert.equal(second.lastCodexValidationStatus, undefined);
});

test("five Team users sharing one workspace create five pool records", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  const accounts = Array.from({ length: 5 }, (_, index) => ({
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "sub2api-openai-oauth",
    accountId: "workspace-shared",
    userId: `user-${index + 1}`,
    email: `user-${index + 1}@example.invalid`,
    accessToken: `access-${index + 1}-placeholder`,
    refreshToken: `refresh-${index + 1}-placeholder`,
    expiresAt: 2000000000000,
  }));

  applyAccountsToOpenCodex(root, accounts);

  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const store = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 5);
  assert.equal(new Set(config.codexAccounts.map((row) => row.id)).size, 5);
  assert.equal(Object.keys(store).length, 5);
  assert.equal(config.codexAccounts.every((row) => row.chatgptAccountId === "workspace-shared"), true);
  assert.equal(verifyOpenCodex(root).accountCount, 5);
});

test("re-importing one Team user updates only its deterministic record", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  const first = {
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "fixture",
    accountId: "workspace-shared",
    userId: "user-one",
    email: "one@example.invalid",
    accessToken: "access-one-placeholder",
    refreshToken: "refresh-one-placeholder",
    expiresAt: 2000000000000,
  };
  applyAccountsToOpenCodex(root, [first]);
  const firstConfig = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const id = firstConfig.codexAccounts[0].id;

  applyAccountsToOpenCodex(root, [{
    ...first,
    email: "renamed@example.invalid",
    accessToken: "access-two-placeholder",
    refreshToken: "refresh-two-placeholder",
  }]);

  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const store = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 1);
  assert.equal(config.codexAccounts[0].id, id);
  assert.equal(config.codexAccounts[0].email, "renamed@example.invalid");
  assert.equal(store[id].credential.refreshToken, "refresh-two-placeholder");
  assert.equal(store[id].generation, 1);
});

test("two user IDs remain distinct even with the same workspace and email", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  const base = {
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "fixture",
    accountId: "workspace-shared",
    email: "shared@example.invalid",
    expiresAt: 2000000000000,
  };

  applyAccountsToOpenCodex(root, [
    { ...base, userId: "user-one", accessToken: "access-one", refreshToken: "refresh-one" },
    { ...base, userId: "user-two", accessToken: "access-two", refreshToken: "refresh-two" },
  ]);

  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 2);
  assert.equal(new Set(config.codexAccounts.map((row) => row.id)).size, 2);
});

test("a later user ID migrates the exact email-fallback record without renaming it", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  const base = {
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "fixture",
    accountId: "workspace-shared",
    email: "one@example.invalid",
    accessToken: "access-one",
    refreshToken: "refresh-one",
    expiresAt: 2000000000000,
  };
  applyAccountsToOpenCodex(root, [base]);
  const before = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const legacyId = before.codexAccounts[0].id;

  applyAccountsToOpenCodex(root, [{
    ...base,
    userId: "user-one",
    accessToken: "access-two",
    refreshToken: "refresh-two",
  }]);

  const after = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  assert.equal(after.codexAccounts.length, 1);
  assert.equal(after.codexAccounts[0].id, legacyId);
});

test("a user-less export cannot overwrite an existing user-key record", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  const account = {
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "fixture",
    accountId: "workspace-shared",
    userId: "user-one",
    email: "one@example.invalid",
    accessToken: "access-one",
    refreshToken: "refresh-one",
    expiresAt: 2000000000000,
  };
  applyAccountsToOpenCodex(root, [account]);

  assert.throws(
    () => applyAccountsToOpenCodex(root, [{ ...account, userId: undefined }]),
    { code: "AMBIGUOUS_CODEX_ACCOUNT_IDENTITY" },
  );
});

test("an exact legacy workspace and email record is updated in place", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-team-"));
  writeFileSync(join(root, "config.json"), `${JSON.stringify({
    codexAccounts: [{
      id: "legacy-record",
      email: "one@example.invalid",
      chatgptAccountId: "workspace-shared",
      isMain: false,
    }],
  })}\n`);
  writeFileSync(join(root, "codex-accounts.json"), `${JSON.stringify({
    "legacy-record": {
      generation: 0,
      credential: {
        accessToken: "access-old",
        refreshToken: "refresh-old",
        expiresAt: 1,
        chatgptAccountId: "workspace-shared",
      },
    },
  })}\n`);

  applyAccountsToOpenCodex(root, [{
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat: "fixture",
    accountId: "workspace-shared",
    userId: "user-one",
    email: "one@example.invalid",
    accessToken: "access-new",
    refreshToken: "refresh-new",
    expiresAt: 2000000000000,
  }]);

  const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  const store = JSON.parse(readFileSync(join(root, "codex-accounts.json"), "utf8"));
  assert.equal(config.codexAccounts.length, 1);
  assert.equal(config.codexAccounts[0].id, "legacy-record");
  assert.equal(store["legacy-record"].credential.refreshToken, "refresh-new");
});

test("verify fails when the target has no OpenCodex files", () => {
  const root = mkdtempSync(join(tmpdir(), "ocx-import-test-"));
  assert.equal(verifyOpenCodex(root).ok, false);
});

test("current OpenCodex 2.7.35 fixture is consumable by verify", () => {
  const report = verifyOpenCodex(fixtureRoot);
  assert.equal(report.ok, true);
  assert.equal(report.accountCount, 1);
});

function readFileSafe(path) {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}
