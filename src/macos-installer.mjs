import {
  accessSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  constants as fsConstants,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

export class MacosInstallerError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MacosInstallerError";
    this.code = code;
  }
}

function appleScriptString(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

export function renderAppleScript(template, paths) {
  const replacements = {
    __NODE_PATH__: paths.nodePath,
    __RUNNER_PATH__: paths.runnerPath,
    __CLI_PATH__: paths.cliPath,
    __OPENCODEX_PATH__: paths.opencodexPath || "",
    __ROUTE_FLAG__: paths.routeEnabled ? "--route" : "",
  };
  let script = template;
  for (const [placeholder, value] of Object.entries(replacements)) {
    script = script.replaceAll(placeholder, appleScriptString(value));
  }
  return script;
}

function defaultRun(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  return { status: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

export function replacePair(
  { temporaryRuntime, runtimePath, temporaryApp, appPath },
  { rename = renameSync } = {},
) {
  const suffix = `.previous-${process.pid}`;
  const runtimeBackup = `${runtimePath}${suffix}`;
  const appBackup = `${appPath}${suffix}`;
  rmSync(runtimeBackup, { recursive: true, force: true });
  rmSync(appBackup, { recursive: true, force: true });
  const hadRuntime = existsSync(runtimePath);
  const hadApp = existsSync(appPath);
  let runtimeBackedUp = false;
  let appBackedUp = false;
  try {
    if (hadRuntime) {
      rename(runtimePath, runtimeBackup);
      runtimeBackedUp = true;
    }
    if (hadApp) {
      rename(appPath, appBackup);
      appBackedUp = true;
    }
    rename(temporaryRuntime, runtimePath);
    rename(temporaryApp, appPath);
  } catch (error) {
    if (runtimeBackedUp) {
      rmSync(runtimePath, { recursive: true, force: true });
      if (existsSync(runtimeBackup)) rename(runtimeBackup, runtimePath);
    }
    if (appBackedUp) {
      rmSync(appPath, { recursive: true, force: true });
      if (existsSync(appBackup)) rename(appBackup, appPath);
    }
    throw error;
  }
  rmSync(runtimeBackup, { recursive: true, force: true });
  rmSync(appBackup, { recursive: true, force: true });
}

function assertExecutable(path, label) {
  try {
    accessSync(path, fsConstants.X_OK);
  } catch {
    throw new MacosInstallerError(`${label} 不可执行`, "EXECUTABLE_NOT_FOUND");
  }
}

export function installMacosApp(rawOptions = {}) {
  const options = {
    platform: process.platform,
    home: homedir(),
    nodePath: process.execPath,
    opencodexPath: "",
    enableRoute: true,
    run: defaultRun,
    osacompilePath: "/usr/bin/osacompile",
    ...rawOptions,
  };
  if (options.platform !== "darwin") {
    throw new MacosInstallerError("此安装器仅支持 macOS", "MACOS_REQUIRED");
  }
  if (!options.sourceRoot) {
    throw new MacosInstallerError("缺少安装源目录", "INSTALL_SOURCE_MISSING");
  }
  const sourceRoot = resolve(options.sourceRoot);
  assertExecutable(options.nodePath, "Node.js");
  assertExecutable(options.osacompilePath, "osacompile");

  const supportRoot = join(options.home, "Library", "Application Support", "OpenCodex Account Importer");
  const runtimePath = join(supportRoot, "runtime");
  const appPath = join(options.home, "Applications", "OpenCodex Account Importer.app");
  const temporaryRuntime = join(supportRoot, `.runtime-${process.pid}`);
  const temporaryApp = join(options.home, "Applications", `.OpenCodex Account Importer-${process.pid}.app`);
  const scriptPath = join(supportRoot, `.OpenCodex Account Importer-${process.pid}.applescript`);
  mkdirSync(supportRoot, { recursive: true, mode: 0o700 });
  chmodSync(supportRoot, 0o700);
  mkdirSync(dirname(appPath), { recursive: true, mode: 0o700 });
  rmSync(temporaryRuntime, { recursive: true, force: true });
  rmSync(temporaryApp, { recursive: true, force: true });

  try {
    mkdirSync(temporaryRuntime, { recursive: true, mode: 0o700 });
    for (const relative of ["package.json", "bin", "src"]) {
      cpSync(join(sourceRoot, relative), join(temporaryRuntime, relative), {
        recursive: true,
        force: true,
      });
    }
    const template = readFileSync(join(sourceRoot, "assets", "OpenCodex Account Importer.applescript"), "utf8");
    const script = renderAppleScript(template, {
      nodePath: options.nodePath,
      runnerPath: join(runtimePath, "bin", "ocx-import-macos.mjs"),
      cliPath: join(runtimePath, "bin", "ocx-import.mjs"),
      opencodexPath: options.opencodexPath,
      routeEnabled: options.enableRoute,
    });
    writeFileSync(scriptPath, script, { mode: 0o600 });
    const compile = options.run(options.osacompilePath, ["-o", temporaryApp, scriptPath]);
    if (compile.status !== 0 || !existsSync(join(temporaryApp, "Contents", "MacOS", "droplet"))) {
      throw new MacosInstallerError("Finder 应用编译失败", "APP_COMPILE_FAILED");
    }
    replacePair({ temporaryRuntime, runtimePath, temporaryApp, appPath });
  } finally {
    rmSync(temporaryRuntime, { recursive: true, force: true });
    rmSync(temporaryApp, { recursive: true, force: true });
    rmSync(scriptPath, { force: true });
  }

  let route = "disabled";
  if (options.enableRoute) {
    const cliPath = join(runtimePath, "bin", "ocx-import.mjs");
    const enabled = options.run(options.nodePath, [cliPath, "route", "enable"]);
    if (enabled.status !== 0) {
      throw new MacosInstallerError("应用已安装，但 OpenCodex 本地路由启用失败", "ROUTE_ENABLE_FAILED");
    }
    route = "enabled";
  }

  return { appPath, runtimePath, route };
}
