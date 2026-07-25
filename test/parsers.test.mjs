import test from "node:test";
import assert from "node:assert/strict";
import { detectAndParse, parseCpaCodexAuthFile, parseCockpitTools, parseSub2ApiExport, redactAccount } from "../src/parsers.mjs";

function jwt(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(payload)}.signature`;
}

test("严格识别 CPA Codex 单文件并读取 access JWT exp", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex",
    account_id: "acct-1",
    chatgpt_account_id: "acct-1",
    email: "User@example.com",
    access_token: jwt({ exp: 2000000000 }),
    refresh_token: "refresh-placeholder",
    id_token: "id-placeholder",
  }, "fixture.json");
  assert.equal(account.sourceFormat, "cliproxyapi-codex");
  assert.equal(account.accountId, "acct-1");
  assert.equal(account.email, "user@example.com");
  assert.equal(account.expiresAt, 2000000000000);
  assert.equal(account.expiresAtSource, "access_token.jwt.exp.unverified");
});

test("CPA account_id 与 chatgpt_account_id 不一致时拒绝", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex", account_id: "a", chatgpt_account_id: "b", email: "a@example.com", access_token: "a.b.c", refresh_token: "r",
  }), { code: "IDENTITY_MISMATCH" });
});

test("CPA 缺少顶层 account_id 时从一致的令牌 claim 派生", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex",
    email: "derived@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { chatgpt_account_id: "acct-derived" },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: "acct-derived" },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }, "cpa-with-token-identity.json");

  assert.equal(account.accountId, "acct-derived");
  assert.equal(account.sourceFormat, "cliproxyapi-codex");
});

test("CPA 新版令牌从一致的 poid 和默认 organization 派生身份", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex",
    email: "modern@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": {
        poid: "org-modern",
        user_id: "user-modern",
      },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": {
        organizations: [{ id: "org-modern", is_default: true }],
        user_id: "user-modern",
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }, "modern-cpa.json");

  assert.equal(account.accountId, "org-modern");
  assert.equal(account.userId, "user-modern");
});

test("CPA 新版令牌只有单边组织证据时拒绝派生", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex",
    email: "one-sided@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-one-sided" },
    }),
    id_token: jwt({ "https://api.openai.com/auth": {} }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }), { code: "MISSING_FIELD" });
});

test("CPA 新版令牌没有默认 organization 标记时拒绝派生", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex",
    email: "no-default@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-no-default" },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": {
        organizations: [{ id: "org-no-default", is_default: false }],
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }), { code: "MISSING_FIELD" });
});

test("CPA 新版令牌存在冲突的默认 organization 时拒绝派生", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex",
    email: "conflicting-defaults@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-a" },
    }),
    id_token: jwt({
      organizations: [{ id: "org-b", is_default: true }],
      "https://api.openai.com/auth": {
        organizations: [
          { id: "org-a", is_default: true },
          { id: "org-b", is_default: true },
        ],
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }), { code: "TOKEN_IDENTITY_MISMATCH" });
});

test("CPA 新版令牌存在多个相同默认 organization 时也拒绝派生", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex",
    email: "duplicate-defaults@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-a" },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": {
        organizations: [
          { id: "org-a", is_default: true },
          { id: "org-a", is_default: true },
        ],
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }), { code: "TOKEN_IDENTITY_MISMATCH" });
});

test("CPA 新版令牌的默认 organization 条目缺少 ID 时拒绝派生", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex",
    email: "invalid-default@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-a" },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": {
        organizations: [
          { is_default: true },
          { id: "org-a", is_default: true },
        ],
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }), { code: "TOKEN_IDENTITY_MISMATCH" });
});

test("非 codex type 不会被当作 CPA", () => {
  assert.throws(() => parseCpaCodexAuthFile({ type: "openai", account_id: "a", access_token: "a.b.c", refresh_token: "r" }), { code: "NOT_CPA_CODEX" });
  assert.throws(() => parseCpaCodexAuthFile({ type: "Codex", account_id: "a", access_token: "a.b.c", refresh_token: "r" }), { code: "NOT_CPA_CODEX" });
});

test("Cockpit Tools Codex 根数组独立识别", () => {
  const [account] = parseCockpitTools([{
    type: "codex",
    account_id: "cockpit-acct-1",
    email: "cockpit@example.com",
    access_token: jwt({ exp: 2000000000, chatgpt_account_id: "cockpit-acct-1" }),
    id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "cockpit-acct-1" } }),
    refresh_token: "cockpit-refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }], "cockpit.json");
  assert.equal(account.sourceFormat, "cockpit-tools-codex");
  assert.equal(account.accountId, "cockpit-acct-1");
  assert.equal(account.expiresAtSource, "cpa.expired");
});

test("Cockpit Tools 不继承 CPA 的 poid organization fallback", () => {
  assert.throws(() => parseCockpitTools([{
    type: "codex",
    email: "cockpit-modern@example.invalid",
    access_token: jwt({
      exp: 2000000000,
      "https://api.openai.com/auth": { poid: "org-cockpit" },
    }),
    id_token: jwt({
      "https://api.openai.com/auth": {
        organizations: [{ id: "org-cockpit", is_default: true }],
      },
    }),
    refresh_token: "refresh-placeholder",
    expired: "2030-01-01T00:00:00.000Z",
  }]), { code: "MISSING_FIELD" });
});

test("Cockpit Tools 混合数组 fail closed，CPA accounts 包装也拒绝", () => {
  const row = { type: "codex", account_id: "acct-1", email: "a@example.com", access_token: jwt({ exp: 2000000000 }), refresh_token: "r" };
  assert.throws(() => detectAndParse([row, { email: "google@example.com", refresh_token: "google-refresh" }]), { code: "INVALID_CODEX_SHAPE" });
  assert.throws(() => detectAndParse({ accounts: [row] }), { code: "INVALID_CODEX_SHAPE" });
  assert.throws(() => detectAndParse([{ ...row, type: "Codex" }]), { code: "INVALID_CODEX_SHAPE" });
});

test("CPA 只有顶层 chatgpt_account_id 时拒绝猜测", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex", chatgpt_account_id: "acct-1", email: "a@example.com", access_token: jwt({ exp: 2000000000 }), refresh_token: "r",
  }), { code: "MISSING_FIELD" });
});

test("CPA expired 优先于 access JWT exp", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex", account_id: "acct-1", email: "a@example.com", access_token: jwt({ exp: 2000000000 }), refresh_token: "r", expired: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(account.expiresAt, Date.parse("2030-01-01T00:00:00.000Z"));
  assert.equal(account.expiresAtSource, "cpa.expired");
});

test("CPA 无 expired 且 access JWT 无 exp 时拒绝", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex", account_id: "acct-1", email: "a@example.com", access_token: "opaque-access-token", refresh_token: "r",
  }), { code: "MISSING_EXPIRY" });
});

test("CPA 缺少顶层 email 时拒绝猜测", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex", account_id: "acct-1", access_token: jwt({ exp: 2000000000, email: "claim@example.com" }), refresh_token: "r",
  }), { code: "MISSING_FIELD" });
});

test("CPA 令牌 claim 与 account_id 冲突时拒绝", () => {
  assert.throws(() => parseCpaCodexAuthFile({
    type: "codex", account_id: "acct-1", email: "a@example.com", access_token: jwt({ exp: 2000000000, chatgpt_account_id: "acct-other" }), refresh_token: "r",
  }), { code: "TOKEN_IDENTITY_MISMATCH" });
});

test("Sub2API envelope 支持 GPT OAuth，不要求 CPA 顶层 type", () => {
  const [account] = parseSub2ApiExport({ accounts: [{ platform: "openai", email: "gpt@example.com", credentials: {
    access_token: jwt({ exp: 2000000000, chatgpt_account_id: "acct-2" }), refresh_token: "refresh-placeholder", chatgpt_account_id: "acct-2",
  } }] }, "sub2api.json");
  assert.equal(account.sourceFormat, "sub2api-openai-oauth");
  assert.equal(account.accountId, "acct-2");
});

test("Sub2API 不继承 CPA 的 poid organization fallback", () => {
  assert.throws(() => parseSub2ApiExport({ accounts: [{
    platform: "openai",
    credentials: {
      access_token: jwt({
        exp: 2000000000,
        "https://api.openai.com/auth": { poid: "org-sub2api" },
      }),
      id_token: jwt({
        "https://api.openai.com/auth": {
          organizations: [{ id: "org-sub2api", is_default: true }],
        },
      }),
      refresh_token: "refresh-placeholder",
      email: "sub2api@example.invalid",
    },
  }] }), { code: "MISSING_ACCOUNT_ID" });
});

test("Sub2API access-only OpenAI OAuth remains importable until its access token expires", () => {
  const [account] = parseSub2ApiExport({ accounts: [{
      platform: "openai",
      type: "oauth",
      credentials: {
        access_token: jwt({ exp: 2000000000, chatgpt_account_id: "acct-access-only" }),
        chatgpt_account_id: "acct-access-only",
        chatgpt_user_id: "user-access-only",
        email: "access-only@example.invalid",
      },
    }] });

  assert.equal(account.refreshToken, "");
  assert.equal(account.refreshable, false);
  assert.equal(account.expiresAt, 2000000000000);
});

test("Sub2API access-only OpenAI OAuth rejects a token without a JWT expiry", () => {
  assert.throws(() => parseSub2ApiExport({ accounts: [{
    platform: "openai",
    type: "oauth",
    credentials: {
      access_token: "opaque-access-token",
      chatgpt_account_id: "acct-access-only",
      email: "access-only@example.invalid",
    },
  }] }), { code: "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRY_REQUIRED" });
});

test("Sub2API access-only OpenAI OAuth rejects an expired access token", () => {
  assert.throws(() => parseSub2ApiExport({ accounts: [{
    platform: "openai",
    type: "oauth",
    credentials: {
      access_token: jwt({ exp: 1, chatgpt_account_id: "acct-access-only" }),
      chatgpt_account_id: "acct-access-only",
      email: "access-only@example.invalid",
    },
  }] }), { code: "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRED" });
});

test("Sub2API OpenAI OAuth reads explicit chatgpt_user_id", () => {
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
    access_token: jwt({
      exp: 2000000000,
      chatgpt_account_id: "workspace-shared",
      chatgpt_user_id: "user-two",
    }),
    refresh_token: "refresh-placeholder",
    chatgpt_account_id: "workspace-shared",
    chatgpt_user_id: "user-one",
    email: "one@example.invalid",
  } }] }), { code: "USER_IDENTITY_MISMATCH" });
});

test("CPA reads top-level chatgpt_user_id", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex",
    account_id: "workspace-shared",
    chatgpt_user_id: "user-one",
    email: "one@example.invalid",
    access_token: jwt({ exp: 2000000000 }),
    refresh_token: "refresh-placeholder",
  });

  assert.equal(account.userId, "user-one");
});

test("Cockpit reads namespaced token chatgpt_user_id without exposing identity", () => {
  const [account] = parseCockpitTools([{
    type: "codex",
    account_id: "workspace-shared",
    email: "one@example.invalid",
    access_token: jwt({ exp: 2000000000 }),
    id_token: jwt({ "https://api.openai.com/auth": { chatgpt_user_id: "user-one" } }),
    refresh_token: "refresh-placeholder",
  }]);

  assert.equal(account.userId, "user-one");
  const publicResult = JSON.stringify(redactAccount(account));
  for (const identity of ["user-one", "workspace-shared", "one@example.invalid"]) {
    assert.equal(publicResult.includes(identity), false);
  }
});

test("OpenAI OAuth without a user claim uses normalized email identity", () => {
  const account = parseCpaCodexAuthFile({
    type: "codex",
    account_id: "workspace-shared",
    email: "One@Example.Invalid",
    access_token: jwt({ exp: 2000000000 }),
    refresh_token: "refresh-placeholder",
  });

  assert.equal(account.userId, undefined);
  assert.equal(account.email, "one@example.invalid");
});

test("Sub2API rejects a workspace ID that conflicts with token claims", () => {
  assert.throws(
    () => parseSub2ApiExport({ accounts: [{
      platform: "openai",
      credentials: {
        chatgpt_account_id: "workspace-declared",
        email: "one@example.invalid",
        access_token: jwt({
          exp: 2000000000,
          "https://api.openai.com/auth": { chatgpt_account_id: "workspace-token" },
        }),
        refresh_token: "refresh-placeholder",
      },
    }] }),
    { code: "TOKEN_IDENTITY_MISMATCH" },
  );
});

test("Sub2API xAI OAuth 缺少身份时拒绝追加不可去重账号", () => {
  assert.throws(() => parseSub2ApiExport({ accounts: [{ platform: "grok", credentials: {
    access_token: "access-placeholder", refresh_token: "refresh-placeholder",
  } }] }), { code: "MISSING_IDENTITY" });
});

test("Sub2API Agent Identity 走独立分支", () => {
  const [account] = parseSub2ApiExport({ accounts: [{ platform: "openai", credentials: {
    auth_mode: "agentIdentity", chatgpt_account_id: "agent-1", agent_private_key: "PRIVATE", agent_runtime_id: "runtime-1", task_id: "task-1",
  } }] });
  assert.equal(account.kind, "codex-agent-identity");
  assert.equal(account.authMode, "agentIdentity");
});

test("Antigravity array is detected separately", () => {
  const [account] = detectAndParse([{ email: "google@example.com", refresh_token: "google-refresh", project_id: "project-1" }], "antigravity.json");
  assert.equal(account.sourceFormat, "antigravity-tools");
  assert.equal(account.provider, "google-antigravity");
});

test("CPA 缺 refresh token 时 fail closed", () => {
  assert.throws(() => parseCpaCodexAuthFile({ type: "codex", account_id: "a", email: "a@example.com", access_token: "access" }), { code: "MISSING_FIELD" });
});

test("unknown-format guidance lists every supported export source", () => {
  assert.throws(
    () => detectAndParse({ unknown: true }),
    (error) => error.code === "UNKNOWN_FORMAT"
      && error.message.includes("CPA")
      && error.message.includes("Cockpit Tools")
      && error.message.includes("Sub2API")
      && error.message.includes("Antigravity Tools"),
  );
});
