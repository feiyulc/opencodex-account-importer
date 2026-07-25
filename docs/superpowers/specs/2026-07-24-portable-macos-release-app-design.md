# Portable macOS Release App Design

Status: approved for implementation on 2026-07-24

## Context

The repository already provides a macOS Finder droplet, but the current installer compiles an AppleScript that embeds the installing user's absolute Node.js, runtime, and optional OpenCodex paths. The generated `.app` therefore works on the developer's machine but is not a valid public release artifact. GitHub currently exposes source archives only because no GitHub Release asset is produced.

The user wants a macOS-only downloadable application that has been tested locally before publication. The application must keep the existing strict JSON import behavior and no-login OpenCodex routing behavior, while remaining free of account data and developer-specific paths.

## Goals

- Produce a portable macOS `.app.zip` suitable for download from a GitHub Release.
- Keep the existing Finder workflows: double-click selection and one-file-or-folder drag-and-drop.
- Embed only the importer runtime required by the app; never embed accounts, JSON exports, tokens, or local OpenCodex state.
- Resolve the app's own runtime from its bundle at execution time rather than from a developer-specific Application Support path.
- Bundle a matching-architecture Node.js runtime and use it before any external fallback; resolve OpenCodex at runtime with a safe actionable message when unavailable.
- Preserve the current dry-run, formal import, verification, proxy restart, and route verification order.
- Keep the existing CLI installer available for users who prefer a user-local runtime and LaunchAgent installation.
- Publish a GitHub Release asset with a SHA-256 checksum and clear installation instructions.

## Non-Goals

- Bundling OpenCodex or any provider account data into the application.
- Code signing, notarization, or bypassing macOS Gatekeeper in this release.
- Creating a Windows or Linux GUI artifact.
- Changing supported JSON formats, identity rules, OpenCodex account persistence, or route semantics.
- Uploading a developer-built `.app` whose script contains `/Users/feiyu` or another machine-specific path.

## Release Artifact

The release build creates:

```text
dist/OpenCodex Account Importer.app
dist/OpenCodex-Account-Importer-macOS-<arm64|x64>-v<version>.zip
dist/OpenCodex-Account-Importer-macOS-<arm64|x64>-v<version>.zip.sha256
```

The zip contains exactly one application bundle at its top level. The application bundle contains:

```text
Contents/
  Info.plist
  MacOS/droplet
  Resources/
    OpenCodex Account Importer.applescript
    runtime/
      package.json
      bin/
      src/
```

The release artifact is generated from the checked-out source and a clean temporary staging directory. It is never generated from the installed application or from the user's `~/.codex`, `~/.opencodex`, Application Support, or account files.

## Portable Runtime Architecture

The existing workflow module remains the single implementation of import behavior. The release app supplies it with runtime paths resolved at invocation time.

Every machine-specific path is resolved on the user's Mac at runtime. No build-time user path is valid in the release artifact:

- The application root comes from AppleScript `path to me`.
- The bundled runtime root is derived as `Contents/Resources/runtime` under that application root.
- The input path comes from the Finder-selected or dropped alias.
- The current user home comes from the running process, not from a compiled string.
- OpenCodex account storage uses `OPENCODEX_HOME` only when the user explicitly sets it; otherwise the existing importer resolves the current user's `~/.opencodex`.
- Codex routing uses the current user's existing `~/.codex` defaults and explicit `OCX_IMPORT_*` overrides only when supplied.
- The app bundles a matching-architecture Node.js executable at `runtime/node/bin/node`; OpenCodex paths are discovered on the current machine. The build machine's absolute paths are never stored.

Path resolution must preserve spaces and non-ASCII characters. Each resolved path is validated for the expected file type and executable permission before use. A missing or ambiguous path produces a safe error rather than selecting a similarly named file.

The AppleScript stores no absolute developer paths. On each invocation it:

1. Resolves `path to me` and derives `Contents/Resources` from the application bundle.
2. Uses the bundled `runtime/bin/ocx-import-macos.mjs` and `runtime/bin/ocx-import.mjs` paths.
3. Uses `runtime/node/bin/node` first; `OCX_NODE_PATH`, common Homebrew/system paths, the current shell `PATH`, and Hermes are compatibility fallbacks only.
4. Searches for OpenCodex in `OCX_OPEN_CODEX_PATH` when explicitly set, common Homebrew/system paths, and the current shell `PATH`. An absent OpenCodex executable is reported as unavailable; it is never guessed from a random application bundle.
5. Executes the bundled workflow through Node with argument arrays represented as safely quoted shell arguments.

The bundled workflow passes its resolved Node path, CLI path, and optional OpenCodex path to the existing `runMacImportWorkflow` API. All output continues to use the existing redacted formatter and bounded error handling.

The release app does not install a LaunchAgent or copy the runtime into Application Support. Users who need automatic route reconciliation continue to use `ocx-import-install-macos` from the npm/GitHub package after installing the CLI. The portable app can still perform one-run route reconciliation when the local route is already configured and OpenCodex is available.

## Build Command

Add a macOS-only build command, for example:

```text
npm run build:macos-release
```

The build command must:

- Refuse to run on non-macOS platforms.
- Read the package version from `package.json`.
- Copy only the allow-listed runtime files (`package.json`, `bin`, and `src`) into the bundle.
- Compile the AppleScript with `osacompile`.
- Verify the resulting bundle contains `Contents/MacOS/droplet` and the expected runtime entry points.
- Scan the compiled script and bundle text for the developer home, absolute runtime placeholders, and unreplaced placeholders.
- Create a deterministic zip from the staging bundle and write a SHA-256 sidecar.
- Never read credential stores or source exports during the build.

The existing user-local installer remains unchanged in purpose, but its implementation may share the allow-list and runtime resolver helpers so the two build paths cannot drift.

## Error Handling

- If the bundled Node.js is missing and no fallback is available, report that the application bundle is incomplete and must be reinstalled.
- If OpenCodex is missing, complete dry-run and account verification only when possible, then report proxy restart/route verification as unavailable. The app must not claim local routing succeeded.
- If the input is not a JSON file or directory, preserve the existing safe input error.
- If dry-run, formal import, verification, restart, or route verification fails, preserve the existing stop/rollback semantics and show only redacted output.
- Any shell command must use safely quoted paths; no user-provided path is interpolated unquoted.

## Testing

### Unit and static tests

- Render the portable AppleScript with synthetic bundle paths and assert it contains no developer home, absolute runtime placeholders, or account-like values.
- Test runtime and executable candidate resolution with injected environment/PATH values.
- Test user homes and application paths containing spaces and non-ASCII characters.
- Test missing Node and missing OpenCodex errors without touching real user state.
- Verify the bundle allow-list excludes credentials, fixtures, `.codex`, `.opencodex`, and unrelated source files.

### Local macOS acceptance

- Build the release app on the current Mac with `npm run build:macos-release`.
- Run `codesign --verify --deep --strict` where available; report unsigned status separately from structural success.
- Copy the zip to a fresh temporary directory, unzip it, and verify the bundle runs from that location rather than from the source tree.
- Invoke the bundled runner with a safe synthetic JSON fixture and an isolated `OPENCODEX_HOME`; verify dry-run, formal import, and `--verify` without real credentials.
- Verify the Finder droplet entry point exists and the compiled AppleScript resolves `Contents/Resources/runtime` relative to the bundle.
- Run the full existing test, secret scan, package smoke, and macOS smoke suites.
- Confirm the produced zip and checksum contain no secrets or developer-specific paths.

## Documentation and Release

- Add a README section with the GitHub Release download link, unzip/open instructions, Node/OpenCodex prerequisites, Gatekeeper first-open note, checksum command, and a CLI fallback.
- Add a changelog entry for the portable macOS artifact.
- Create a GitHub Release for the new version, attach the zip and `.sha256` file, and leave source archives enabled.
- Do not attach the developer's existing Application Support runtime or any locally generated account/config files.

## Acceptance Criteria

- GitHub shows a macOS Release with the `.app.zip` and checksum assets.
- The downloaded zip contains one app bundle and no account/config files.
- A clean temporary extraction runs the Finder workflow with the bundled Node.js even when external Node paths are unavailable; OpenCodex remains optional for account-file writes and required for proxy reload/route verification.
- A synthetic import passes dry-run, formal write, and verification in an isolated home.
- No compiled script or release asset contains `/Users/feiyu`, unreplaced placeholders, tokens, emails, account IDs, or raw JSON.
- Moving the extracted app to a different directory or user home does not invalidate its runtime paths.
- Existing CLI behavior, all supported formats, local no-login routing, and the current test suites remain passing.
