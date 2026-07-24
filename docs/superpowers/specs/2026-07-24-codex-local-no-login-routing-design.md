# Codex Local No-Login Routing Design

Status: implemented and verified on 2026-07-24

## Context

The importer already writes supported credential exports into OpenCodex's local account pool. That is separate from Codex's own login state and model-provider configuration.

The current machine has two local routing targets:

- `codex_local_access` at `http://192.168.1.7:8080/v1`, which must remain available as a dormant fallback.
- OpenCodex at the configured loopback endpoint, defaulting to `http://127.0.0.1:10100/v1`, which must become the default.

OpenCodex 2.7.35 currently injects `openai_base_url` and keeps Codex's built-in OpenAI provider. That provider requires OpenAI authentication, so Codex still presents an OpenAI/ChatGPT login gate even when OpenCodex later replaces the upstream credential with an account-pool credential.

Codex 0.146.0-alpha.3.1 has been locally verified to accept a custom Responses provider with `requires_openai_auth = false`. Its diagnostic output then reports that OpenAI authentication is not required. OpenCodex's unauthenticated loopback `/v1/models` endpoint has also been verified to expose the configured GPT, Grok, and Gemini model families.

OpenCodex rewrites `~/.codex/config.toml` during start, restart, and sync. A one-time provider change is therefore not durable. Codex application updates can also replace an executable shim inside the application bundle. The design must not depend on patching OpenCodex source code or modifying the Codex application bundle.

## Goals

- Make `opencodex_local` at the configured loopback endpoint (default `http://127.0.0.1:10100/v1`) the default Codex provider.
- Set `requires_openai_auth = false` so local Codex use does not require a GPT/OpenAI login.
- Keep existing OpenAI authentication files untouched; the feature neither requires nor deletes them.
- Preserve the existing `codex_local_access` provider as an inactive fallback.
- Preserve all unrelated Codex settings and project configuration.
- Keep the route active after Codex restart, macOS login, OpenCodex restart/sync, and Codex application updates.
- Continue loading the OpenCodex-generated model catalog so currently configured GPT, Grok, and Gemini models remain selectable and route through the configured loopback port.
- Provide explicit enable, status, reconcile, verify, and disable operations.
- Integrate route reconciliation into the macOS one-click importer after it restarts OpenCodex.

## Non-Goals

- Creating a fake GPT account, dummy OpenAI API key, or fabricated `~/.codex/auth.json` entry.
- Deleting or logging out an existing Codex account.
- Modifying the installed OpenCodex package or the Codex application bundle.
- Exposing an unauthenticated OpenCodex proxy on a LAN or public interface.
- Hard-coding a fixed model list into the importer.
- Automatically switching routing merely because a JSON account file was imported. Route activation remains an explicit installation or CLI action.
- Adding a Windows background reconciler in this release. The config transform remains portable, while the automatic watcher is macOS-specific.

## Architecture

The feature has three bounded components:

1. A pure Codex-config transform creates and maintains one importer-owned provider block while preserving all user-owned TOML content.
2. A route controller performs guarded enable, reconcile, status, verify, and disable workflows.
3. A user LaunchAgent runs the same reconciler at login and when `~/.codex/config.toml` changes.

The macOS installer installs the reconciler alongside the existing importer runtime in the user's Application Support directory. It installs the LaunchAgent without administrator privileges and enables OpenCodex's supported user service rather than relying on the application-bundle shim.

## Managed Codex Configuration

The active provider is a dedicated custom provider:

```toml
model_provider = "opencodex_local"

# Managed by opencodex-account-importer: local-route begin
[model_providers.opencodex_local]
name = "OpenCodex Local"
base_url = "http://127.0.0.1:10100/v1"
wire_api = "responses"
requires_openai_auth = false
# Managed by opencodex-account-importer: local-route end
```

The transform uses exact begin/end markers for the managed table. It never treats an unmarked `model_providers.opencodex_local` table as its own. A conflicting unmarked table fails closed with a useful error instead of being overwritten.

The root `model_provider` key cannot live inside a marked table. On first enable, the controller records the previous root provider value, or records that no value existed, in a permission-restricted state file under the importer's Application Support directory. It then atomically sets the root value to `opencodex_local` before the first TOML table.

Reconciliation follows these rules:

- If the managed table is absent, add it.
- If the managed table differs, replace only the marked block.
- If root `model_provider` is absent or still names the previously recorded provider, set it to `opencodex_local`.
- If root `model_provider` was changed by the user to a third value after enablement, report a conflict and do not fight the user.
- Preserve `openai_base_url`, `model_catalog_json`, `codex_local_access`, project entries, features, plugins, MCP settings, comments, and ordering outside the managed root key/block.
- Compare the complete output before writing. An already-correct file is not rewritten, which prevents a LaunchAgent watch loop.

Every changed `config.toml` is written atomically after a timestamped backup. Backups contain configuration only and are created with user-only permissions. They do not contain imported account tokens.

## Proxy Lifecycle

Enabling local mode performs this order:

1. Locate the `opencodex` executable without guessing an incomplete Finder `PATH`.
2. Confirm the configured server host is loopback (`127.0.0.1`, `localhost`, or `::1`). Refuse no-login mode for non-loopback binding.
3. Install or update OpenCodex's supported per-user background service.
4. Wait for the configured loopback `/healthz` endpoint using condition polling with a bounded timeout.
5. Confirm `/v1/models` returns a non-empty catalog without sending an OpenAI bearer token.
6. Apply the managed Codex configuration.
7. Install and load the route reconciler LaunchAgent.
8. Run route verification.

If the proxy cannot become healthy, the controller does not switch Codex's active provider. This prevents a successful-looking installation that leaves Codex unusable.

The LaunchAgent has `RunAtLoad` enabled and watches `~/.codex/config.toml`. Its executable is the absolute installed importer path. Reconciliation is idempotent, writes no logs containing credentials, and emits only status/error codes suitable for a small rotating local log.

The existing OpenCodex shim is not required. Route status reports this explicitly with `codexAutostartShimRequired: false`; the feature does not patch or depend on files under `/Applications/ChatGPT.app`.

## Model Catalog and Routing

OpenCodex remains responsible for creating and updating `~/.codex/opencodex-catalog.json`. The importer does not duplicate the catalog or hard-code model IDs.

Codex uses the OpenCodex catalog for its picker, but sends all selected model IDs through the active `opencodex_local` provider. This includes native-looking GPT IDs and routed IDs such as the current Grok and Gemini entries. OpenCodex then chooses the actual provider and account. Verification also requires `model_catalog_json` to reference the catalog file that was checked.

Generic verification reports the model families present without exposing credentials. On this machine, release acceptance additionally requires at least one model in each of these families after a fresh Codex restart:

- GPT/OpenAI
- Grok/xAI
- Gemini/Google Antigravity

Missing families are a failed local acceptance check, but the public tool does not require every user to configure all three providers.

## CLI and macOS Workflow

The CLI exposes one route command group:

```text
ocx-import route enable
ocx-import route status
ocx-import route reconcile
ocx-import route verify
ocx-import route disable
```

`enable` is explicit. A normal JSON import never activates or changes routing.

The macOS application installer offers local mode as part of installation and enables it after the user accepts installation. The one-click account workflow uses this order after a successful import:

1. Verify the imported OpenCodex account store.
2. Restart OpenCodex when available.
3. Wait for health after restart.
4. Reconcile the no-login route.
5. Verify route, catalog, and model-family visibility.

Dialogs contain only counts, provider/model-family names, backup locations, and health results. They never display tokens, account IDs, emails, or raw JSON.

## Disable and Recovery

`route disable` unloads and removes only the importer-owned LaunchAgent, removes only the marked provider block, and restores the previously recorded root provider when the current value is still `opencodex_local`.

If the user changed the active provider after enablement, disable removes the managed block but preserves the user's new root value. The original `codex_local_access` table remains available throughout.

Disable does not stop OpenCodex, uninstall the importer, delete account-pool credentials, or modify Codex authentication files. Those are separate operations.

Malformed TOML, missing markers, duplicate managed blocks, unexpected provider conflicts, non-loopback proxy binding, or a failed backup all stop before writing.

## Security

- No imported credential participates in route configuration.
- No token, email, account ID, or source JSON is logged.
- No-login mode is allowed only for an intentional loopback OpenCodex endpoint.
- Config and state files use user-only permissions.
- Writes are atomic and preceded by backups.
- External commands are invoked with argument arrays, not shell interpolation.
- The controller never edits the OpenCodex package, Codex binary, or application bundle.
- Unsupported OpenCodex/Codex layouts fail closed.

## Testing

- Pure transform tests cover insertion, idempotence, CRLF/LF preservation, conflicting unmarked tables, duplicate markers, root-key replacement, fallback-table preservation, and disable restoration.
- Controller tests use temporary Codex/OpenCodex homes and injected process/network adapters. They never use real `~/.codex` or `~/.opencodex`.
- Lifecycle tests cover unhealthy proxy refusal, loopback validation, service failure, bounded health polling, empty catalogs, and successful enablement.
- LaunchAgent tests validate absolute paths, escaping, `RunAtLoad`, watch paths, permissions, idempotence, and unload/removal.
- Workflow tests prove restart occurs before reconcile and route verification occurs last.
- Verification tests cover `requires_openai_auth = false`, active provider, catalog presence, and model-family classification.
- Existing CPA, Cockpit Tools, Sub2API, Antigravity, Team/K12 identity, and account-store tests remain passing.
- Package smoke and secret scanning include all new scripts, plist templates, fixtures, and documentation.

## Acceptance Criteria

- A fresh Codex start reaches the workspace without asking for GPT/OpenAI login.
- Codex's active provider is `opencodex_local` and its base URL is `http://127.0.0.1:10100/v1`.
- OpenCodex is healthy as a user service before the route is activated.
- The existing `codex_local_access` provider remains intact and can be selected manually as a fallback.
- Running OpenCodex restart/sync followed by reconciliation leaves `opencodex_local` active.
- Logging out of Codex or removing Codex's OpenAI auth is not required for local-mode operation.
- After restarting Codex, this machine exposes and can route at least one GPT, one Grok, and one Gemini model through OpenCodex.
- Disabling local mode restores the prior default provider without deleting account-pool data or authentication files.
- Full tests, package smoke, secret scan, isolated macOS workflow smoke, and post-restart local verification pass before release.
