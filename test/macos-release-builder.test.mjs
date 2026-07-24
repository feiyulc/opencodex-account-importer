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
import {
  buildPortableMacosRelease,
  copyReleaseRuntime,
  renderPortableAppleScript,
  scanReleaseTree,
} from "../src/macos-release-builder.mjs";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const templatePath = join(
  repositoryRoot,
  "assets",
  "OpenCodex Account Importer Portable.applescript",
);
const roots = [];

test.afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), "ocx-macos-release-test-"));
  roots.push(root);
  return root;
}

test("portable script derives runtime and user paths on the current Mac", () => {
  const template = readFileSync(templatePath, "utf8");
  const script = renderPortableAppleScript(template, { routeEnabled: true });

  assert.match(script, /path to me/);
  assert.match(script, /Contents\/Resources\//);
  assert.match(script, /runtime\/bin\/ocx-import-macos\.mjs/);
  assert.match(script, /runtime\/bin\/ocx-import\.mjs/);
  assert.match(script, /path to home folder/);
  assert.match(script, /OCX_NODE_PATH/);
  assert.match(script, /OCX_OPEN_CODEX_PATH/);
  assert.match(script, /OCX_CODEX_PATH/);
  assert.match(script, /homePath & "\.local\/bin\/node"/);
  assert.match(script, /set candidatePath to contents of candidateValue as text/);
  assert.match(script, /\/bin\/test/);
  assert.doesNotMatch(script, /\/usr\/bin\/test/);
  assert.match(script, /\.hermes\/node\/bin\/node/);
  assert.match(script, /\.local\/bin\/opencodex/);
  assert.match(script, /\.hermes\/node\/bin\/codex/);
  assert.match(script, /--codex/);
  assert.doesNotMatch(script, /\/Users\/feiyu|__ROUTE_FLAG__/);
});

test("portable script keeps Finder selection and drag handlers", () => {
  const template = readFileSync(templatePath, "utf8");
  const script = renderPortableAppleScript(template, { routeEnabled: true });

  assert.match(script, /on run/);
  assert.match(script, /choose file of type \{"public\.json"\}/);
  assert.match(script, /choose folder/);
  assert.match(script, /on open droppedItems/);
  assert.match(script, /quoted form of inputPath/);
  assert.match(script, /property routeFlag : "--route"/);
});

test("release builder rejects non-macOS platforms", () => {
  assert.throws(
    () => buildPortableMacosRelease({ platform: "win32", sourceRoot: repositoryRoot }),
    { code: "MACOS_REQUIRED" },
  );
});

test("release runtime copies only portable workflow dependencies", () => {
  const work = temporaryRoot();
  const runtime = join(work, "runtime");

  copyReleaseRuntime(repositoryRoot, runtime);

  assert.equal(existsSync(join(runtime, "package.json")), true);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import.mjs")), true);
  assert.equal(existsSync(join(runtime, "src", "parsers.mjs")), true);
  assert.equal(existsSync(join(runtime, "test")), false);
  assert.equal(existsSync(join(runtime, ".opencodex")), false);
  assert.equal(existsSync(join(runtime, "docs")), false);
  assert.equal(existsSync(join(runtime, "bin", "ocx-import-install-macos.mjs")), false);
  assert.equal(existsSync(join(runtime, "src", "macos-installer.mjs")), false);
  assert.equal(existsSync(join(runtime, "src", "macos-release-builder.mjs")), false);
});

test("release safety scan rejects developer paths and credential patterns", () => {
  const pathRoot = temporaryRoot();
  writeFileSync(join(pathRoot, "unsafe.txt"), "/Users/feiyu/private");
  assert.throws(
    () => scanReleaseTree(pathRoot, { forbiddenPaths: ["/Users/feiyu"] }),
    { code: "RELEASE_CONTENT_UNSAFE" },
  );

  const tokenRoot = temporaryRoot();
  writeFileSync(join(tokenRoot, "unsafe.txt"), `rt.${"A".repeat(40)}`);
  assert.throws(
    () => scanReleaseTree(tokenRoot),
    { code: "RELEASE_CONTENT_UNSAFE" },
  );
});
