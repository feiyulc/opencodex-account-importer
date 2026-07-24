import test from "node:test";
import assert from "node:assert/strict";
import {
  accountIdentityKey,
  deterministicImporterId,
  normalizeEmail,
} from "../src/account-identity.mjs";

test("OpenAI OAuth identity includes workspace and user", () => {
  const first = accountIdentityKey({
    provider: "openai",
    kind: "codex-oauth",
    accountId: "workspace-shared",
    userId: "user-one",
    email: "one@example.invalid",
  });
  const second = accountIdentityKey({
    provider: "openai",
    kind: "codex-oauth",
    accountId: "workspace-shared",
    userId: "user-two",
    email: "two@example.invalid",
  });

  assert.notEqual(first, second);
});

test("OpenAI OAuth identity falls back to normalized email", () => {
  assert.equal(
    accountIdentityKey({
      provider: "openai",
      kind: "codex-oauth",
      accountId: "workspace-shared",
      email: " User@Example.Invalid ",
    }),
    accountIdentityKey({
      provider: "openai",
      kind: "codex-oauth",
      accountId: "workspace-shared",
      email: "user@example.invalid",
    }),
  );
  assert.equal(normalizeEmail(" User@Example.Invalid "), "user@example.invalid");
});

test("deterministic user ID does not change when email changes", () => {
  const base = {
    provider: "openai",
    kind: "codex-oauth",
    accountId: "workspace-shared",
    userId: "user-one",
  };

  assert.equal(
    deterministicImporterId({ ...base, email: "old@example.invalid" }),
    deterministicImporterId({ ...base, email: "new@example.invalid" }),
  );
});

test("non-OpenAI identities retain account ID precedence", () => {
  assert.equal(
    accountIdentityKey({ provider: "xai", kind: "oauth", accountId: "account-one", email: "one@example.invalid" }),
    accountIdentityKey({ provider: "xai", kind: "oauth", accountId: "account-one", email: "changed@example.invalid" }),
  );
});
