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

function defaultRun(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function parseJson(stdout, code, message) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new SafeWorkflowError(message, code);
  }
}

function runJson(run, command, args, code, message) {
  const result = run(command, args);
  if (result.status !== 0) {
    const detail = safeImportFailureDetail(result.stderr, args);
    throw new SafeWorkflowError(detail ? `${message}\n原因: ${detail}` : message, code);
  }
  return parseJson(result.stdout, code, message);
}

function defaultSleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function proxyHealthy(options) {
  const result = options.run(options.opencodexPath, ["health", "--json"]);
  if (result.status !== 0) return false;
  try {
    return JSON.parse(result.stdout)?.ok === true;
  } catch {
    return false;
  }
}

function waitForProxyHealth(options) {
  for (let attempt = 0; attempt < options.healthAttempts; attempt += 1) {
    if (proxyHealthy(options)) return true;
    if (attempt + 1 < options.healthAttempts) options.sleep(options.healthIntervalMs);
  }
  return false;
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

function tryProxyReload(options, result) {
  if (!options.opencodexPath) return { ...result, restart: "unavailable", route: "skipped" };
  if (!proxyHealthy(options)) return { ...result, restart: "not-running", route: "skipped" };

  const reload = options.run(options.opencodexPath, ["service"]);
  if (reload.status !== 0) return { ...result, restart: "failed", route: "skipped" };
  if (!waitForProxyHealth(options)) return { ...result, restart: "failed", route: "skipped" };
  if (!options.routeEnabled) return { ...result, restart: "restarted", route: "disabled" };

  try {
    runJson(
      options.run,
      options.nodePath,
      [options.cliPath, "route", "reconcile"],
      "ROUTE_RECONCILE_FAILED",
      "OpenCodex 服务已重载，但本地路由恢复失败",
    );
    const routeReport = runJson(
      options.run,
      options.nodePath,
      [options.cliPath, "route", "verify"],
      "ROUTE_VERIFY_FAILED",
      "OpenCodex 服务已重载，但本地路由验证失败",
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
    sleep: defaultSleep,
    ...rawOptions,
  };
  if (!options.inputPath || !options.cliPath || !options.nodePath) {
    throw new SafeWorkflowError("macOS 导入参数不完整", "WORKFLOW_ARGUMENTS_INVALID");
  }
  const mode = inputMode(options.inputPath);
  const baseArgs = [options.cliPath, mode, options.inputPath];
  const dryRun = runJson(
    options.run,
    options.nodePath,
    [...baseArgs, "--dry-run"],
    "DRY_RUN_FAILED",
    "导出文件校验失败，未写入 OpenCodex",
  );
  if (!Array.isArray(dryRun.imported) || dryRun.imported.length === 0) {
    throw new SafeWorkflowError("未识别到可导入账号，未写入 OpenCodex", "DRY_RUN_EMPTY");
  }

  const imported = runJson(
    options.run,
    options.nodePath,
    baseArgs,
    "IMPORT_FAILED",
    "正式导入失败；请检查 OpenCodex 配置权限",
  );
  const verified = runJson(
    options.run,
    options.nodePath,
    [options.cliPath, "--verify"],
    "VERIFY_FAILED",
    `导入已写入，但 OpenCodex 验证未通过。备份: ${imported.backupPath || "未生成"}`,
  );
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
  return tryProxyReload(options, result);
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
