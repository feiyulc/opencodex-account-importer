import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redactAccount } from "./parsers.mjs";
import { deterministicImporterId, normalizeEmail, stableFingerprint } from "./account-identity.mjs";

export class OpenCodexTargetError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "OpenCodexTargetError";
    this.code = code;
  }
}

function readJson(path, fallback = {}) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch (error) { throw new Error(`无法读取 JSON: ${path}: ${error.message}`); }
}

function accountKey(account) {
  return account.accountId || account.email || stableFingerprint(account);
}

function atomicWriteJson(path, value) {
  const temp = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    try {
      renameSync(temp, path);
    } catch (error) {
      // Windows can reject rename-over-existing. The fallback is less atomic,
      // but keeps the CLI usable on a platform where the destination is locked.
      if (error?.code !== "EEXIST" && error?.code !== "EPERM") throw error;
      if (existsSync(path)) unlinkSync(path);
      renameSync(temp, path);
    }
    chmodSync(path, 0o600);
  } finally {
    if (existsSync(temp)) {
      try { unlinkSync(temp); } catch { /* best-effort cleanup */ }
    }
  }
}

function ensureObject(value) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }

const OAUTH_PROVIDER_DEFAULTS = {
  xai: {
    adapter: "openai-chat",
    baseUrl: "https://api.x.ai/v1",
    authMode: "oauth",
    defaultModel: "grok-4.5",
    liveModels: true,
  },
  "google-antigravity": {
    adapter: "google",
    baseUrl: "https://daily-cloudcode-pa.googleapis.com",
    authMode: "oauth",
    googleMode: "cloud-code-assist",
    defaultModel: "gemini-3.6-flash",
  },
};

function findCodexId(config, account) {
  const rows = Array.isArray(config.codexAccounts) ? config.codexAccounts : [];
  const deterministicId = deterministicImporterId(account);
  if (rows.some((row) => row?.id === deterministicId)) return deterministicId;

  if (account.provider === "openai" && account.kind === "codex-oauth") {
    const emailFallbackId = deterministicImporterId({ ...account, userId: undefined });
    if (account.userId && rows.some((row) => row?.id === emailFallbackId)) return emailFallbackId;

    const email = normalizeEmail(account.email);
    const matches = rows.filter((row) => row
      && !row.isMain
      && row.chatgptAccountId === account.accountId
      && normalizeEmail(row.email) === email);
    const newIdentityRows = matches.filter((row) => (
      typeof row.id === "string"
      && /^import-openai-codex-oauth-[a-f0-9]{12}$/.test(row.id)
    ));
    if (!account.userId && newIdentityRows.length > 0) {
      throw new OpenCodexTargetError(
        "缺少 ChatGPT user ID，无法确定要更新的 Team/K12 用户",
        "AMBIGUOUS_CODEX_ACCOUNT_IDENTITY",
      );
    }
    const legacyMatches = matches.filter((row) => !newIdentityRows.includes(row));
    if (legacyMatches.length > 1) {
      throw new OpenCodexTargetError(
        "发现多个相同 workspace/email 的旧账号记录，拒绝猜测",
        "AMBIGUOUS_CODEX_ACCOUNT_IDENTITY",
      );
    }
    return legacyMatches[0]?.id;
  }

  const identity = accountKey(account);
  const matches = rows.filter((row) => row && (
    row.chatgptAccountId === identity
    || (account.email && normalizeEmail(row.email) === normalizeEmail(account.email))
  ));
  if (matches.length > 1) {
    throw new OpenCodexTargetError(
      "发现多个旧账号记录，拒绝猜测",
      "AMBIGUOUS_CODEX_ACCOUNT_IDENTITY",
    );
  }
  return matches[0]?.id;
}

function uniqueId(config, account) {
  const existing = findCodexId(config, account);
  if (existing) return existing;
  const rows = Array.isArray(config.codexAccounts) ? config.codexAccounts : [];
  const id = deterministicImporterId(account);
  if (rows.some((row) => row?.id === id)) {
    throw new OpenCodexTargetError(
      "确定性账号 ID 与现有记录冲突",
      "CODEX_ACCOUNT_ID_COLLISION",
    );
  }
  return id;
}

function backupFiles(root, names) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(root, "backups", `ocx-import-${stamp}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const name of names) {
    const source = join(root, name);
    if (existsSync(source)) {
      const backup = join(dir, name);
      copyFileSync(source, backup);
      try { chmodSync(backup, 0o600); } catch { /* best-effort on Windows */ }
    }
  }
  return dir;
}

function addOAuthAccount(auth, account, activate) {
  const provider = account.provider;
  const current = ensureObject(auth[provider]);
  const accounts = Array.isArray(current.accounts) ? current.accounts.map((row) => ({ ...row })) : [];
  const identity = accountKey(account);
  const credential = {
    access: account.accessToken,
    refresh: account.refreshToken,
    expires: account.expiresAt || 0,
    ...(account.email ? { email: account.email } : {}),
    ...(account.accountId ? { accountId: account.accountId } : {}),
    ...(account.projectId ? { projectId: account.projectId } : {}),
    source: "credential-file",
  };
  const existing = accounts.find((row) => (row?.credential?.accountId || row?.credential?.email) === identity || (account.email && row?.credential?.email === account.email));
  if (existing) {
    existing.credential = credential;
    if (activate || !current.activeAccountId) current.activeAccountId = existing.id;
  } else {
    const id = createHash("sha256").update(`${provider}\0${identity}`).digest("hex").slice(0, 8);
    accounts.push({ id, credential, addedAt: Date.now() });
    if (activate || !current.activeAccountId) current.activeAccountId = id;
  }
  current.accounts = accounts;
  auth[provider] = current;
}

function addCodexAccount(config, store, account, activate) {
  config.codexAccounts = Array.isArray(config.codexAccounts) ? config.codexAccounts.map((row) => ({ ...row })) : [];
  const id = uniqueId(config, account);
  const rowIndex = config.codexAccounts.findIndex((row) => row.id === id);
  const previous = rowIndex >= 0 ? config.codexAccounts[rowIndex] : undefined;
  const row = {
    ...(previous || {}),
    id,
    email: account.email,
    ...(account.plan ? { plan: account.plan } : {}),
    chatgptAccountId: account.accountId,
    isMain: false,
  };
  if (rowIndex >= 0) config.codexAccounts[rowIndex] = row;
  else config.codexAccounts.push(row);
  const oldRecord = ensureObject(store[id]);
  const nextRecord = {
    ...oldRecord,
    generation: Number.isInteger(oldRecord.generation) ? oldRecord.generation + 1 : 0,
    credential: account.kind === "codex-agent-identity" ? {
      accessToken: "",
      refreshToken: "",
      expiresAt: 0,
      chatgptAccountId: account.accountId,
      authMode: "agentIdentity",
      agentRuntimeId: account.agentRuntimeId,
      agentPrivateKey: account.agentPrivateKey,
      taskId: account.taskId,
    } : {
      accessToken: account.accessToken,
      refreshToken: account.refreshToken,
      expiresAt: account.expiresAt || 0,
      chatgptAccountId: account.accountId,
    },
  };
  delete nextRecord.lastCodexValidatedAt;
  delete nextRecord.lastCodexValidationStatus;
  delete nextRecord.lastCodexValidationError;
  if (account.kind === "codex-agent-identity") {
    delete nextRecord.refreshGrantFingerprint;
  } else {
    nextRecord.refreshGrantFingerprint = createHash("sha256")
      .update(`codex-refresh-grant:${account.refreshToken}`)
      .digest("hex");
  }
  store[id] = nextRecord;
  if (activate || !config.activeCodexAccountId) config.activeCodexAccountId = id;
}

export function applyAccountsToOpenCodex(root, accounts, { activate = true, dryRun = false } = {}) {
  const configPath = join(root, "config.json");
  const authPath = join(root, "auth.json");
  const storePath = join(root, "codex-accounts.json");
  const config = ensureObject(readJson(configPath));
  const auth = ensureObject(readJson(authPath));
  const store = ensureObject(readJson(storePath));
  const touched = new Set();
  const result = { imported: [], skipped: [], backupPath: null };
  for (const account of accounts) {
    if (account.provider === "openai") {
      addCodexAccount(config, store, account, activate);
      touched.add("config.json");
      touched.add("codex-accounts.json");
    } else if (account.provider === "google-antigravity" || account.provider === "xai") {
      // Antigravity exports commonly contain only refresh_token. OpenCodex's
      // refresh path will obtain a fresh access token on first use, so an empty
      // access value is intentional here; refresh_token is still mandatory in
      // the parser.
      addOAuthAccount(auth, account, activate);
      config.providers = ensureObject(config.providers);
      config.providers[account.provider] = {
        ...(ensureObject(config.providers[account.provider])),
        ...OAUTH_PROVIDER_DEFAULTS[account.provider],
      };
      touched.add("config.json");
      touched.add("auth.json");
    } else {
      result.skipped.push({ ...redactAccount(account), reason: "目标不支持的 provider" });
      continue;
    }
    result.imported.push(redactAccount(account));
  }
  if (result.imported.some((row) => row.provider === "openai")) {
    config.providers = ensureObject(config.providers);
    config.providers.openai = {
      ...(ensureObject(config.providers.openai)),
      adapter: "openai-responses",
      baseUrl: "https://chatgpt.com/backend-api/codex",
      authMode: "forward",
      codexAccountMode: "pool",
    };
    config.defaultProvider = config.defaultProvider || "openai";
    touched.add("config.json");
  }
  if (dryRun || touched.size === 0) return { ...result, touched: [...touched] };
  result.backupPath = backupFiles(root, [...touched]);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  try {
    if (touched.has("config.json")) atomicWriteJson(configPath, config);
    if (touched.has("codex-accounts.json")) atomicWriteJson(storePath, store);
    if (touched.has("auth.json")) atomicWriteJson(authPath, auth);
  } catch (error) {
    // Restore the pre-import snapshot if a later file write fails.
    for (const name of touched) {
      const target = join(root, name);
      const backup = join(result.backupPath, name);
      if (existsSync(backup)) copyFileSync(backup, target);
      else if (existsSync(target)) unlinkSync(target);
    }
    throw error;
  }
  return { ...result, touched: [...touched] };
}

export function verifyOpenCodex(root) {
  const hasConfig = existsSync(join(root, "config.json"));
  const hasAuth = existsSync(join(root, "auth.json"));
  const hasStore = existsSync(join(root, "codex-accounts.json"));
  if (!hasConfig && !hasAuth && !hasStore) return { ok: false, accountCount: 0, issues: ["未找到 OpenCodex 配置文件"] };
  const config = readJson(join(root, "config.json"));
  const auth = readJson(join(root, "auth.json"));
  const store = readJson(join(root, "codex-accounts.json"));
  const accounts = Array.isArray(config.codexAccounts) ? config.codexAccounts : [];
  const issues = [];
  const accountIds = new Set();
  for (const row of accounts.filter((row) => row && !row.isMain)) {
    if (!row.id || accountIds.has(row.id)) issues.push(`${row.id || "unknown"}: config.codexAccounts id 缺失或重复`);
    if (row.id) accountIds.add(row.id);
    const record = store[row.id];
    const credential = record?.credential;
    if (!credential) issues.push(`${row.id}: 缺少 credential`);
    else if (credential.authMode === "agentIdentity") {
      for (const field of ["chatgptAccountId", "agentRuntimeId", "agentPrivateKey", "taskId"]) if (typeof credential[field] !== "string" || !credential[field]) issues.push(`${row.id}: Agent Identity 字段 ${field} 不完整`);
    } else if (typeof credential.accessToken !== "string" || !credential.accessToken || typeof credential.refreshToken !== "string" || !credential.refreshToken || typeof credential.expiresAt !== "number") {
      issues.push(`${row.id}: OAuth credential 字段不完整`);
    }
    if (typeof row.chatgptAccountId !== "string" || !row.chatgptAccountId) issues.push(`${row.id}: 缺少 chatgptAccountId`);
    if (credential?.chatgptAccountId && row.chatgptAccountId && credential.chatgptAccountId !== row.chatgptAccountId) issues.push(`${row.id}: config 与 credential 的 chatgptAccountId 不一致`);
  }
  if (accounts.some((row) => row && !row.isMain) && !config.providers?.openai) issues.push("OpenAI Codex pool 存在，但缺少 providers.openai");
  for (const provider of ["xai", "google-antigravity"]) {
    const set = auth[provider];
    if (!set) continue;
    if (!config.providers?.[provider]) issues.push(`${provider}: auth.json 存在但缺少 provider 配置`);
    if (!Array.isArray(set.accounts) || set.accounts.length === 0) {
      issues.push(`${provider}: OAuth accounts 为空`);
      continue;
    }
    const oauthIds = new Set();
    if (!set.activeAccountId || !set.accounts.some((row) => row?.id === set.activeAccountId)) issues.push(`${provider}: activeAccountId 无效`);
    for (const row of set.accounts) {
      if (!row?.id || oauthIds.has(row.id)) issues.push(`${provider}/${row?.id || "unknown"}: account id 缺失或重复`);
      if (row?.id) oauthIds.add(row.id);
      const credential = row?.credential;
      const accessRequired = provider === "xai";
      if (typeof credential?.access !== "string" || (accessRequired && !credential.access) || typeof credential?.refresh !== "string" || !credential.refresh || typeof credential?.expires !== "number") issues.push(`${provider}/${row?.id || "unknown"}: OAuth credential 字段不完整`);
    }
  }
  const oauthAccountCount = ["xai", "google-antigravity"].reduce((total, provider) => total + (Array.isArray(auth[provider]?.accounts) ? auth[provider].accounts.length : 0), 0);
  if (accounts.filter((row) => row && !row.isMain).length === 0 && oauthAccountCount === 0) issues.push("未发现可验证的导入账号");
  return { ok: issues.length === 0, accountCount: accounts.filter((row) => row && !row.isMain).length, issues };
}
