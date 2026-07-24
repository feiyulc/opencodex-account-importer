import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

export const ROUTE_AGENT_LABEL = "com.opencodex-account-importer.route-reconciler";

export class MacosRouteAgentError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MacosRouteAgentError";
    this.code = code;
  }
}

function assertMacos(platform) {
  if (platform !== "darwin") {
    throw new MacosRouteAgentError("此功能仅支持 macOS", "MACOS_REQUIRED");
  }
}

function xml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function defaultRun(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  return { status: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function resolvedOptions(raw = {}) {
  const home = raw.home || homedir();
  const supportRoot = join(home, "Library", "Application Support", "OpenCodex Account Importer");
  return {
    platform: process.platform,
    uid: typeof process.getuid === "function" ? process.getuid() : 0,
    home,
    run: defaultRun,
    launchctlPath: "/bin/launchctl",
    plistPath: join(home, "Library", "LaunchAgents", `${ROUTE_AGENT_LABEL}.plist`),
    logPath: join(supportRoot, "logs", "route-reconciler.log"),
    ...raw,
  };
}

export function buildRouteAgentPlist({
  nodePath,
  cliPath,
  codexExecutable,
  codexConfigPath,
  logPath,
}) {
  const args = [nodePath, cliPath, "route", "reconcile"]
    .map((value) => `    <string>${xml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ROUTE_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OCX_IMPORT_CODEX_EXECUTABLE</key>
    <string>${xml(codexExecutable)}</string>
  </dict>
  <key>WatchPaths</key>
  <array>
    <string>${xml(codexConfigPath)}</string>
  </array>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
</dict>
</plist>
`;
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, content, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
  chmodSync(path, 0o600);
}

export function installRouteAgent(rawOptions = {}) {
  const options = resolvedOptions(rawOptions);
  assertMacos(options.platform);
  if (!options.nodePath || !options.cliPath || !options.codexExecutable || !options.codexConfigPath) {
    throw new MacosRouteAgentError("LaunchAgent 路径参数不完整", "ROUTE_AGENT_ARGUMENTS_INVALID");
  }
  mkdirSync(dirname(options.logPath), { recursive: true, mode: 0o700 });
  const plist = buildRouteAgentPlist(options);
  atomicWrite(options.plistPath, plist);
  options.run(options.launchctlPath, ["bootout", `gui/${options.uid}`, options.plistPath]);
  const bootstrap = options.run(options.launchctlPath, ["bootstrap", `gui/${options.uid}`, options.plistPath]);
  if (bootstrap.status !== 0) {
    throw new MacosRouteAgentError("路由自动修复 LaunchAgent 加载失败", "ROUTE_AGENT_BOOTSTRAP_FAILED");
  }
  return { active: true, plistPath: options.plistPath, logPath: options.logPath };
}

export function routeAgentStatus(rawOptions = {}) {
  const options = resolvedOptions(rawOptions);
  assertMacos(options.platform);
  const result = options.run(options.launchctlPath, ["print", `gui/${options.uid}/${ROUTE_AGENT_LABEL}`]);
  return { active: result.status === 0, plistPath: options.plistPath };
}

export function removeRouteAgent(rawOptions = {}) {
  const options = resolvedOptions(rawOptions);
  assertMacos(options.platform);
  const bootout = options.run(
    options.launchctlPath,
    ["bootout", `gui/${options.uid}`, options.plistPath],
  );
  if (bootout.status !== 0) {
    const loaded = options.run(
      options.launchctlPath,
      ["print", `gui/${options.uid}/${ROUTE_AGENT_LABEL}`],
    );
    if (loaded.status === 0) {
      throw new MacosRouteAgentError(
        "路由自动修复 LaunchAgent 卸载失败",
        "ROUTE_AGENT_BOOTOUT_FAILED",
      );
    }
  }
  if (existsSync(options.plistPath)) {
    unlinkSync(options.plistPath);
  }
  return { active: false, plistPath: options.plistPath };
}
