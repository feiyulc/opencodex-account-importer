# Team Account Identity and macOS One-Click Import Design

Status: implemented and verified 2026-07-24

## Context

Some K12 and Team exports contain multiple users under one shared ChatGPT workspace. These rows can have the same `chatgpt_account_id` while carrying different `chatgpt_user_id`, email, access token, and refresh token values. The current importer deduplicates by provider plus `accountId`, so it can collapse multiple real users into one record.

The importer also requires terminal commands today. The local macOS user needs a Finder-friendly entry point that can import any format already supported by the CLI without asking an agent for help.

## Goals

- Preserve every distinct K12/Team user even when users share one workspace ID.
- Re-import the same user into the same OpenCodex pool record instead of creating a duplicate.
- Preserve OpenCodex's required workspace `chatgptAccountId` in each credential.
- Keep CPA, Cockpit Tools, Sub2API, and Antigravity format detection strict and fail closed.
- Add an optional macOS application for file selection and drag-and-drop imports.
- Run dry-run, formal import, verification, and OpenCodex proxy restart as one guarded workflow.
- Publish the behavior and installer in the open-source repository.

## Non-Goals

- Accepting arbitrary JSON or guessing unsupported schemas.
- Changing OpenCodex's persisted account interfaces.
- Uploading, logging, or copying credentials outside local OpenCodex files and backups.
- Adding a general cross-platform GUI. Windows and Linux continue to use the CLI.
- Deleting source exports after import.

## Identity Model

Normalized accounts gain an optional internal `userId` field. For OpenAI OAuth accounts, `accountId` continues to mean the shared ChatGPT workspace ID and `userId` means the individual ChatGPT user inside that workspace. Neither name is repurposed.

Identity keys are selected in this order:

1. OpenAI OAuth with `userId`: `openai + codex-oauth + workspace accountId + userId`.
2. OpenAI OAuth without `userId`: `openai + codex-oauth + workspace accountId + normalized email`.
3. OpenAI Agent Identity and other providers retain their existing kind/provider-specific account ID, then email fallback.

One shared helper serializes this key unambiguously and is used by CLI deduplication, stable fingerprints, deterministic pool IDs, and target upsert. Email normalization trims whitespace and lowercases the value. No token string participates in identity or deduplication.

`chatgpt_account_id` remains the workspace/account value sent as `ChatGPT-Account-Id`. It is not sufficient by itself to identify a K12/Team user.

## Parsing

- Sub2API OpenAI OAuth rows read `credentials.chatgpt_user_id` first.
- CPA and Cockpit rows read an optional top-level `chatgpt_user_id` first.
- Parsers also collect only `chatgpt_user_id` and `https://api.openai.com/auth.chatgpt_user_id` from the access-token and ID-token JWT payloads. JWT payloads are decoded locally without signature verification and are used only as export metadata; `sub` and `chatgpt_account_user_id` are not treated as the user ID.
- All explicit and recognized token-derived user IDs present in one row must agree. A conflict fails parsing with an identity mismatch error. When they agree, the explicit export field is preferred and a token-derived value is used only when the explicit field is absent.
- Email remains required for OpenAI OAuth because it provides a legacy migration fallback and a useful local label.
- Redacted output does not reveal `userId`, email, account ID, or token values.

## OpenCodex Persistence

The importer does not add `chatgptUserId` to OpenCodex's `CodexAccount` or credential records because OpenCodex 2.7.35 does not define that field.

Instead, the importer's deterministic pool record ID is derived from the stable user identity. Its readable prefix uses only stable provider/kind labels, never mutable email. Each stored credential keeps the shared workspace `chatgptAccountId` required by OpenCodex requests.

Existing-record lookup follows this order:

1. Deterministic importer record ID for the normalized user identity.
2. For an account that now has `userId`, its exact deterministic email-fallback ID, which upgrades the same account from email identity without creating a duplicate.
3. Exact provider, credential kind, workspace ID, and normalized email match among records created before user-ID-aware deterministic IDs. If more than one legacy record matches, the importer fails closed instead of choosing one.
4. A user-key deterministic record for a different user is never treated as an email-migration candidate, even if workspace and email match. When an input lacks `userId` and only such records match, the importer fails closed because it cannot determine which user to update.
5. Workspace-only matching remains available only to credential kinds whose existing identity rules permit it. OpenAI OAuth never uses workspace-only matching because its parser requires email.

The importer does not rename a matched legacy pool record. When a user ID is first observed for an email-fallback or legacy record, it writes `ocx-import-identities.json` beside the OpenCodex files. This sidecar contains only hashed deterministic identity IDs and existing record IDs, never raw emails, workspace IDs, user IDs, or tokens. Later imports continue to find the same record even if the email changes. A second canonical user cannot claim that record, and credential-kind mismatches fail closed.

## CLI Deduplication

The CLI, fingerprint code, and target adapter import one identity-key helper from a focused identity module. File-level deduplication and target upsert must use the same key so preview counts match formal import counts.

A five-row Sub2API export with one workspace ID and five distinct user IDs/emails must report five accounts in dry-run and write five pool records.

## macOS Application

The repository adds a small native script application and an installer command. The installer:

- Requires macOS and Node.js 20 or newer.
- Installs the current GitHub package into a user-owned directory under `~/Library/Application Support/OpenCodex Account Importer`.
- Compiles `OpenCodex Account Importer.app` into `~/Applications`.
- Does not require administrator privileges.
- Resolves and embeds the absolute `ocx-import` executable path because Finder applications do not inherit the interactive shell's `PATH`. It also records the `opencodex` executable path when available.

Application behavior:

- Double-click opens a chooser for one JSON file or one folder.
- A JSON file or folder can be dragged onto the app icon.
- A file invokes `ocx-import --file`; a folder invokes `ocx-import --dir`.
- The app first runs dry-run. Any parse error stops the workflow before writes.
- A successful dry-run is followed automatically by formal import and `ocx-import --verify`.
- If an OpenCodex proxy is running, the app runs `opencodex restart` after successful verification so provider configuration is reloaded.
- If `opencodex` was unavailable during installation, import and verification still work, but restart is reported as unavailable instead of being guessed from an incomplete `PATH`.
- The final dialog contains only account counts, source formats, backup location, verification status, and restart status.
- CLI stderr is already redacted; the app additionally limits displayed error length and never persists command output.

The application processes one file or one folder per run. Folder imports process top-level `.json` files, retain the CLI's fail-closed default, and do not expose partial import in the one-click workflow.

## Failure and Recovery

- Unknown formats, mixed invalid inputs, missing fields, or identity conflicts stop at dry-run.
- Formal writes retain the existing atomic write, backup, and rollback behavior.
- Verification failure is reported and the backup path is shown; the app does not claim success.
- OpenCodex restart failure does not undo a verified import, but is reported separately with the manual `opencodex restart` command.
- Source files are never modified or deleted.

## Testing

- Parser tests cover explicit user ID, token-derived user ID, missing user ID fallback, and conflicting IDs.
- CLI tests cover multiple users sharing one workspace and exact duplicate elimination.
- Target tests cover five distinct pool records, re-import of one user, migration by email, active-account behavior, and OpenCodex verification.
- Target tests also cover two user IDs with the same workspace/email, email-fallback-to-user-ID migration, and fail-closed behavior when a user-less export cannot identify an existing user-key record.
- Existing CPA, Cockpit, Sub2API xAI, Agent Identity, and Antigravity tests remain passing.
- macOS installer tests verify generated application paths and reject non-macOS execution through injectable platform checks.
- A local smoke test compiles and launches the application handler with a placeholder export and isolated `OPENCODEX_HOME`.
- No test fixture contains real credentials or personal identifiers.

## Documentation and Release

- README gains a concise macOS one-click installation section.
- `docs/FORMATS.md` explains Team/K12 workspace ID versus user ID behavior.
- The changelog records the identity fix and macOS launcher.
- The package minor version advances because the release adds a user-facing workflow and changes account identity behavior.

## Acceptance Criteria

- A five-user Team/K12 Sub2API export sharing one `chatgpt_account_id` imports five accounts.
- Re-importing the same export keeps five accounts and refreshes the matching records.
- A repeated identical row inside one input is imported once.
- Existing single-user CPA, Cockpit, and Sub2API exports remain compatible.
- The macOS app can import a supported JSON by double-click selection or drag-and-drop without terminal interaction.
- Unsupported JSON produces no OpenCodex write.
- `ocx-import --verify`, the full local test suite, package smoke test, macOS app smoke test, GitHub CI, CodeQL, and credential scans pass before release.
