import { normalizeEmail, stableFingerprint } from "./account-identity.mjs";

export { stableFingerprint } from "./account-identity.mjs";

export class ImportFormatError extends Error {
  constructor(message, code = "INVALID_FORMAT") {
    super(message);
    this.name = "ImportFormatError";
    this.code = code;
  }
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function nonEmpty(value, field) {
  const result = text(value);
  if (!result) throw new ImportFormatError(`缺少必需字段: ${field}`, "MISSING_FIELD");
  return result;
}

function decodeJwtPayload(token) {
  const parts = text(token).split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : undefined;
  } catch {
    return undefined;
  }
}

function jwtMetadata(token) {
  const payload = decodeJwtPayload(token);
  const exp = payload?.exp;
  const expiresAt = typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
  const email = normalizeEmail(payload?.email) || undefined;
  return { payload, expiresAt, email };
}

function tokenAccountIds(accessToken, idToken) {
  const payloads = [jwtMetadata(accessToken).payload, jwtMetadata(idToken).payload];
  return payloads.flatMap((payload) => [
    text(payload?.chatgpt_account_id),
    text(payload?.["https://api.openai.com/auth"]?.chatgpt_account_id),
  ]).filter(Boolean);
}

function defaultOrganizationIds(payload) {
  const auth = payload?.["https://api.openai.com/auth"];
  const namespacedOrganizations = Array.isArray(auth?.organizations) ? auth.organizations : [];
  const rootOrganizations = Array.isArray(payload?.organizations) ? payload.organizations : [];
  return [namespacedOrganizations, rootOrganizations]
    .flatMap((organizations) => organizations
      .filter((row) => row?.is_default === true)
      .map((row) => text(row?.id)));
}

function tokenOrganizationIds(accessToken, idToken) {
  const accessPayload = jwtMetadata(accessToken).payload;
  const idPayload = jwtMetadata(idToken).payload;
  const accessPoid = text(accessPayload?.["https://api.openai.com/auth"]?.poid);
  const idOrganizations = defaultOrganizationIds(idPayload);
  if (!accessPoid || idOrganizations.length === 0) return [];
  if (idOrganizations.length !== 1) {
    throw new ImportFormatError(
      "CPA 令牌包含多个默认 organization，无法唯一验证账号身份",
      "TOKEN_IDENTITY_MISMATCH",
    );
  }
  return [accessPoid, idOrganizations[0]];
}

function tokenUserIds(accessToken, idToken) {
  const payloads = [jwtMetadata(accessToken).payload, jwtMetadata(idToken).payload];
  return payloads.flatMap((payload) => [
    text(payload?.chatgpt_user_id),
    text(payload?.["https://api.openai.com/auth"]?.chatgpt_user_id),
    text(payload?.["https://api.openai.com/auth"]?.user_id),
  ]).filter(Boolean);
}

function resolveUserId(explicit, accessToken, idToken) {
  const declared = text(explicit);
  const values = [declared, ...tokenUserIds(accessToken, idToken)].filter(Boolean);
  if (new Set(values).size > 1) {
    throw new ImportFormatError(
      "导出字段与令牌中的 ChatGPT user ID 不一致",
      "USER_IDENTITY_MISMATCH",
    );
  }
  return declared || values[0] || undefined;
}

function resolveAccountId(
  explicitValues,
  accessToken,
  idToken,
  formatLabel,
  { allowOrganizationFallback = false } = {},
) {
  const declared = explicitValues.map(text).filter(Boolean);
  if (new Set(declared).size > 1) {
    throw new ImportFormatError(
      `${formatLabel} 的账号 ID 字段不一致`,
      "IDENTITY_MISMATCH",
    );
  }
  const directTokenIds = tokenAccountIds(accessToken, idToken);
  const tokenIds = directTokenIds.length > 0
    ? directTokenIds
    : declared.length === 0 && allowOrganizationFallback
      ? tokenOrganizationIds(accessToken, idToken)
      : [];
  const accountId = declared[0] || tokenIds[0] || "";
  if (accountId && tokenIds.some((tokenId) => tokenId !== accountId)) {
    throw new ImportFormatError(
      `${formatLabel} 的账号/workspace ID 与令牌 claim 不一致`,
      "TOKEN_IDENTITY_MISMATCH",
    );
  }
  return accountId;
}

function planFrom(row) {
  const plan = text(row.chatgpt_plan_type) || text(row.plan_type);
  return plan || undefined;
}

function normalizeCodexRow(
  row,
  source,
  sourceFormat,
  formatLabel,
  { allowOrganizationFallback = false } = {},
) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new ImportFormatError(`${formatLabel} 账号必须是一个 JSON 对象`, "INVALID_CODEX_SHAPE");
  }
  if (row.type !== "codex") {
    throw new ImportFormatError(`不是 ${formatLabel}: type 必须严格等于 codex`, "NOT_CODEX_FORMAT");
  }
  if (Object.hasOwn(row, "id_token") && typeof row.id_token !== "string") {
    throw new ImportFormatError(`${formatLabel} 字段 id_token 必须是字符串`, "INVALID_FIELD_TYPE");
  }
  const accessToken = nonEmpty(row.access_token, "access_token");
  const refreshToken = nonEmpty(row.refresh_token, "refresh_token");
  const accountId = resolveAccountId(
    [row.account_id],
    accessToken,
    row.id_token,
    formatLabel,
    { allowOrganizationFallback },
  );
  if (!accountId) {
    throw new ImportFormatError(
      `${formatLabel} 缺少 account_id，且令牌中没有可验证的 chatgpt_account_id`,
      "MISSING_FIELD",
    );
  }
  const declaredChatgptId = text(row.chatgpt_account_id);
  if (declaredChatgptId && declaredChatgptId !== accountId) {
    throw new ImportFormatError("account_id 与 chatgpt_account_id 不一致，已拒绝导入", "IDENTITY_MISMATCH");
  }
  const accessMeta = jwtMetadata(accessToken);
  const tokenIds = tokenAccountIds(accessToken, row.id_token);
  if (tokenIds.some((tokenId) => tokenId !== accountId)) {
    throw new ImportFormatError(`令牌中的 chatgpt_account_id 与 ${formatLabel} account_id 不一致`, "TOKEN_IDENTITY_MISMATCH");
  }
  const email = normalizeEmail(nonEmpty(row.email, "email"));
  const userId = resolveUserId(row.chatgpt_user_id, accessToken, row.id_token);
  let expiresAt = 0;
  let expiresAtSource = "missing";
  if (Object.hasOwn(row, "expired")) {
    if (typeof row.expired !== "string" || !row.expired.trim() || !Number.isFinite(Date.parse(row.expired))) {
      throw new ImportFormatError(`${formatLabel} 字段 expired 必须是有效时间字符串`, "INVALID_EXPIRY");
    }
    expiresAt = Date.parse(row.expired);
    expiresAtSource = "cpa.expired";
  } else if (accessMeta.expiresAt) {
    expiresAt = accessMeta.expiresAt;
    expiresAtSource = "access_token.jwt.exp.unverified";
  } else {
    throw new ImportFormatError(`${formatLabel} 文件缺少有效 expired，且 access_token JWT 没有数值型 exp`, "MISSING_EXPIRY");
  }
  return {
    provider: "openai",
    kind: "codex-oauth",
    sourceFormat,
    source,
    accountId,
    userId,
    email,
    plan: planFrom(row),
    accessToken,
    refreshToken,
    expiresAt,
    expiresAtSource,
  };
}

function normalizeCpa(row, source) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new ImportFormatError("CPA Codex 文件必须是一个 JSON 对象", "INVALID_CPA_SHAPE");
  }
  if (row.type !== "codex") {
    throw new ImportFormatError("不是 CPA Codex 文件: type 必须严格等于 codex", "NOT_CPA_CODEX");
  }
  return normalizeCodexRow(
    row,
    source,
    "cliproxyapi-codex",
    "CPA Codex",
    { allowOrganizationFallback: true },
  );
}

export function parseCpaCodexAuthFile(value, source = "unknown") {
  return normalizeCpa(value, source);
}

export function parseCockpitTools(value, source = "unknown") {
  if (!Array.isArray(value) || value.length === 0 || !value.every((row) => row && typeof row === "object" && !Array.isArray(row) && row.type === "codex")) {
    throw new ImportFormatError("Cockpit Tools Codex 文件必须是只包含 type=codex 对象的根数组", "INVALID_COCKPIT_SHAPE");
  }
  return value.map((row) => normalizeCodexRow(row, source, "cockpit-tools-codex", "Cockpit Tools Codex"));
}

function parseAgentIdentity(row, credentials, source) {
  const accountId = text(credentials.chatgpt_account_id) || text(credentials.account_id) || text(row.chatgpt_account_id) || text(row.account_id);
  const email = text(credentials.email) || text(row.email) || (accountId ? `${accountId}@agent-identity.invalid` : "");
  const agentPrivateKey = nonEmpty(credentials.agent_private_key, "credentials.agent_private_key");
  const agentRuntimeId = nonEmpty(credentials.agent_runtime_id, "credentials.agent_runtime_id");
  const taskId = nonEmpty(credentials.task_id, "credentials.task_id");
  if (!accountId) throw new ImportFormatError("Sub2API Agent Identity 缺少账号 ID", "MISSING_ACCOUNT_ID");
  return {
    provider: "openai",
    kind: "codex-agent-identity",
    sourceFormat: "sub2api-agent-identity",
    source,
    accountId,
    email,
    plan: text(credentials.plan_type) || text(row.plan_type) || "team",
    authMode: "agentIdentity",
    agentPrivateKey,
    agentRuntimeId,
    taskId,
  };
}

function parseSub2ApiRow(row, source) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new ImportFormatError("Sub2API 账号必须是对象", "INVALID_SUB2API_ROW");
  }
  const credentials = row.credentials && typeof row.credentials === "object" ? row.credentials : row;
  const platform = `${text(row.platform)} ${text(row.name)} ${text(credentials.provider)}`.toLowerCase();
  const authMode = text(credentials.auth_mode).toLowerCase();
  if ((platform.includes("openai") || platform.includes("gpt") || authMode === "agentidentity") && authMode === "agentidentity") {
    return parseAgentIdentity(row, credentials, source);
  }
  if (platform.includes("grok") || platform.includes("xai")) {
    const accessToken = nonEmpty(credentials.access_token || credentials.apiKey, "credentials.access_token");
    const refreshToken = nonEmpty(credentials.refresh_token, "credentials.refresh_token");
    const idToken = text(credentials.id_token);
    const meta = jwtMetadata(accessToken);
    const idMeta = jwtMetadata(idToken);
    const accountId = text(credentials.account_id) || text(credentials.sub) || text(idMeta.payload?.sub) || text(meta.payload?.sub);
    const email = normalizeEmail(text(credentials.email) || meta.email || idMeta.email) || undefined;
    if (!accountId && !email) throw new ImportFormatError("Sub2API xAI OAuth 缺少 account ID 和 email", "MISSING_IDENTITY");
    return {
      provider: "xai",
      kind: "oauth",
      sourceFormat: "sub2api-xai-oauth",
      source,
      accountId,
      email,
      accessToken,
      refreshToken,
      expiresAt: parseExpiry(credentials.expires_at, meta.expiresAt),
    };
  }
  if (platform.includes("openai") || platform.includes("gpt")) {
    const accessToken = nonEmpty(credentials.access_token, "credentials.access_token");
    const refreshToken = text(credentials.refresh_token);
    const meta = jwtMetadata(accessToken);
    if (!refreshToken) {
      if (!meta.expiresAt) {
        throw new ImportFormatError(
          "Sub2API OpenAI OAuth 缺少 credentials.refresh_token，且 access token 没有可验证的 JWT exp 到期时间",
          "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRY_REQUIRED",
        );
      }
      if (meta.expiresAt <= Date.now() + 60_000) {
        throw new ImportFormatError(
          "Sub2API OpenAI OAuth 缺少 credentials.refresh_token，且 access token 已过期或即将过期",
          "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRED",
        );
      }
    }
    const idToken = text(credentials.id_token);
    const accountId = resolveAccountId(
      [credentials.chatgpt_account_id, credentials.account_id],
      accessToken,
      idToken,
      "Sub2API OpenAI OAuth",
    );
    if (!accountId) throw new ImportFormatError("Sub2API OpenAI OAuth 缺少账号 ID", "MISSING_ACCOUNT_ID");
    const email = text(credentials.email) || text(row.email) || meta.email || jwtMetadata(idToken).email;
    if (!email) throw new ImportFormatError("Sub2API OpenAI OAuth 缺少 email", "MISSING_EMAIL");
    return {
      provider: "openai",
      kind: "codex-oauth",
      sourceFormat: "sub2api-openai-oauth",
      source,
      accountId,
      email: normalizeEmail(email),
      userId: resolveUserId(credentials.chatgpt_user_id, accessToken, idToken),
      plan: text(credentials.chatgpt_plan_type) || text(credentials.plan_type) || text(row.plan_type),
      accessToken,
      refreshToken,
      refreshable: Boolean(refreshToken),
      expiresAt: meta.expiresAt,
      expiresAtSource: meta.expiresAt ? "access_token.jwt.exp" : "missing",
    };
  }
  throw new ImportFormatError("未识别的 Sub2API provider/platform", "UNKNOWN_SUB2API_PROVIDER");
}

function parseExpiry(value, jwtExpiry = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value < 10_000_000_000 ? value * 1000 : value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return jwtExpiry;
}

export function parseSub2ApiExport(value, source = "unknown") {
  const rows = Array.isArray(value) ? value : Array.isArray(value?.accounts) ? value.accounts : [value];
  if (rows.length === 0) throw new ImportFormatError("Sub2API 文件没有 accounts", "EMPTY_SUB2API");
  return rows.map((row) => parseSub2ApiRow(row, source));
}

function parseAntigravityRow(row, source) {
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new ImportFormatError("Antigravity 账号必须是对象", "INVALID_ANTIGRAVITY_ROW");
  const token = row.token && typeof row.token === "object" ? row.token : row;
  const refreshToken = nonEmpty(token.refresh_token || row.refresh_token, "refresh_token");
  const accessToken = text(token.access_token || row.access_token);
  const meta = jwtMetadata(accessToken);
  const email = normalizeEmail(text(row.email) || text(token.email) || meta.email);
  if (!email) throw new ImportFormatError("Antigravity 账号缺少 email", "MISSING_EMAIL");
  return {
    provider: "google-antigravity",
    kind: "oauth",
    sourceFormat: "antigravity-tools",
    source,
    accountId: text(row.account_id) || text(token.account_id),
    email,
    accessToken,
    refreshToken,
    expiresAt: parseExpiry(token.expiry_timestamp ?? token.expires_at ?? row.expires_at, meta.expiresAt),
    projectId: text(token.project_id || row.project_id) || undefined,
  };
}

export function parseAntigravityTools(value, source = "unknown") {
  const rows = Array.isArray(value) ? value : Array.isArray(value?.accounts) ? value.accounts : [value];
  if (rows.length === 0) throw new ImportFormatError("Antigravity 文件没有账号", "EMPTY_ANTIGRAVITY");
  return rows.map((row) => parseAntigravityRow(row, source));
}

export function detectAndParse(value, source = "unknown") {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "type") && text(value.type).toLowerCase() === "codex") {
    return [parseCpaCodexAuthFile(value, source)];
  }
  if (Array.isArray(value) || Array.isArray(value?.accounts)) {
    const rows = Array.isArray(value) ? value : value.accounts;
    const codexRows = rows.filter((row) => row && typeof row === "object" && !Array.isArray(row) && text(row.type) === "codex");
    const codexLikeRows = rows.filter((row) => row && typeof row === "object" && !Array.isArray(row) && text(row.type).toLowerCase() === "codex");
    if (Array.isArray(value) && rows.length > 0 && codexRows.length === rows.length) {
      return parseCockpitTools(value, source);
    }
    if (codexLikeRows.length > 0) {
      throw new ImportFormatError("Codex 导出必须是 CPA 单对象或 Cockpit Tools Codex 根数组，不能混入其他格式或放在 accounts 包装中", "INVALID_CODEX_SHAPE");
    }
    const hints = rows.filter((row) => row && typeof row === "object").map((row) => `${text(row.platform)} ${text(row.name)} ${text(row.type)}`.toLowerCase()).join(" ");
    if (hints.includes("grok") || hints.includes("xai") || hints.includes("openai") || hints.includes("gpt") || rows.some((row) => row?.credentials)) {
      return parseSub2ApiExport(value, source);
    }
    return parseAntigravityTools(value, source);
  }
  if (value && typeof value === "object" && (value.credentials || value.platform || value.name)) return parseSub2ApiExport(value, source);
  throw new ImportFormatError(
    "无法识别输入格式；支持 CPA Codex、Cockpit Tools、Sub2API、Antigravity Tools",
    "UNKNOWN_FORMAT",
  );
}

export function redactAccount(account) {
  const email = account.email || "";
  const at = email.indexOf("@");
  const redactedEmail = at > 1 ? `${email[0]}***${email.slice(at)}` : email ? "***" : undefined;
  const id = account.accountId || "";
  const redactedId = id.length > 4 ? `***${id.slice(-4)}` : id || undefined;
  return {
    provider: account.provider,
    kind: account.kind,
    sourceFormat: account.sourceFormat,
    email: redactedEmail,
    accountId: redactedId,
    plan: account.plan,
    expiresAt: account.expiresAt || null,
    expiresAtSource: account.expiresAtSource,
    ...(account.refreshable === false ? { refreshable: false } : {}),
    ...(typeof account.targetAccountFingerprint === "string"
      ? { targetAccountFingerprint: account.targetAccountFingerprint }
      : {}),
    fingerprint: stableFingerprint(account),
  };
}
