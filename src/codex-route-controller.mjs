import {
  accessSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  constants as fsConstants,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, delimiter } from "node:path";
import { spawnSync } from "node:child_process";
import {
  ROUTE_PROVIDER,
  applyLocalRoute,
  disableLocalRoute,
  inspectLocalRoute,
} from "./codex-route-config.mjs";

export class CodexRouteControllerError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "CodexRouteControllerError";
    this.code = code;
  }
}

function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8"));
}

function findExecutable(name, pathValue = process.env.PATH || "") {
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Continue searching PATH entries.
    }
  }
  return name;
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

async function defaultRequestJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function defaultStateRoot(home) {
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "OpenCodex Account Importer");
  }
  return join(home, ".local", "share", "opencodex-account-importer");
}

export function defaultRouteOptions(overrides = {}) {
  const home = homedir();
  const codexHome = join(home, ".codex");
  const opencodexHome = join(home, ".opencodex");
  const stateRoot = defaultStateRoot(home);
  return {
    codexConfigPath: join(codexHome, "config.toml"),
    opencodexConfigPath: join(opencodexHome, "config.json"),
    catalogPath: join(codexHome, "opencodex-catalog.json"),
    routeStatePath: join(stateRoot, "route-state.json"),
    backupRoot: join(stateRoot, "backups"),
    opencodexExecutable: findExecutable("opencodex"),
    codexExecutable: findExecutable("codex"),
    run: defaultRun,
    requestJson: defaultRequestJson,
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    now: () => new Date(),
    healthAttempts: 20,
    healthIntervalMs: 250,
    configAttempts: 20,
    configIntervalMs: 250,
    ...overrides,
  };
}

function opencodexEndpoint(options) {
  const config = readJson(options.opencodexConfigPath, {});
  const hostname = String(config?.hostname || "127.0.0.1").trim().toLowerCase();
  const port = Number.isInteger(config?.port) && config.port > 0 ? config.port : 10100;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
    throw new CodexRouteControllerError(
      "OpenCodex 未绑定到回环地址，拒绝启用免登录模式",
      "NON_LOOPBACK_NO_LOGIN",
    );
  }
  const host = hostname === "::1" ? "[::1]" : hostname;
  return { hostname, port, baseUrl: `http://${host}:${port}` };
}

function providerBaseUrl(endpoint) {
  return `${endpoint.baseUrl}/v1`;
}

function rootTomlString(content, key) {
  const lines = String(content).replaceAll("\r\n", "\n").split("\n");
  const rootLines = lines.slice(0, lines.findIndex((line) => /^\s*\[/.test(line)) < 0
    ? lines.length
    : lines.findIndex((line) => /^\s*\[/.test(line)));
  const pattern = new RegExp(`^\\s*${key}\\s*=\\s*(["'])(.*)\\1\\s*(?:#.*)?$`);
  const match = rootLines.map((line) => line.match(pattern)).find(Boolean);
  if (!match) return null;
  if (match[1] === "'") return match[2];
  try {
    return JSON.parse(`"${match[2]}"`);
  } catch {
    return null;
  }
}

function parseDoctor(stdout) {
  const start = stdout.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    return null;
  }
}

async function runDoctor(options) {
  const result = await options.run(options.codexExecutable, ["doctor", "--json"]);
  const report = parseDoctor(result.stdout || "");
  return { result, report };
}

function configCheckOk(doctor) {
  return doctor?.report?.checks?.["config.load"]?.status === "ok";
}

async function requireValidCodexConfig(options, { attempts = 1, intervalMs = 0 } = {}) {
  const totalAttempts = Math.max(1, Number.isInteger(attempts) ? attempts : 1);
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    const doctor = await runDoctor(options);
    if (configCheckOk(doctor)) return doctor;
    if (attempt + 1 < totalAttempts) await options.sleep(intervalMs);
  }
  throw new CodexRouteControllerError("Codex 当前配置无法解析", "CODEX_CONFIG_INVALID");
}

function requireCatalogFile(options) {
  if (!existsSync(options.catalogPath)) {
    throw new CodexRouteControllerError(
      "未找到 OpenCodex 模型目录文件",
      "ROUTE_CATALOG_MISSING",
    );
  }
}

function postRouteDoctorOk(doctor) {
  const config = doctor?.report?.checks?.["config.load"];
  const auth = doctor?.report?.checks?.["auth.credentials"];
  return config?.status === "ok"
    && config?.details?.["model provider"] === ROUTE_PROVIDER
    && auth?.details?.["model provider requires OpenAI auth"] === "false";
}

function ensurePrivateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function atomicWrite(path, content) {
  ensurePrivateDirectory(dirname(path));
  const temporary = join(dirname(path), `.${Date.now()}-${process.pid}.tmp`);
  try {
    writeFileSync(temporary, content, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
    chmodSync(path, 0o600);
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

function timestamp(now) {
  return now.toISOString().replace(/[:.]/g, "-");
}

function backupConfig(options) {
  ensurePrivateDirectory(options.backupRoot);
  const base = join(options.backupRoot, `codex-route-${timestamp(options.now())}`);
  let directory = base;
  let suffix = 1;
  while (existsSync(directory)) {
    directory = `${base}-${suffix}`;
    suffix += 1;
  }
  ensurePrivateDirectory(directory);
  copyFileSync(options.codexConfigPath, join(directory, "config.toml"));
  chmodSync(join(directory, "config.toml"), 0o600);
  return directory;
}

function readState(options) {
  const state = readJson(options.routeStatePath, null);
  if (!state) return null;
  if (state.schemaVersion !== 1) {
    throw new CodexRouteControllerError("不支持的路由状态版本", "ROUTE_STATE_UNSUPPORTED");
  }
  return state;
}

function previousCatalogPathForState(state, options) {
  if (!state) return undefined;
  // Route states written before 0.4.5 had no previousCatalogPath. Those
  // versions only enabled when Codex already referenced this exact catalog,
  // so preserving the managed path is the deterministic migration.
  return Object.hasOwn(state, "previousCatalogPath")
    ? state.previousCatalogPath
    : options.catalogPath;
}

function writeState(options, state) {
  atomicWrite(options.routeStatePath, `${JSON.stringify(state, null, 2)}\n`);
}

async function waitForHealth(options, endpoint) {
  for (let attempt = 0; attempt < options.healthAttempts; attempt += 1) {
    try {
      const health = await options.requestJson(`${endpoint.baseUrl}/healthz`);
      if (health?.status === "ok") return health;
    } catch {}
    if (attempt + 1 < options.healthAttempts) await options.sleep(options.healthIntervalMs);
  }
  throw new CodexRouteControllerError(
    "OpenCodex 本地服务未就绪",
    "OPENCODEX_UNHEALTHY",
  );
}

async function fetchModels(options, endpoint) {
  let response;
  try {
    response = await options.requestJson(`${endpoint.baseUrl}/v1/models`);
  } catch {
    throw new CodexRouteControllerError("无法读取 OpenCodex 模型目录", "OPENCODEX_MODELS_UNAVAILABLE");
  }
  const modelIds = Array.isArray(response?.data)
    ? response.data.map((row) => typeof row?.id === "string" ? row.id : "").filter(Boolean)
    : [];
  if (modelIds.length === 0) {
    throw new CodexRouteControllerError("OpenCodex 模型目录为空", "OPENCODEX_MODELS_EMPTY");
  }
  return modelIds;
}

export function classifyModelFamilies(modelIds) {
  const ids = Array.isArray(modelIds) ? modelIds : [];
  return {
    gpt: ids.some((id) => /(^|\/)gpt[-/]/i.test(id)),
    grok: ids.some((id) => /^xai\//i.test(id) || /(^|\/)grok[-/]/i.test(id)),
    gemini: ids.some((id) => /^google-antigravity\//i.test(id) || /(^|\/)gemini[-/]/i.test(id)),
  };
}

async function enableRoute(options) {
  const endpoint = opencodexEndpoint(options);
  const baseUrl = providerBaseUrl(endpoint);
  if (!existsSync(options.codexConfigPath)) {
    throw new CodexRouteControllerError("未找到 Codex config.toml", "CODEX_CONFIG_MISSING");
  }
  await requireValidCodexConfig(options);
  const service = await options.run(options.opencodexExecutable, ["service"]);
  if (service.status !== 0) {
    throw new CodexRouteControllerError("OpenCodex 用户服务启动失败", "OPENCODEX_SERVICE_FAILED");
  }
  await waitForHealth(options, endpoint);
  const modelIds = await fetchModels(options, endpoint);
  requireCatalogFile(options);

  const original = readFileSync(options.codexConfigPath, "utf8");
  const existingState = readState(options);
  const current = inspectLocalRoute(original);
  const previousProvider = existingState?.previousProvider ?? current.activeProvider;
  const previousCatalogPath = previousCatalogPathForState(existingState, options);
  const transformed = applyLocalRoute(original, {
    previousProvider,
    baseUrl,
    catalogPath: options.catalogPath,
    previousCatalogPath,
  });
  let backupPath = existingState?.lastBackupPath ?? null;
  if (transformed.changed) {
    backupPath = backupConfig(options);
    atomicWrite(options.codexConfigPath, transformed.content);
  }

  const postflight = await runDoctor(options);
  if (!postRouteDoctorOk(postflight)) {
    if (transformed.changed) atomicWrite(options.codexConfigPath, original);
    throw new CodexRouteControllerError(
      "Codex 未接受 OpenCodex 本地免登录 provider，已恢复原配置",
      "CODEX_ROUTE_VALIDATION_FAILED",
    );
  }

  try {
    writeState(options, {
      schemaVersion: 1,
      previousProvider: previousProvider ?? null,
      previousCatalogPath: transformed.previousCatalogPath,
      enabledAt: options.now().toISOString(),
      codexConfigPath: options.codexConfigPath,
      lastBackupPath: backupPath,
    });
  } catch (error) {
    if (transformed.changed) atomicWrite(options.codexConfigPath, original);
    throw new CodexRouteControllerError(
      "路由状态写入失败，已恢复原 Codex 配置",
      "ROUTE_STATE_WRITE_FAILED",
      { cause: error },
    );
  }
  return {
    ok: true,
    activeProvider: ROUTE_PROVIDER,
    baseUrl,
    openAiAuthRequired: false,
    modelFamilies: classifyModelFamilies(modelIds),
    modelCount: modelIds.length,
    backupPath,
  };
}

async function reconcileRoute(options) {
  const state = readState(options);
  if (!state) {
    throw new CodexRouteControllerError("本地路由尚未启用", "ROUTE_NOT_ENABLED");
  }
  await requireValidCodexConfig(options, {
    attempts: options.configAttempts,
    intervalMs: options.configIntervalMs,
  });
  const endpoint = opencodexEndpoint(options);
  const baseUrl = providerBaseUrl(endpoint);
  const original = readFileSync(options.codexConfigPath, "utf8");
  const previousCatalogPath = previousCatalogPathForState(state, options);
  const transformed = applyLocalRoute(original, {
    previousProvider: state.previousProvider,
    baseUrl,
    catalogPath: options.catalogPath,
    previousCatalogPath,
  });
  if (!transformed.changed) {
    if (!Object.hasOwn(state, "previousCatalogPath")) {
      writeState(options, { ...state, previousCatalogPath });
    }
    return { ok: true, changed: false, activeProvider: ROUTE_PROVIDER, backupPath: null };
  }
  const backupPath = backupConfig(options);
  atomicWrite(options.codexConfigPath, transformed.content);
  writeState(options, {
    ...state,
    previousCatalogPath,
    lastBackupPath: backupPath,
    reconciledAt: options.now().toISOString(),
  });
  return { ok: true, changed: true, activeProvider: ROUTE_PROVIDER, backupPath };
}

function routeStatus(options) {
  if (!existsSync(options.codexConfigPath)) {
    return { ok: false, enabled: false, issue: "CODEX_CONFIG_MISSING" };
  }
  const endpoint = opencodexEndpoint(options);
  const baseUrl = providerBaseUrl(endpoint);
  const content = readFileSync(options.codexConfigPath, "utf8");
  const route = inspectLocalRoute(content);
  const configuredCatalogPath = rootTomlString(content, "model_catalog_json");
  const catalogConfigured = configuredCatalogPath === options.catalogPath;
  return {
    ok: route.activeProvider === ROUTE_PROVIDER
      && route.managedBlock
      && route.baseUrl === baseUrl
      && route.requiresOpenaiAuth === false
      && catalogConfigured,
    enabled: existsSync(options.routeStatePath),
    activeProvider: route.activeProvider,
    baseUrl: route.baseUrl,
    openAiAuthRequired: route.requiresOpenaiAuth,
    fallbackPreserved: content.includes("[model_providers.codex_local_access]"),
    catalogPresent: existsSync(options.catalogPath),
    catalogConfigured,
    codexAutostartShimRequired: false,
  };
}

async function verifyRoute(options) {
  const status = routeStatus(options);
  if (!status.catalogConfigured) {
    throw new CodexRouteControllerError(
      "Codex 未引用 OpenCodex 模型目录",
      "ROUTE_CATALOG_NOT_CONFIGURED",
    );
  }
  if (!status.ok) {
    throw new CodexRouteControllerError("Codex 本地路由配置不完整", "ROUTE_VERIFY_CONFIG_FAILED");
  }
  const endpoint = opencodexEndpoint(options);
  const baseUrl = providerBaseUrl(endpoint);
  await waitForHealth(options, endpoint);
  const modelIds = await fetchModels(options, endpoint);
  if (!existsSync(options.catalogPath)) {
    throw new CodexRouteControllerError("未找到 OpenCodex 模型目录文件", "ROUTE_CATALOG_MISSING");
  }
  const doctor = await runDoctor(options);
  if (!postRouteDoctorOk(doctor)) {
    throw new CodexRouteControllerError("Codex 路由诊断未通过", "CODEX_ROUTE_VALIDATION_FAILED");
  }
  return {
    ok: true,
    activeProvider: ROUTE_PROVIDER,
    baseUrl,
    openAiAuthRequired: false,
    fallbackPreserved: status.fallbackPreserved,
    catalogPresent: true,
    modelCount: modelIds.length,
    modelIds,
    modelFamilies: classifyModelFamilies(modelIds),
  };
}

async function disableRoute(options) {
  if (!existsSync(options.codexConfigPath)) {
    throw new CodexRouteControllerError("未找到 Codex config.toml", "CODEX_CONFIG_MISSING");
  }
  await requireValidCodexConfig(options);
  const state = readState(options);
  const original = readFileSync(options.codexConfigPath, "utf8");
  const transformed = disableLocalRoute(original, {
    previousProvider: state?.previousProvider ?? null,
    catalogPath: options.catalogPath,
    previousCatalogPath: previousCatalogPathForState(state, options) ?? null,
  });
  let backupPath = null;
  if (transformed.changed) {
    backupPath = backupConfig(options);
    atomicWrite(options.codexConfigPath, transformed.content);
  }
  if (existsSync(options.routeStatePath)) rmSync(options.routeStatePath);
  return {
    ok: true,
    restoredProvider: transformed.restoredProvider,
    backupPath,
  };
}

export function createRouteController(rawOptions = {}) {
  const options = defaultRouteOptions(rawOptions);
  return {
    enable: () => enableRoute(options),
    status: async () => routeStatus(options),
    reconcile: () => reconcileRoute(options),
    verify: () => verifyRoute(options),
    disable: () => disableRoute(options),
  };
}
