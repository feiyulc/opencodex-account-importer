import { createHash } from "node:crypto";

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function accountIdentityKey(account) {
  const provider = String(account?.provider || "").trim();
  const kind = String(account?.kind || "").trim();
  const accountId = String(account?.accountId || "").trim();
  const email = normalizeEmail(account?.email);
  if (provider === "openai" && kind === "codex-oauth") {
    const userId = String(account?.userId || "").trim();
    return JSON.stringify(userId
      ? [provider, kind, "workspace-user", accountId, userId]
      : [provider, kind, "workspace-email", accountId, email]);
  }
  return JSON.stringify([
    provider,
    kind,
    accountId ? "account" : "email",
    accountId || email,
  ]);
}

export function stableFingerprint(account) {
  return createHash("sha256")
    .update(accountIdentityKey(account))
    .digest("hex")
    .slice(0, 16);
}

export function deterministicImporterId(account) {
  const prefix = `${account?.provider || "account"}-${account?.kind || "credential"}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `import-${prefix || "account"}-${stableFingerprint(account).slice(0, 12)}`;
}
