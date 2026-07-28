import test from "node:test";
import assert from "node:assert/strict";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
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
  macosReleaseArchiveName,
  renderPortableAppleScript,
  scanReleaseTree,
  validateNodeRuntimeSource,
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

test("portable script prefers the bundled Node runtime", () => {
  const template = readFileSync(templatePath, "utf8");
  const script = renderPortableAppleScript(template, { routeEnabled: true });

  assert.match(script, /runtime\/node\/bin\/node/);
  assert.ok(
    script.indexOf("runtime/node/bin/node") < script.indexOf("OCX_NODE_PATH"),
    "bundled Node must be checked before every external override",
  );
});

test("portable script keeps Finder selection and drag handlers", () => {
  const template = readFileSync(templatePath, "utf8");
  const script = renderPortableAppleScript(template, { routeEnabled: true });

  assert.match(script, /on run/);
  assert.match(script, /choose file of type \{"public\.json"\}/);
  assert.match(script, /choose folder/);
  assert.match(script, /on open droppedItems/);
  assert.match(script, /quoted form of inputPath/);
  assert.match(script, /display notification "正在校验、导入并重载 OpenCodex/);
  assert.match(script, /property routeFlag : "--route"/);
});

test("release builder rejects non-macOS platforms", () => {
  assert.throws(
    () => buildPortableMacosRelease({ platform: "win32", sourceRoot: repositoryRoot }),
    { code: "MACOS_REQUIRED" },
  );
});

test("release artifact name declares its CPU architecture", () => {
  assert.equal(
    macosReleaseArchiveName("0.4.4", "arm64"),
    "OpenCodex-Account-Importer-macOS-arm64-v0.4.4.zip",
  );
  assert.equal(
    macosReleaseArchiveName("0.4.4", "x64"),
    "OpenCodex-Account-Importer-macOS-x64-v0.4.4.zip",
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

test("release runtime embeds a real executable Node binary", () => {
  const work = temporaryRoot();
  const runtime = join(work, "runtime");

  copyReleaseRuntime(repositoryRoot, runtime, { nodeExecutable: process.execPath });

  const bundledNode = join(runtime, "node", "bin", "node");
  assert.equal(existsSync(bundledNode), true);
  assert.equal(lstatSync(bundledNode).isSymbolicLink(), false);
  accessSync(bundledNode, fsConstants.X_OK);
});

test("Node runtime validation requires Node 20+, matching architecture, and system dylibs", () => {
  const runFor = ({
    version = "v22.22.2",
    fileArch = "arm64",
    fileOutput,
    dylib = "/usr/lib/libSystem.B.dylib",
  } = {}) => (
    (command, args) => {
      if (command === process.execPath) return { status: 0, stdout: `${version}\n`, stderr: "" };
      if (command === "/usr/bin/file") {
        const stdout = args?.[0] === "-b"
          ? `Mach-O 64-bit executable ${fileArch}\n`
          : fileOutput || `node: Mach-O 64-bit executable ${fileArch}\n`;
        return { status: 0, stdout, stderr: "" };
      }
      if (command === "/usr/bin/otool") return { status: 0, stdout: `node:\n\t${dylib} (compatibility version 1.0.0, current version 1.0.0)\n`, stderr: "" };
      return { status: 1, stdout: "", stderr: "unexpected command" };
    }
  );

  assert.deepEqual(
    validateNodeRuntimeSource(process.execPath, { architecture: "arm64", run: runFor() }),
    { version: "22.22.2", architecture: "arm64" },
  );
  assert.throws(
    () => validateNodeRuntimeSource(process.execPath, { architecture: "arm64", run: runFor({ version: "v18.20.0" }) }),
    { code: "NODE_RUNTIME_INVALID" },
  );
  assert.throws(
    () => validateNodeRuntimeSource(process.execPath, { architecture: "arm64", run: runFor({ fileArch: "x86_64" }) }),
    { code: "NODE_RUNTIME_INVALID" },
  );
  assert.throws(
    () => validateNodeRuntimeSource(process.execPath, { architecture: "arm64", run: runFor({ dylib: "/opt/homebrew/opt/icu4c/lib/libicu.dylib" }) }),
    { code: "NODE_RUNTIME_INVALID" },
  );
  assert.throws(
    () => validateNodeRuntimeSource(process.execPath, {
      architecture: "x64",
      run: runFor({ fileOutput: "/tmp/x86_64/node: Mach-O 64-bit executable arm64\n" }),
    }),
    { code: "NODE_RUNTIME_INVALID" },
  );
  assert.throws(
    () => validateNodeRuntimeSource(process.execPath, {
      architecture: "arm64",
      run: runFor({ dylib: "/usr/lib/../../opt/homebrew/lib/libicu.dylib" }),
    }),
    { code: "NODE_RUNTIME_INVALID" },
  );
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

test("release safety scan accepts a clean Mach-O at the exact bundled Node path", () => {
  const root = temporaryRoot();
  const bundledNode = join(root, "runtime", "node", "bin", "node");
  mkdirSync(join(root, "runtime", "node", "bin"), { recursive: true });
  writeFileSync(bundledNode, Buffer.concat([
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
    Buffer.from("safe-bundled-runtime"),
  ]));

  assert.deepEqual(scanReleaseTree(root, { forbiddenPaths: [repositoryRoot] }), { ok: true });
});

test("release safety scan accepts the actual bundled Node on macOS", {
  skip: process.platform !== "darwin",
}, () => {
  const root = temporaryRoot();
  const bundledNode = join(root, "runtime", "node", "bin", "node");
  mkdirSync(join(root, "runtime", "node", "bin"), { recursive: true });
  copyFileSync(process.execPath, bundledNode);
  chmodSync(bundledNode, 0o755);

  assert.deepEqual(scanReleaseTree(root, { forbiddenPaths: [repositoryRoot] }), { ok: true });
});

test("release safety scan does not exempt unrelated Mach-O files", () => {
  const root = temporaryRoot();
  const binary = Buffer.concat([
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
    Buffer.from(`rt.${"B".repeat(40)}`),
  ]);
  writeFileSync(join(root, "untrusted-tool"), binary);

  assert.throws(() => scanReleaseTree(root), { code: "RELEASE_CONTENT_UNSAFE" });
});

test("release safety scan rejects credentials embedded in the bundled Node path", () => {
  const root = temporaryRoot();
  const bundledNode = join(root, "runtime", "node", "bin", "node");
  mkdirSync(join(root, "runtime", "node", "bin"), { recursive: true });
  writeFileSync(bundledNode, Buffer.concat([
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
    Buffer.from(`safe-prefix rt.${"C".repeat(40)} safe-suffix`),
  ]));

  assert.throws(() => scanReleaseTree(root), { code: "RELEASE_CONTENT_UNSAFE" });
});

test("release safety scan grants the Node exemption only at the exact bundled path", () => {
  const root = temporaryRoot();
  const fakeBundledNode = join(root, "evil", "runtime", "node", "bin", "node");
  mkdirSync(dirname(fakeBundledNode), { recursive: true });
  writeFileSync(fakeBundledNode, Buffer.concat([
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
    Buffer.from("__UNREPLACED_PLACEHOLDER__"),
  ]));

  assert.throws(() => scanReleaseTree(root), { code: "RELEASE_CONTENT_UNSAFE" });
});
