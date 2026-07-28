# Changelog

All notable changes to this project will be documented in this file.

## 0.4.10 - 2026-07-29

- Retry live OpenCodex account discovery after a healthy service restart so briefly delayed account-store loading does not produce a false import failure.
- Restore a deterministic account from an OpenCodex deletion tombstone by clearing `deletedAt`, and reject active config rows that still reference deleted credential records.
- Include a safe workflow error code in the macOS result dialog without exposing account identities, tokens, or input paths.

## 0.4.9 - 2026-07-26

- Bound every macOS workflow child command so a completed account import can no longer leave the Finder application waiting indefinitely.
- Run OpenCodex service stop/start without captured output so detached service descendants cannot keep the Finder workflow pipe open.
- Treat OpenCodex health as the source of truth when service stop/start commands time out after already reaching the requested state.
- Show an immediate macOS notification while validation, import, service reload, and route checks are running.

## 0.4.8 - 2026-07-25

- Stop a running OpenCodex service before the formal account write so its stale in-memory configuration cannot overwrite a just-imported account during shutdown.
- Restart the service only after file verification and require a different healthy proxy PID before reporting a reload.
- Verify every imported account against the live OpenCodex account API before the macOS application can report success.

## 0.4.7 - 2026-07-25

- Recreate an explicitly re-imported OpenAI account when OpenCodex deletion left its importer alias pointing to a credential-free tombstone.
- Keep ambiguous, shared, live-credential, and malformed alias states fail-closed.
- Show the safe alias-state error in the macOS application instead of only a generic dry-run failure.

## 0.4.6 - 2026-07-25

- Make Finder-launched imports able to execute npm-installed OpenCodex and Codex shims that use `#!/usr/bin/env node` even when macOS supplies a minimal `PATH`.
- Reload the running OpenCodex service after a verified application import so newly imported accounts become visible to the live dashboard without a manual restart.

## 0.4.5 - 2026-07-25

- Import fresh Sub2API OpenAI OAuth exports that contain an access token but no refresh token.
- Mark access-only accounts as non-refreshable, show a macOS expiry warning, and continue rejecting missing or expired JWT expiry evidence.
- Give every access-only OpenCodex record an independent refresh-lock fingerprint so unrelated accounts cannot share empty-refresh coordination state.
- Preserve an existing non-empty refresh token when the same account is later re-imported from an access-only export.
- Restore the managed Codex model-catalog reference after OpenCodex rewrites `config.toml`, while preserving the user's prior catalog on route disable.

## 0.4.4 - 2026-07-25

- Bundle an ARM64 Node.js runtime inside the macOS application so Finder imports do not depend on the user's shell environment.
- Accept CPA/Cockpit Codex exports that omit top-level `account_id` when matching JWT `chatgpt_account_id` claims prove the identity.
- Support newer CPA tokens only when access-token `poid` matches the id-token's single organization explicitly marked as default; reject one-sided, duplicate, ambiguous, or conflicting evidence.
- Read namespaced `user_id` for stable account identity while keeping the organization fallback isolated to CPA parsing.
- Label macOS release assets with their CPU architecture and tighten Mach-O safety-scan exemptions to the bundled Node path only.

## 0.4.3 - 2026-07-24

- Keep OpenCodex under its macOS launchd service after application imports instead of starting a detached proxy.
- Retry route reconciliation while Codex/OpenCodex is atomically rewriting `config.toml`.
- Preserve no-login local routing across OpenCodex service restarts and macOS login startup.

## 0.4.2 - 2026-07-24

- Show allowlisted, redacted parser details in the macOS application when validation fails.
- Distinguish incomplete Sub2API OpenAI OAuth exports that omit `credentials.refresh_token`.
- Explain why access-only OpenAI credentials cannot be persisted in the OpenCodex account pool.

## 0.4.1 - 2026-07-24

- Fix portable macOS app discovery for Node.js installed at `~/.local/bin/node`.
- Fix AppleScript executable candidate handling when launched from Finder.
- Use macOS's `/bin/test` path for executable and bundled-runtime checks.
- Add regression coverage for Finder path discovery and runtime checks.

## 0.4.0 - 2026-07-24

- Publish a portable macOS Finder application with a bundled importer runtime and no account data.
- Resolve app, user-home, Node.js, OpenCodex, Codex, and OpenCodex account paths on the user's Mac at runtime.
- Add signed-bundle, relocation, isolated-import, secret-scan, reproducible zip, and SHA-256 verification.

## 0.3.4 - 2026-07-24

- Complete Windows CI portability by gating the remaining Unix permission assertion.

## 0.3.3 - 2026-07-24

- Fix Windows test fixtures by encoding native paths as valid TOML strings.
- Avoid asserting Unix permission bits on Windows.

## 0.3.2 - 2026-07-24

- Preserve executable permissions for the macOS installer and test the installed npm bin directly.

## 0.3.1 - 2026-07-24

- Fix Windows CI and CLI process tests by converting file URLs to native paths.

## 0.3.0 - 2026-07-24

- Preserve distinct Team/K12 users that share one ChatGPT workspace ID.
- Add strict `chatgpt_user_id` extraction and conflict detection for CPA, Cockpit Tools, and Sub2API.
- Add deterministic user-aware OpenCodex pool upsert with constrained legacy email migration.
- Add a guarded macOS Finder application for drag-and-drop or chooser-based imports.
- Add a loopback-only Codex local provider that uses OpenCodex without GPT/OpenAI login.
- Add OpenCodex service health checks, config backups, rollback, route verification, and a macOS route-reconciler LaunchAgent.
- Preserve existing providers such as `codex_local_access` as inactive fallbacks.
- Follow configured loopback ports, validate catalog references and Codex config health during every route mutation, and keep route-state writes transactional.
- Persist hashed Team/K12 identity aliases so email changes cannot duplicate or overwrite users; reject workspace claim conflicts and credential-kind mismatches.
- Harden macOS app replacement and LaunchAgent removal rollback paths; publish the supporting documentation in the package tarball.

## 0.2.0 - 2026-07-23

- Add strict Cockpit Tools Codex root-array parsing.
- Keep CPA single-object parsing separate and fail closed on mixed arrays.
- Document Cockpit Tools fields and agent-assisted formal import workflow.

## 0.1.0 - 2026-07-23

- Add strict CLIProxyAPI Codex OAuth parser.
- Add Sub2API OpenAI OAuth, Agent Identity, and xAI/Grok parsing.
- Add Antigravity Tools account-array and refresh-only parsing.
- Add OpenCodex `config.json`, `codex-accounts.json`, and multiauth `auth.json` target adapters.
- Add dry-run, directory import, fail-closed partial handling, account deduplication, backup, rollback, and verification.
- Add credential redaction, secret-pattern scan, cross-platform CI, and OpenCodex 2.7.35 fixtures.
