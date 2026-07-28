export const ROUTE_PROVIDER = "opencodex_local";
export const ROUTE_BASE_URL = "http://127.0.0.1:10100/v1";
export const ROUTE_BEGIN = "# Managed by opencodex-account-importer: local-route begin";
export const ROUTE_END = "# Managed by opencodex-account-importer: local-route end";

export class CodexRouteConfigError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "CodexRouteConfigError";
    this.code = code;
  }
}

function dominantEol(content) {
  const crlf = (content.match(/\r\n/g) || []).length;
  const bareLf = (content.match(/(?<!\r)\n/g) || []).length;
  return crlf > bareLf ? "\r\n" : "\n";
}

function normalizeEol(content) {
  return content.replaceAll("\r\n", "\n");
}

function restoreEol(content, eol) {
  return eol === "\r\n" ? content.replaceAll("\n", "\r\n") : content;
}

function managedBlock(baseUrl) {
  return [
    ROUTE_BEGIN,
    "[model_providers.opencodex_local]",
    'name = "OpenCodex Local"',
    `base_url = "${baseUrl}"`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    'http_headers = { "X-OpenAI-Actor-Authorization" = "opencodex-local" }',
    ROUTE_END,
  ];
}

function rootEnd(lines) {
  const firstTable = lines.findIndex((line) => /^\s*\[/.test(line));
  return firstTable === -1 ? lines.length : firstTable;
}

function rootProviderEntries(lines) {
  const end = rootEnd(lines);
  return lines.flatMap((line, index) => (
    index < end && /^\s*model_provider\s*=/.test(line) ? [{ line, index }] : []
  ));
}

function rootCatalogEntries(lines) {
  const end = rootEnd(lines);
  return lines.flatMap((line, index) => (
    index < end && /^\s*model_catalog_json\s*=/.test(line) ? [{ line, index }] : []
  ));
}

function providerValue(line) {
  if (line === undefined) return null;
  const match = line.match(/^\s*model_provider\s*=\s*(["'])([^"']+)\1\s*(?:#.*)?$/);
  if (!match) {
    throw new CodexRouteConfigError(
      "根级 model_provider 必须是单行字符串",
      "ROUTE_SELECTOR_INVALID",
    );
  }
  return match[2];
}

function assertSingleRootProvider(entries) {
  if (entries.length > 1) {
    throw new CodexRouteConfigError(
      "检测到重复的根级 model_provider",
      "ROUTE_SELECTOR_DUPLICATE",
    );
  }
}

function catalogValue(line) {
  if (line === undefined) return null;
  const match = line.match(/^\s*model_catalog_json\s*=\s*(["'])(.*)\1\s*(?:#.*)?$/);
  if (!match) {
    throw new CodexRouteConfigError(
      "根级 model_catalog_json 必须是单行字符串",
      "ROUTE_CATALOG_INVALID",
    );
  }
  if (match[1] === "'") return match[2];
  try {
    return JSON.parse(`"${match[2]}"`);
  } catch {
    throw new CodexRouteConfigError(
      "根级 model_catalog_json 必须是有效字符串",
      "ROUTE_CATALOG_INVALID",
    );
  }
}

function assertSingleRootCatalog(entries) {
  if (entries.length > 1) {
    throw new CodexRouteConfigError(
      "检测到重复的根级 model_catalog_json",
      "ROUTE_CATALOG_DUPLICATE",
    );
  }
}

function removeManagedBlock(lines) {
  const begins = lines.flatMap((line, index) => (line === ROUTE_BEGIN ? [index] : []));
  const ends = lines.flatMap((line, index) => (line === ROUTE_END ? [index] : []));
  if (
    begins.length !== ends.length
    || begins.length > 1
    || (begins.length === 1 && begins[0] >= ends[0])
  ) {
    throw new CodexRouteConfigError(
      "OpenCodex 本地路由标记不完整或重复",
      "ROUTE_MARKER_CONFLICT",
    );
  }
  if (begins.length === 0) return { lines: [...lines], hadBlock: false };
  return {
    lines: lines.filter((_, index) => index < begins[0] || index > ends[0]),
    hadBlock: true,
  };
}

function assertNoUnmanagedProvider(lines) {
  if (lines.some((line) => line.trim() === "[model_providers.opencodex_local]")) {
    throw new CodexRouteConfigError(
      "已存在非本工具管理的 opencodex_local provider",
      "ROUTE_PROVIDER_CONFLICT",
    );
  }
}

function finishLines(lines) {
  const output = [...lines];
  while (output.length > 0 && output.at(-1).trim() === "") output.pop();
  return output;
}

export function applyLocalRoute(content, {
  previousProvider,
  baseUrl = ROUTE_BASE_URL,
  catalogPath,
  previousCatalogPath,
} = {}) {
  if (typeof content !== "string") {
    throw new CodexRouteConfigError("Codex 配置必须是文本", "ROUTE_CONFIG_INVALID");
  }
  const eol = dominantEol(content);
  const removed = removeManagedBlock(normalizeEol(content).split("\n"));
  assertNoUnmanagedProvider(removed.lines);

  const lines = [...removed.lines];
  let rememberedCatalogPath = previousCatalogPath;
  if (catalogPath !== undefined) {
    if (typeof catalogPath !== "string" || !catalogPath) {
      throw new CodexRouteConfigError("模型目录路径无效", "ROUTE_CATALOG_INVALID");
    }
    const catalogs = rootCatalogEntries(lines);
    assertSingleRootCatalog(catalogs);
    const currentCatalogPath = catalogValue(catalogs[0]?.line);
    const previousKnown = previousCatalogPath !== undefined;
    if (
      currentCatalogPath
      && currentCatalogPath !== catalogPath
      && previousKnown
      && currentCatalogPath !== previousCatalogPath
    ) {
      throw new CodexRouteConfigError(
        "Codex 模型目录已被手动改为其他路径，拒绝自动覆盖",
        "ROUTE_CATALOG_CONFLICT",
      );
    }
    rememberedCatalogPath = previousKnown ? previousCatalogPath : currentCatalogPath;
    const catalogLine = `model_catalog_json = ${JSON.stringify(catalogPath)}`;
    if (catalogs.length === 1) {
      lines[catalogs[0].index] = catalogLine;
    } else {
      let insertAt = rootEnd(lines);
      while (insertAt > 0 && lines[insertAt - 1].trim() === "") insertAt -= 1;
      lines.splice(insertAt, 0, catalogLine, "");
    }
  }

  const roots = rootProviderEntries(lines);
  assertSingleRootProvider(roots);
  const currentProvider = providerValue(roots[0]?.line);
  if (
    currentProvider
    && currentProvider !== ROUTE_PROVIDER
    && currentProvider !== previousProvider
  ) {
    throw new CodexRouteConfigError(
      `Codex provider 已被改为 ${currentProvider}，拒绝自动覆盖`,
      "ROUTE_SELECTOR_CONFLICT",
    );
  }

  if (roots.length === 1) {
    lines[roots[0].index] = `model_provider = "${ROUTE_PROVIDER}"`;
  } else {
    let insertAt = rootEnd(lines);
    while (insertAt > 0 && lines[insertAt - 1].trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, `model_provider = "${ROUTE_PROVIDER}"`, "");
  }

  const finished = finishLines(lines);
  finished.push("", ...managedBlock(baseUrl));
  const normalized = `${finished.join("\n")}\n`;
  const next = restoreEol(normalized, eol);
  return {
    content: next,
    changed: next !== content,
    previousProvider: previousProvider ?? currentProvider,
    previousCatalogPath: rememberedCatalogPath ?? null,
  };
}

export function disableLocalRoute(content, {
  previousProvider,
  catalogPath,
  previousCatalogPath,
} = {}) {
  if (typeof content !== "string") {
    throw new CodexRouteConfigError("Codex 配置必须是文本", "ROUTE_CONFIG_INVALID");
  }
  const eol = dominantEol(content);
  const removed = removeManagedBlock(normalizeEol(content).split("\n"));
  const roots = rootProviderEntries(removed.lines);
  assertSingleRootProvider(roots);
  const currentProvider = providerValue(roots[0]?.line);
  if (currentProvider === ROUTE_PROVIDER) {
    if (previousProvider) removed.lines[roots[0].index] = `model_provider = "${previousProvider}"`;
    else removed.lines.splice(roots[0].index, 1);
  }
  if (catalogPath !== undefined) {
    const catalogs = rootCatalogEntries(removed.lines);
    assertSingleRootCatalog(catalogs);
    const currentCatalogPath = catalogValue(catalogs[0]?.line);
    if (currentCatalogPath === catalogPath && catalogs.length === 1) {
      if (previousCatalogPath) {
        removed.lines[catalogs[0].index] = `model_catalog_json = ${JSON.stringify(previousCatalogPath)}`;
      } else {
        removed.lines.splice(catalogs[0].index, 1);
      }
    }
  }
  const normalized = `${finishLines(removed.lines).join("\n")}\n`;
  const next = restoreEol(normalized, eol);
  return {
    content: next,
    changed: next !== content,
    restoredProvider: previousProvider ?? null,
    restoredCatalogPath: previousCatalogPath ?? null,
  };
}

export function inspectLocalRoute(content) {
  if (typeof content !== "string") {
    throw new CodexRouteConfigError("Codex 配置必须是文本", "ROUTE_CONFIG_INVALID");
  }
  const lines = normalizeEol(content).split("\n");
  const roots = rootProviderEntries(lines);
  assertSingleRootProvider(roots);
  const begin = lines.indexOf(ROUTE_BEGIN);
  const end = lines.indexOf(ROUTE_END);
  const block = begin >= 0 && end > begin ? lines.slice(begin, end + 1).join("\n") : "";
  const requiresMatch = block.match(/^\s*requires_openai_auth\s*=\s*(true|false)\s*$/m);
  return {
    activeProvider: providerValue(roots[0]?.line),
    managedBlock: Boolean(block),
    baseUrl: block.match(/^\s*base_url\s*=\s*"([^"]+)"\s*$/m)?.[1] ?? null,
    requiresOpenaiAuth: requiresMatch ? requiresMatch[1] === "true" : null,
  };
}
