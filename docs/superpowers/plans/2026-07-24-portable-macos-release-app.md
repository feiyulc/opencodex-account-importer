# Portable macOS Release App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and publish a portable macOS Finder application whose runtime paths are discovered on the user's Mac and whose GitHub Release contains a verified `.app.zip` plus SHA-256 checksum.

**Architecture:** Keep `runMacImportWorkflow` as the only account-import workflow. Add a portable AppleScript template that derives bundled runtime paths from `path to me`, and add a focused Node release builder that stages the allow-listed runtime, compiles and ad-hoc signs the app, scans it for secrets or developer paths, creates a normalized zip, and writes its checksum.

**Tech Stack:** Node.js 20+ ESM, AppleScript/`osacompile`, macOS `codesign`, Info-ZIP, Node test runner, GitHub CLI.

---

## File Map

- Create `assets/OpenCodex Account Importer Portable.applescript`: Finder handlers and current-machine path discovery for the portable app.
- Create `src/macos-release-builder.mjs`: release layout, allow-listed runtime staging, app compilation, safety scan, signing, deterministic archive, and checksum.
- Create `bin/ocx-import-build-macos.mjs`: small CLI wrapper for the release builder.
- Create `test/macos-release-builder.test.mjs`: pure and isolated release-builder tests.
- Create `scripts/smoke-macos-release.mjs`: real macOS build, extraction, signature, bundle-runtime import, and relocation smoke test.
- Modify `package.json`: version `0.4.0`, builder bin, syntax/build/check scripts, and published files.
- Modify `package-lock.json`: version `0.4.0` and bin metadata.
- Modify `.gitignore`: exclude generated `dist/` release artifacts.
- Modify `.github/workflows/ci.yml`: run real portable-app smoke on macOS matrix jobs only.
- Modify `README.md`: direct Release download, Gatekeeper, checksum, prerequisites, and CLI fallback.
- Modify `CHANGELOG.md`: portable macOS application release entry.

### Task 1: Portable AppleScript Path Discovery

**Files:**
- Create: `assets/OpenCodex Account Importer Portable.applescript`
- Create: `test/macos-release-builder.test.mjs`
- Create: `src/macos-release-builder.mjs`

- [ ] **Step 1: Write the failing template tests**

Create tests that load the portable template and assert runtime discovery is bundle-relative, executable discovery is user-relative, and no build-machine path placeholders exist:

```js
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderPortableAppleScript } from "../src/macos-release-builder.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const template = readFileSync(
  join(root, "assets", "OpenCodex Account Importer Portable.applescript"),
  "utf8",
);

test("portable script derives runtime from its own app bundle", () => {
  const script = renderPortableAppleScript(template, { routeEnabled: true });
  assert.match(script, /path to me/);
  assert.match(script, /Contents\/Resources\/runtime\/bin\/ocx-import-macos\.mjs/);
  assert.match(script, /Contents\/Resources\/runtime\/bin\/ocx-import\.mjs/);
  assert.match(script, /path to home folder/);
  assert.match(script, /OCX_NODE_PATH/);
  assert.match(script, /OCX_OPEN_CODEX_PATH/);
  assert.doesNotMatch(script, /\/Users\/feiyu|__ROUTE_FLAG__/);
});

test("portable script keeps Finder selection and drag handlers", () => {
  const script = renderPortableAppleScript(template, { routeEnabled: true });
  assert.match(script, /on run/);
  assert.match(script, /choose file of type \{"public\.json"\}/);
  assert.match(script, /choose folder/);
  assert.match(script, /on open droppedItems/);
  assert.match(script, /quoted form of inputPath/);
});
```

- [ ] **Step 2: Run the focused tests and verify the missing-module failure**

Run:

```bash
node --test test/macos-release-builder.test.mjs
```

Expected: FAIL because `src/macos-release-builder.mjs` and the portable template do not exist.

- [ ] **Step 3: Add the minimal renderer and portable AppleScript**

Start `src/macos-release-builder.mjs` with a renderer that replaces only a route placeholder and rejects unreplaced placeholders:

```js
export class MacosReleaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MacosReleaseError";
    this.code = code;
  }
}

export function renderPortableAppleScript(template, { routeEnabled = true } = {}) {
  const script = String(template).replaceAll(
    "__ROUTE_FLAG__",
    routeEnabled ? "--route" : "",
  );
  if (/__[A-Z0-9_]+__/.test(script)) {
    throw new MacosReleaseError("portable AppleScript 含未替换变量", "APP_TEMPLATE_INVALID");
  }
  return script;
}
```

Create the AppleScript with these bounded handlers:

```applescript
property routeFlag : "__ROUTE_FLAG__"

on appResourcesPath()
  set appPath to POSIX path of (path to me)
  return appPath & "Contents/Resources/"
end appResourcesPath

on firstExecutable(candidates)
  repeat with candidatePath in candidates
    if candidatePath is not "" then
      try
        do shell script "/usr/bin/test -x " & quoted form of candidatePath
        return candidatePath as text
      end try
    end if
  end repeat
  return ""
end firstExecutable

on resolveNodePath()
  set homePath to POSIX path of (path to home folder)
  set overridePath to system attribute "OCX_NODE_PATH"
  set directPath to my firstExecutable({overridePath, homePath & ".hermes/node/bin/node", homePath & ".volta/bin/node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"})
  if directPath is not "" then return directPath
  try
    return do shell script "/bin/zsh -lc " & quoted form of "command -v node"
  on error
    return ""
  end try
end resolveNodePath

on resolveOpenCodexPath()
  set homePath to POSIX path of (path to home folder)
  set overridePath to system attribute "OCX_OPEN_CODEX_PATH"
  set directPath to my firstExecutable({overridePath, homePath & ".local/bin/opencodex", homePath & ".hermes/node/bin/opencodex", "/opt/homebrew/bin/opencodex", "/usr/local/bin/opencodex"})
  if directPath is not "" then return directPath
  try
    return do shell script "/bin/zsh -lc " & quoted form of "command -v opencodex"
  on error
    return ""
  end try
end resolveOpenCodexPath
```

The existing `on run`, `on open`, and `runImport` handlers derive `runnerPath` and `cliPath` from `appResourcesPath()`, reject a missing Node path with `需要安装 Node.js 20 或更高版本`, and append `--opencodex` only when resolution returned a validated executable.

- [ ] **Step 4: Run focused tests and syntax-check the template**

Run:

```bash
node --test test/macos-release-builder.test.mjs
/usr/bin/osacompile -o /tmp/ocx-portable-template-test.app assets/'OpenCodex Account Importer Portable.applescript'
rm -rf /tmp/ocx-portable-template-test.app
```

Expected: tests PASS and `osacompile` exits `0`.

- [ ] **Step 5: Commit the path-discovery unit**

```bash
git add assets/'OpenCodex Account Importer Portable.applescript' src/macos-release-builder.mjs test/macos-release-builder.test.mjs
git commit -m "feat: add portable macOS path discovery"
```

### Task 2: Release Bundle Builder

**Files:**
- Modify: `src/macos-release-builder.mjs`
- Modify: `test/macos-release-builder.test.mjs`
- Create: `bin/ocx-import-build-macos.mjs`

- [ ] **Step 1: Write failing builder tests**

Add tests for platform refusal, runtime allow-list staging, versioned artifact names, and safety scanning:

```js
import {
  buildPortableMacosRelease,
  copyReleaseRuntime,
  scanReleaseTree,
} from "../src/macos-release-builder.mjs";

const roots = [];
test.afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function temporaryRoot() {
  const path = mkdtempSync(join(tmpdir(), "ocx-macos-release-test-"));
  roots.push(path);
  return path;
}

test("release builder rejects non-macOS platforms", () => {
  assert.throws(
    () => buildPortableMacosRelease({ platform: "win32", sourceRoot: root }),
    { code: "MACOS_REQUIRED" },
  );
});

test("release runtime copies only package, bin, and src", () => {
  const work = temporaryRoot();
  const runtime = join(work, "runtime");
  copyReleaseRuntime(root, runtime);
  assert.equal(existsSync(join(runtime, "package.json")), true);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import.mjs")), true);
  assert.equal(existsSync(join(runtime, "src", "parsers.mjs")), true);
  assert.equal(existsSync(join(runtime, "test")), false);
  assert.equal(existsSync(join(runtime, ".opencodex")), false);
});

test("release safety scan rejects developer paths and credential patterns", () => {
  const work = temporaryRoot();
  writeFileSync(join(work, "unsafe.txt"), "/Users/feiyu/private");
  assert.throws(
    () => scanReleaseTree(work, { forbiddenPaths: ["/Users/feiyu"] }),
    { code: "RELEASE_CONTENT_UNSAFE" },
  );
});
```

- [ ] **Step 2: Run tests and verify the missing-export failures**

Run:

```bash
node --test test/macos-release-builder.test.mjs
```

Expected: FAIL because the builder functions are not implemented.

- [ ] **Step 3: Implement staging, compile, signing, normalized zip, and checksum**

Implement these public interfaces:

```js
export function copyReleaseRuntime(sourceRoot, runtimeRoot) {}

export function scanReleaseTree(root, { forbiddenPaths = [] } = {}) {}

export function buildPortableMacosRelease({
  platform = process.platform,
  sourceRoot,
  outputRoot,
  buildHome = homedir(),
  run = defaultRun,
} = {}) {}
```

The implementation must:

1. Read and validate the current semantic version from `package.json`; use that version for artifact names without hard-coding a release number in the builder.
2. Remove and recreate `outputRoot` without following symlinks.
3. Compile the rendered template into `OpenCodex Account Importer.app` in a temporary directory.
4. Copy only `package.json`, `bin`, and `src` into `Contents/Resources/runtime`.
5. Copy the rendered source to `Contents/Resources/OpenCodex Account Importer.applescript`.
6. Run `codesign --force --deep --sign - <app>` and then `codesign --verify --deep --strict <app>`.
7. Recursively scan regular files as UTF-8, UTF-16LE, and UTF-16BE for the build home, `__PLACEHOLDER__` values, OpenAI refresh/API/JWT patterns, private keys, GitHub tokens, and npm tokens.
8. Normalize every staged mtime to `2000-01-01T00:00:00Z`.
9. Create `OpenCodex-Account-Importer-macOS-v0.4.0.zip` with `/usr/bin/zip -X` using a lexically sorted entry list and `shell: false`.
10. Write `OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256` as `<hex>  <filename>\n`.
11. Return `{ appPath, zipPath, checksumPath, version }`.

Create the executable CLI wrapper:

```js
#!/usr/bin/env node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPortableMacosRelease } from "../src/macos-release-builder.mjs";

const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)));
try {
  const result = buildPortableMacosRelease({
    sourceRoot,
    outputRoot: join(sourceRoot, "dist"),
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(String(error.message || "macOS release 构建失败").slice(0, 500));
  process.exit(1);
}
```

- [ ] **Step 4: Run builder tests and inspect artifacts**

Run:

```bash
node --test test/macos-release-builder.test.mjs
node bin/ocx-import-build-macos.mjs
unzip -Z1 dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip
shasum -a 256 -c dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256
```

Expected: tests PASS; zip lists one `OpenCodex Account Importer.app` bundle; checksum reports `OK`.

- [ ] **Step 5: Commit the release builder**

```bash
git add src/macos-release-builder.mjs test/macos-release-builder.test.mjs bin/ocx-import-build-macos.mjs assets/'OpenCodex Account Importer Portable.applescript'
git commit -m "feat: build portable macOS release app"
```

### Task 3: Real macOS Relocation and Import Smoke

**Files:**
- Create: `scripts/smoke-macos-release.mjs`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `.gitignore`
- Modify: `.github/workflows/ci.yml`

- [ ] **Step 1: Write the real smoke script**

The script must skip with a clear message on non-macOS. On macOS it must build into a temporary output directory, unzip into a different temporary directory containing spaces and non-ASCII characters, and run the bundled workflow with an isolated `OPENCODEX_HOME`:

```js
const extractedApp = join(extractRoot, "移动 后", "OpenCodex Account Importer.app");
const runtime = join(extractedApp, "Contents", "Resources", "runtime");
const result = spawnSync(process.execPath, [
  join(runtime, "bin", "ocx-import-macos.mjs"),
  "--input", inputPath,
  "--cli", join(runtime, "bin", "ocx-import.mjs"),
], {
  encoding: "utf8",
  env: { ...process.env, OPENCODEX_HOME: targetRoot },
  stdio: ["ignore", "pipe", "pipe"],
  shell: false,
});
assert.equal(result.status, 0, result.stderr);
assert.match(result.stdout, /导入账号: 1/);
assert.match(result.stdout, /OpenCodex 验证: 通过/);
```

Also run:

```js
run("/usr/bin/codesign", ["--verify", "--deep", "--strict", extractedApp]);
const decompiled = run("/usr/bin/osadecompile", [extractedApp]);
assert.match(decompiled, /path to me/);
assert.doesNotMatch(decompiled, new RegExp(escapeRegex(homedir())));
```

The fixture uses only placeholder credentials and the script asserts stdout/stderr do not contain the placeholder email or refresh token.

- [ ] **Step 2: Add package and CI commands**

Update package metadata to version `0.4.0`, add the builder bin to `bin`/`files`, add `src/macos-release-builder.mjs` and the builder CLI to `check:syntax`, and add:

```json
{
  "scripts": {
    "build:macos-release": "node bin/ocx-import-build-macos.mjs",
    "check:macos-release": "node scripts/smoke-macos-release.mjs"
  }
}
```

Add `dist/` to `.gitignore` so generated application bundles and archives cannot be committed accidentally.

Add a macOS-only CI step after the existing smoke steps:

```yaml
- if: runner.os == 'macOS'
  run: npm run check:macos-release
```

- [ ] **Step 3: Run the full local verification**

Run:

```bash
npm run check
npm run check:package
npm run check:macos-app
npm run check:macos-release
npm pack --dry-run
```

Expected: all commands exit `0`; the test count increases beyond `98`; package smoke sees the new builder bin; macOS release smoke confirms signature, relocation, isolated import, and redacted output.

- [ ] **Step 4: Commit smoke and package integration**

```bash
git add scripts/smoke-macos-release.mjs package.json package-lock.json .gitignore .github/workflows/ci.yml
git commit -m "test: verify portable macOS release bundle"
```

### Task 4: Public Download Documentation

**Files:**
- Modify: `README.md`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Add direct-download instructions**

Document the exact Release page and artifact name:

```markdown
### 下载 macOS 应用

从 [Releases](https://github.com/feiyulc/opencodex-account-importer/releases/latest) 下载：

- `OpenCodex-Account-Importer-macOS-v0.4.0.zip`
- `OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256`

解压后把 `OpenCodex Account Importer.app` 拖入“应用程序”。首次打开未公证版本时，在 Finder 中右键应用并选择“打开”。应用会在当前 Mac 上自动寻找 Node.js、OpenCodex、用户 Home、`.codex` 和 `.opencodex`，不会使用发布者电脑的路径。
```

Include `shasum -a 256 -c ...sha256`, Node.js 20+/OpenCodex prerequisites, Finder drag/drop usage, and the existing `npm install -g ... && ocx-import-install-macos` fallback for LaunchAgent installation.

- [ ] **Step 2: Add the `0.4.0` changelog entry**

```markdown
## 0.4.0 - 2026-07-24

- Publish a portable macOS Finder application with bundled importer runtime.
- Resolve app, user-home, Node.js, OpenCodex, Codex, and OpenCodex account paths on the user's Mac at runtime.
- Add signed-bundle, relocation, isolated-import, secret-scan, zip, and checksum verification.
```

- [ ] **Step 3: Re-run documentation and secret checks**

Run:

```bash
npm run check:secrets
git diff --check
```

Expected: secret scan passes and `git diff --check` prints nothing.

- [ ] **Step 4: Commit documentation**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: publish macOS app download instructions"
```

### Task 5: Release Acceptance and GitHub Publication

**Files:**
- Generated, not committed: `dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip`
- Generated, not committed: `dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256`

- [ ] **Step 1: Run final clean-tree verification and build**

Run:

```bash
git diff --check
npm ci --ignore-scripts
npm run check
npm run check:package
npm run check:macos-app
npm run check:macos-release
npm run build:macos-release
shasum -a 256 -c dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256
```

Expected: every command exits `0` and the checksum reports `OK`.

- [ ] **Step 2: Inspect the exact release contents**

Run:

```bash
unzip -Z1 dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip
scan_root="$(mktemp -d)"
unzip -q dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip -d "$scan_root"
node --input-type=module -e 'import { scanReleaseTree } from "./src/macos-release-builder.mjs"; scanReleaseTree(process.argv[1], { forbiddenPaths: [process.env.HOME] });' "$scan_root"
rm -rf "$scan_root"
```

Expected: one top-level app bundle, no account/config files, no credential patterns, and no developer home path.

- [ ] **Step 3: Push main and create the immutable tag**

```bash
git push origin main
git tag -a v0.4.0 -m "Release v0.4.0"
git push origin v0.4.0
```

Expected: main and tag push successfully without rewriting any earlier tag.

- [ ] **Step 4: Wait for CI and CodeQL before publishing the Release**

Run:

```bash
gh run list --repo feiyulc/opencodex-account-importer --limit 10
```

Wait until the `v0.4.0` and `main` Node 20/22 Linux/macOS/Windows matrices and main CodeQL run all report `success`. A failed run stops publication and requires a new patch tag after a fix.

- [ ] **Step 5: Create the GitHub Release and upload both assets**

Run:

```bash
gh release create v0.4.0 \
  dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip \
  dist/OpenCodex-Account-Importer-macOS-v0.4.0.zip.sha256 \
  --repo feiyulc/opencodex-account-importer \
  --title "OpenCodex Account Importer v0.4.0" \
  --generate-notes \
  --verify-tag
```

Expected: the public Release URL is returned and both assets are visible.

- [ ] **Step 6: Download and re-verify the published artifact**

Download the asset into a new temporary directory with `gh release download v0.4.0`, verify SHA-256 again, extract it, run `codesign --verify --deep --strict`, and rerun the isolated bundled-runtime smoke. The downloaded bytes must match the local checksum.

- [ ] **Step 7: Update this Mac and report the final state**

Install the released app into `~/Applications` only after the downloaded asset passes. Confirm `ocx-import --version`, `ocx-import route status`, `ocx-import route verify --require-families gpt,grok,gemini`, and `ocx-import --verify`. Report the Release URL, checksum, CI/CodeQL conclusions, local versions, route provider, and account count without identities.
