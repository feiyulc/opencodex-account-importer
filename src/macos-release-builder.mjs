import { createHash } from "node:crypto";
import {
  accessSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
  constants as fsConstants,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const APP_NAME = "OpenCodex Account Importer.app";
const TEMPLATE_NAME = "OpenCodex Account Importer Portable.applescript";
const RENDERED_TEMPLATE_NAME = "OpenCodex Account Importer.applescript";
const RUNTIME_FILES = [
  "package.json",
  "bin/ocx-import.mjs",
  "bin/ocx-import-macos.mjs",
  "src/account-identity.mjs",
  "src/parsers.mjs",
  "src/opencodex-target.mjs",
  "src/codex-route-config.mjs",
  "src/codex-route-controller.mjs",
  "src/macos-route-agent.mjs",
  "src/macos-workflow.mjs",
];
const NORMALIZED_TIME = new Date("2000-01-01T00:00:00.000Z");
const CREDENTIAL_PATTERNS = [
  /rt\.[A-Za-z0-9_-]{20,}/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bnpm_[A-Za-z0-9]{20,}\b/g,
];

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
    throw new MacosReleaseError(
      "portable AppleScript 含未替换变量",
      "APP_TEMPLATE_INVALID",
    );
  }
  return script;
}

function requireRegularSource(path) {
  if (!existsSync(path)) {
    throw new MacosReleaseError("release runtime 来源缺失或不安全", "RELEASE_SOURCE_INVALID");
  }
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new MacosReleaseError("release runtime 来源缺失或不安全", "RELEASE_SOURCE_INVALID");
  }
}

export function copyReleaseRuntime(sourceRoot, runtimeRoot) {
  const source = resolve(sourceRoot);
  const destination = resolve(runtimeRoot);
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  for (const file of RUNTIME_FILES) {
    const from = join(source, file);
    const to = join(destination, file);
    requireRegularSource(from);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copyFileSync(from, to);
  }
  for (const required of [
    join(destination, "package.json"),
    join(destination, "bin", "ocx-import.mjs"),
    join(destination, "bin", "ocx-import-macos.mjs"),
    join(destination, "src", "parsers.mjs"),
  ]) {
    if (!existsSync(required)) {
      throw new MacosReleaseError("release runtime 文件不完整", "RELEASE_RUNTIME_INCOMPLETE");
    }
  }
  return destination;
}

function treeEntries(root) {
  const entries = [];
  const visit = (path) => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      throw new MacosReleaseError("release 不允许符号链接", "RELEASE_SYMLINK_FORBIDDEN");
    }
    entries.push({ path, info });
    if (info.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name));
    }
  };
  visit(resolve(root));
  return entries;
}

function utf16BeText(buffer) {
  const swapped = Buffer.alloc(buffer.length - (buffer.length % 2));
  for (let index = 0; index + 1 < buffer.length; index += 2) {
    swapped[index] = buffer[index + 1];
    swapped[index + 1] = buffer[index];
  }
  return swapped.toString("utf16le");
}

function textViews(buffer) {
  return [buffer.toString("utf8"), buffer.toString("utf16le"), utf16BeText(buffer)];
}

export function scanReleaseTree(root, { forbiddenPaths = [] } = {}) {
  const releaseRoot = resolve(root);
  for (const { path, info } of treeEntries(releaseRoot)) {
    if (!info.isFile()) continue;
    const buffer = readFileSync(path);
    const views = textViews(buffer);
    const unsafePath = forbiddenPaths
      .filter((value) => typeof value === "string" && value.length > 0)
      .some((value) => views.some((text) => text.includes(value)));
    const placeholder = views.some((text) => /__[A-Z][A-Z0-9_]+__/.test(text));
    const credential = views.some((text) => CREDENTIAL_PATTERNS.some((pattern) => {
      pattern.lastIndex = 0;
      return pattern.test(text);
    }));
    if (unsafePath || placeholder || credential) {
      throw new MacosReleaseError(
        `release 包含不安全内容: ${relative(releaseRoot, path) || basename(path)}`,
        "RELEASE_CONTENT_UNSAFE",
      );
    }
  }
  return { ok: true };
}

function defaultRun(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    ...options,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function requireExecutable(path, label) {
  try {
    accessSync(path, fsConstants.X_OK);
  } catch {
    throw new MacosReleaseError(`${label} 不可执行`, "RELEASE_TOOL_MISSING");
  }
}

function runChecked(run, command, args, options, code, message) {
  const result = run(command, args, options);
  if (result.status !== 0) throw new MacosReleaseError(message, code);
  return result;
}

function packageVersion(sourceRoot) {
  let value;
  try {
    value = JSON.parse(readFileSync(join(sourceRoot, "package.json"), "utf8")).version;
  } catch {
    throw new MacosReleaseError("无法读取 package.json 版本", "RELEASE_VERSION_INVALID");
  }
  if (typeof value !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value)) {
    throw new MacosReleaseError("package.json 版本不是有效 semver", "RELEASE_VERSION_INVALID");
  }
  return value;
}

function normalizeTimes(root) {
  const entries = treeEntries(root).sort((left, right) => right.path.length - left.path.length);
  for (const { path } of entries) utimesSync(path, NORMALIZED_TIME, NORMALIZED_TIME);
}

function zipEntryNames(outputRoot, appPath) {
  return treeEntries(appPath)
    .map(({ path, info }) => {
      const name = relative(outputRoot, path);
      return info.isDirectory() ? `${name}/` : name;
    })
    .sort();
}

export function buildPortableMacosRelease(rawOptions = {}) {
  const options = {
    platform: process.platform,
    buildHome: homedir(),
    run: defaultRun,
    osacompilePath: "/usr/bin/osacompile",
    codesignPath: "/usr/bin/codesign",
    zipPath: "/usr/bin/zip",
    routeEnabled: true,
    ...rawOptions,
  };
  if (options.platform !== "darwin") {
    throw new MacosReleaseError("release 应用只能在 macOS 构建", "MACOS_REQUIRED");
  }
  if (!options.sourceRoot || !options.outputRoot) {
    throw new MacosReleaseError("缺少 release 构建目录", "RELEASE_PATH_REQUIRED");
  }
  const sourceRoot = resolve(options.sourceRoot);
  const outputRoot = resolve(options.outputRoot);
  if (sourceRoot === outputRoot || outputRoot === "/") {
    throw new MacosReleaseError("release 输出目录不安全", "RELEASE_OUTPUT_UNSAFE");
  }
  for (const [path, label] of [
    [options.osacompilePath, "osacompile"],
    [options.codesignPath, "codesign"],
    [options.zipPath, "zip"],
  ]) requireExecutable(path, label);

  const version = packageVersion(sourceRoot);
  const archiveName = `OpenCodex-Account-Importer-macOS-v${version}.zip`;
  const work = mkdtempSync(join(tmpdir(), "ocx-macos-release-"));
  const scriptPath = join(work, RENDERED_TEMPLATE_NAME);
  const stagedApp = join(work, APP_NAME);

  rmSync(outputRoot, { recursive: true, force: true });
  mkdirSync(outputRoot, { recursive: true, mode: 0o700 });
  try {
    const template = readFileSync(join(sourceRoot, "assets", TEMPLATE_NAME), "utf8");
    const script = renderPortableAppleScript(template, { routeEnabled: options.routeEnabled });
    writeFileSync(scriptPath, script, { mode: 0o600 });
    runChecked(
      options.run,
      options.osacompilePath,
      ["-o", stagedApp, scriptPath],
      {},
      "APP_COMPILE_FAILED",
      "portable macOS 应用编译失败",
    );
    if (!existsSync(join(stagedApp, "Contents", "MacOS", "droplet"))) {
      throw new MacosReleaseError("portable macOS 应用结构不完整", "APP_COMPILE_FAILED");
    }

    const resourcesRoot = join(stagedApp, "Contents", "Resources");
    mkdirSync(resourcesRoot, { recursive: true });
    copyReleaseRuntime(sourceRoot, join(resourcesRoot, "runtime"));
    writeFileSync(join(resourcesRoot, RENDERED_TEMPLATE_NAME), script, { mode: 0o600 });

    const appPath = join(outputRoot, APP_NAME);
    cpSync(stagedApp, appPath, { recursive: true, force: true, dereference: false });
    scanReleaseTree(appPath, { forbiddenPaths: [options.buildHome] });
    runChecked(
      options.run,
      options.codesignPath,
      ["--force", "--deep", "--sign", "-", appPath],
      {},
      "APP_SIGN_FAILED",
      "portable macOS 应用签名失败",
    );
    runChecked(
      options.run,
      options.codesignPath,
      ["--verify", "--deep", "--strict", appPath],
      {},
      "APP_SIGN_VERIFY_FAILED",
      "portable macOS 应用签名验证失败",
    );
    scanReleaseTree(appPath, { forbiddenPaths: [options.buildHome] });
    normalizeTimes(appPath);

    const archivePath = join(outputRoot, archiveName);
    runChecked(
      options.run,
      options.zipPath,
      ["-X", "-q", archivePath, ...zipEntryNames(outputRoot, appPath)],
      { cwd: outputRoot },
      "APP_ARCHIVE_FAILED",
      "portable macOS 应用压缩失败",
    );
    const digest = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
    const checksumPath = `${archivePath}.sha256`;
    writeFileSync(checksumPath, `${digest}  ${basename(archivePath)}\n`, { mode: 0o600 });
    return { appPath, zipPath: archivePath, checksumPath, version, sha256: digest };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
