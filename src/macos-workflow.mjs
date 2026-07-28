import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { extname } from "node:path";
import { spawnSync } from "node:child_process";

export class SafeWorkflowError extends Error {
  constructor(message, code) {
    super(String(message).slice(0, 500));
    this.name = "SafeWorkflowError";
    this.code = code;
  }
}

const SAFE_IMPORT_DETAIL_CODES = new Set([
  "CODEX_ACCOUNT_ALIAS_INVALID",
  "EMPTY_ANTIGRAVITY",
  "EMPTY_SUB2API",
  "IDENTITY_MISMATCH",
  "INVALID_ANTIGRAVITY_ROW",
  "INVALID_COCKPIT_SHAPE",
  "INVALID_CODEX_SHAPE",
  "INVALID_CPA_SHAPE",
  "INVALID_EXPIRY",
  "INVALID_FIELD_TYPE",
  "INVALID_FORMAT",
  "INVALID_SUB2API_ROW",
  "MISSING_ACCOUNT_ID",
  "MISSING_EMAIL",
  "MISSING_EXPIRY",
  "MISSING_FIELD",
  "MISSING_IDENTITY",
  "NOT_CODEX_FORMAT",
  "NOT_CPA_CODEX",
  "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRED",
  "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRY_REQUIRED",
  "SUB2API_OPENAI_REFRESH_TOKEN_REQUIRED",
  "TOKEN_IDENTITY_MISMATCH",
  "UNKNOWN_FORMAT",
  "UNKNOWN_SUB2API_PROVIDER",
  "USER_IDENTITY_MISMATCH",
]);

function redactFailureDetail(value, forbiddenValues = []) {
  let result = String(value || "");
  for (const forbidden of forbiddenValues) {
    if (typeof forbidden === "string" && forbidden.length > 0) {
      result = result.replaceAll(forbidden, "<redacted-path>");
    }
  }
  return result
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "<redacted-email>")
    .replace(/rt\.[^\s"'`]+/g, "<redacted-refresh-token>")
    .replace(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<redacted-jwt>")
    .replace(/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, "<redacted-api-key>")
    .slice(0, 300);
}

function safeImportFailureDetail(stderr, forbiddenValues = []) {
  let report;
  try {
    report = JSON.parse(stderr);
  } catch {
    return "";
  }
  if (!Array.isArray(report?.errors)) return "";
  const details = [];
  for (const issue of report.errors) {
    if (!SAFE_IMPORT_DETAIL_CODES.has(issue?.code) || typeof issue?.error !== "string") continue;
    const message = redactFailureDetail(issue.error, forbiddenValues).trim();
    if (message) details.push(`${message} [${issue.code}]`);
    if (details.length === 2) break;
  }
  return [...new Set(details)].join("\n");
}

const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

function positiveTimeout(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 50 && number <= 600_000 ? number : null;
}

function commandTimeoutMs(requestedTimeoutMs) {
  const requested = positiveTimeout(requestedTimeoutMs) ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const environmentLimit = positiveTimeout(process.env.OCX_IMPORT_COMMAND_TIMEOUT_MS);
  return environmentLimit == null ? requested : Math.min(requested, environmentLimit);
}

function defaultRun(command, args, runOptions = {}) {
  const captureOutput = runOptions.captureOutput !== false;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: captureOutput ? ["ignore", "pipe", "pipe"] : ["ignore", "ignore", "ignore"],
    shell: false,
    timeout: commandTimeoutMs(runOptions.timeoutMs),
    killSignal: "SIGKILL",
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    timedOut: result.error?.code === "ETIMEDOUT",
  };
}

function parseJson(stdout, code, message) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new SafeWorkflowError(message, code);
  }
}

function runJson(run, command, args, code, message, runOptions) {
  const result = run(command, args, runOptions);
  if (result.status !== 0) {
    if (result.timedOut) {
      throw new SafeWorkflowError(`${message}\n原因: 后台命令执行超时，应用已停止等待`, code);
    }
    const detail = safeImportFailureDetail(result.stderr, args);
    throw new SafeWorkflowError(detail ? `${message}\n原因: ${detail}` : message, code);
  }
  return parseJson(result.stdout, code, message);
}

function defaultSleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function proxyHealth(options) {
  const result = options.run(options.opencodexPath, ["health", "--json"], { timeoutMs: 2_000 });
  if (result.status !== 0) return null;
  try {
    const report = JSON.parse(result.stdout);
    return report?.ok === true
      ? { pid: Number.isInteger(report.pid) ? report.pid : null }
      : null;
  } catch {
    return null;
  }
}

function waitForProxyStopped(options) {
  for (let attempt = 0; attempt < options.healthAttempts; attempt += 1) {
    if (!proxyHealth(options)) return true;
    if (attempt + 1 < options.healthAttempts) options.sleep(options.healthIntervalMs);
  }
  return false;
}

function waitForProxyRestart(options, previousPid) {
  for (let attempt = 0; attempt < options.healthAttempts; attempt += 1) {
    const health = proxyHealth(options);
    if (health && (previousPid == null || health.pid == null || health.pid !== previousPid)) return health;
    if (attempt + 1 < options.healthAttempts) options.sleep(options.healthIntervalMs);
  }
  return null;
}

function inputMode(inputPath) {
  if (!existsSync(inputPath)) {
    throw new SafeWorkflowError("选择的文件或文件夹不存在", "INPUT_MISSING");
  }
  const stat = statSync(inputPath);
  if (stat.isDirectory()) return "--dir";
  if (stat.isFile() && extname(inputPath).toLowerCase() === ".json") return "--file";
  throw new SafeWorkflowError("请选择一个 JSON 文件或文件夹", "INPUT_UNSUPPORTED");
}

function sourceFormats(report) {
  return [...new Set(
    (Array.isArray(report?.imported) ? report.imported : [])
      .map((row) => typeof row?.sourceFormat === "string" ? row.sourceFormat : "")
      .filter(Boolean),
  )].sort();
}

function accessOnlyCount(report) {
  return (Array.isArray(report?.imported) ? report.imported : [])
    .filter((row) => row?.refreshable === false)
    .length;
}

function stopProxyBeforeImport(options) {
  if (!options.opencodexPath) return { state: "unavailable", wasRunning: false, previousPid: null };
  const health = proxyHealth(options);
  if (!health) return { state: "not-running", wasRunning: false, previousPid: null };
  options.run(options.opencodexPath, ["service", "stop"], {
    timeoutMs: 8_000,
    captureOutput: false,
  });
  if (!waitForProxyStopped(options)) {
    throw new SafeWorkflowError(
      "OpenCodex 正在运行，但无法在写入前安全停止；未执行正式导入",
      "PROXY_STOP_FAILED",
    );
  }
  return { state: "stopped", wasRunning: true, previousPid: health.pid };
}

function bestEffortRestart(options, lifecycle) {
  if (!lifecycle.wasRunning || !options.opencodexPath) return;
  try {
    options.run(options.opencodexPath, ["service", "start"], {
      timeoutMs: 8_000,
      captureOutput: false,
    });
  } catch { /* best effort */ }
}

function liveAccountFingerprint(provider, id) {
  return createHash("sha256")
    .update(`opencodex-live-account:${provider}\0${id}`)
    .digest("hex");
}

function verifyLiveAccounts(options, imported) {
  const rows = Array.isArray(imported?.imported) ? imported.imported : [];
  const expected = rows
    .map((row) => typeof row?.targetAccountFingerprint === "string" ? row.targetAccountFingerprint : "")
    .filter(Boolean);
  if (expected.length !== rows.length) {
    throw new SafeWorkflowError(
      "导入结果缺少实时账号校验标识",
      "LIVE_ACCOUNT_FINGERPRINT_MISSING",
    );
  }
  const attempts = Number.isInteger(options.liveAccountAttempts) && options.liveAccountAttempts > 0
    ? options.liveAccountAttempts
    : 20;
  const intervalMs = Number.isInteger(options.liveAccountIntervalMs) && options.liveAccountIntervalMs >= 0
    ? options.liveAccountIntervalMs
    : 250;
  let readableListObserved = false;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const response = options.run(
      options.opencodexPath,
      ["account", "list", "--json", "--all"],
      { timeoutMs: 1_000 },
    );
    if (response.status === 0) {
      try {
        const live = JSON.parse(response.stdout);
        if (Array.isArray(live?.accounts)) {
          readableListObserved = true;
          const actual = new Set(
            live.accounts
              .filter((row) => typeof row?.provider === "string" && typeof row?.id === "string")
              .map((row) => liveAccountFingerprint(row.provider, row.id)),
          );
          if (expected.every((fingerprint) => actual.has(fingerprint))) return;
        }
      } catch { /* retry while OpenCodex finishes loading its account store */ }
    }
    if (attempt + 1 < attempts) options.sleep(intervalMs);
  }
  if (readableListObserved) {
    throw new SafeWorkflowError(
      "账号已写入，但运行中的 OpenCodex 未加载本次导入记录",
      "LIVE_ACCOUNT_VERIFY_FAILED",
    );
  }
  throw new SafeWorkflowError(
    "账号已写入，但无法读取运行中的 OpenCodex 账号列表",
    "LIVE_ACCOUNT_LIST_FAILED",
  );
}

function restartProxyAfterImport(options, result, lifecycle, imported) {
  if (!options.opencodexPath) return { ...result, restart: "unavailable", route: "skipped" };
  if (!lifecycle.wasRunning) return { ...result, restart: "not-running", route: "skipped" };

  options.run(options.opencodexPath, ["service", "start"], {
    timeoutMs: 8_000,
    captureOutput: false,
  });
  if (!waitForProxyRestart(options, lifecycle.previousPid)) {
    throw new SafeWorkflowError(
      "账号已写入并通过文件验证，但 OpenCodex 服务重新启动失败",
      "PROXY_RESTART_FAILED",
    );
  }
  verifyLiveAccounts(options, imported);
  if (!options.routeEnabled) return { ...result, restart: "restarted", route: "disabled" };

  try {
    runJson(
      options.run,
      options.nodePath,
      [options.cliPath, "route", "reconcile"],
      "ROUTE_RECONCILE_FAILED",
      "OpenCodex 服务已重载，但本地路由恢复失败",
      { timeoutMs: 5_000 },
    );
    const routeReport = runJson(
      options.run,
      options.nodePath,
      [options.cliPath, "route", "verify"],
      "ROUTE_VERIFY_FAILED",
      "OpenCodex 服务已重载，但本地路由验证失败",
      { timeoutMs: 8_000 },
    );
    return {
      ...result,
      restart: "restarted",
      route: "verified",
      modelFamilies: routeReport.modelFamilies || { gpt: false, grok: false, gemini: false },
    };
  } catch {
    return { ...result, restart: "restarted", route: "failed" };
  }
}

export function runMacImportWorkflow(rawOptions) {
  const options = {
    run: defaultRun,
    routeEnabled: false,
    healthAttempts: 20,
    healthIntervalMs: 250,
    liveAccountAttempts: 20,
    liveAccountIntervalMs: 250,
    sleep: defaultSleep,
    ...rawOptions,
  };
  if (!options.inputPath || !options.cliPath || !options.nodePath) {
    throw new SafeWorkflowError("macOS 导入参数不完整", "WORKFLOW_ARGUMENTS_INVALID");
  }
  const mode = inputMode(options.inputPath);
  const baseArgs = [options.cliPath, mode, options.inputPath];
  const importTimeoutMs = mode === "--dir" ? 120_000 : 30_000;
  const dryRun = runJson(
    options.run,
    options.nodePath,
    [...baseArgs, "--dry-run"],
    "DRY_RUN_FAILED",
    "导出文件校验失败，未写入 OpenCodex",
    { timeoutMs: importTimeoutMs },
  );
  if (!Array.isArray(dryRun.imported) || dryRun.imported.length === 0) {
    throw new SafeWorkflowError("未识别到可导入账号，未写入 OpenCodex", "DRY_RUN_EMPTY");
  }

  const lifecycle = stopProxyBeforeImport(options);
  let imported;
  let verified;
  try {
    imported = runJson(
      options.run,
      options.nodePath,
      baseArgs,
      "IMPORT_FAILED",
      "正式导入失败；请检查 OpenCodex 配置权限",
      { timeoutMs: importTimeoutMs },
    );
    verified = runJson(
      options.run,
      options.nodePath,
      [options.cliPath, "--verify"],
      "VERIFY_FAILED",
      `导入已写入，但 OpenCodex 验证未通过。备份: ${imported.backupPath || "未生成"}`,
      { timeoutMs: 30_000 },
    );
  } catch (error) {
    bestEffortRestart(options, lifecycle);
    throw error;
  }
  if (!verified.ok) {
    throw new SafeWorkflowError(
      `导入已写入，但 OpenCodex 验证未通过。备份: ${imported.backupPath || "未生成"}`,
      "VERIFY_FAILED",
    );
  }

  const accessOnly = accessOnlyCount(imported) || accessOnlyCount(dryRun);
  const result = {
    imported: Array.isArray(imported.imported) ? imported.imported.length : dryRun.imported.length,
    formats: sourceFormats(imported).length > 0 ? sourceFormats(imported) : sourceFormats(dryRun),
    backupPath: imported.backupPath || null,
    verified: true,
    ...(accessOnly > 0 ? { accessOnly } : {}),
  };
  return restartProxyAfterImport(options, result, lifecycle, imported);
}

function reloadLabel(value) {
  return {
    restarted: "已重载",
    failed: "失败（账号导入已验证）",
    "not-running": "未运行",
    unavailable: "不可用",
  }[value] || "未执行";
}

function routeLabel(value) {
  return {
    verified: "已验证",
    failed: "失败",
    skipped: "未执行",
    disabled: "未启用",
  }[value] || "未执行";
}

export function formatMacResult(result) {
  const families = result.modelFamilies || {};
  const familyText = [
    families.gpt ? "GPT" : null,
    families.grok ? "Grok" : null,
    families.gemini ? "Gemini" : null,
  ].filter(Boolean).join(", ") || "未验证";
  return [
    `导入账号: ${Number(result.imported) || 0}`,
    Number(result.accessOnly) > 0 ? `短期账号: ${Number(result.accessOnly)}（缺少刷新凭据，到期后需重新导入）` : null,
    `来源格式: ${(result.formats || []).join(", ") || "未知"}`,
    `备份: ${result.backupPath || "未生成"}`,
    `OpenCodex 验证: ${result.verified ? "通过" : "未通过"}`,
    `代理服务: ${reloadLabel(result.restart)}`,
    `路由: ${routeLabel(result.route)}`,
    `模型族: ${familyText}`,
  ].filter(Boolean).join("\n");
}
