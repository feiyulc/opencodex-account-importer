import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyModelFamilies,
  createRouteController,
} from "../src/codex-route-controller.mjs";

const tempRoots = [];
test.afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function doctorReport({ provider = "opencodex_local", authRequired = false, configOk = true } = {}) {
  return JSON.stringify({
    checks: {
      "config.load": {
        status: configOk ? "ok" : "fail",
        details: { "model provider": provider },
      },
      "auth.credentials": {
        status: authRequired ? "fail" : "ok",
        summary: authRequired
          ? "model provider requires OpenAI auth"
          : "OpenAI auth is not required for the active model provider",
        details: { "model provider requires OpenAI auth": String(authRequired) },
      },
    },
  });
}

function fixtureOptions(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "ocx-route-controller-"));
  tempRoots.push(root);
  const codexDir = join(root, "codex");
  const opencodexDir = join(root, "opencodex");
  const importerDir = join(root, "importer");
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(opencodexDir, { recursive: true });
  mkdirSync(importerDir, { recursive: true });
  const codexConfigPath = join(codexDir, "config.toml");
  const opencodexConfigPath = join(opencodexDir, "config.json");
  const catalogPath = join(codexDir, "opencodex-catalog.json");
  const routeStatePath = join(importerDir, "route-state.json");
  const backupRoot = join(importerDir, "backups");
  writeFileSync(codexConfigPath, `model = "model-placeholder"
model_provider = "codex_local_access"
model_catalog_json = ${JSON.stringify(catalogPath)}

[model_providers.codex_local_access]
name = "LAN fallback"
base_url = "http://192.0.2.10:8080/v1"
wire_api = "responses"
requires_openai_auth = true
`);
  writeFileSync(opencodexConfigPath, JSON.stringify({ hostname: "127.0.0.1", port: 10100 }));
  writeFileSync(catalogPath, JSON.stringify({ models: [{ slug: "model-placeholder" }] }));
  chmodSync(codexConfigPath, 0o600);

  let doctorCalls = 0;
  const run = async (command, args) => {
    if (command === "codex" && args.includes("doctor")) {
      doctorCalls += 1;
      return {
        status: 0,
        stdout: doctorCalls === 1
          ? doctorReport({ provider: "codex_local_access", authRequired: true })
          : doctorReport(),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const models = overrides.models || [
    "gpt-placeholder",
    "xai/grok-placeholder",
    "google-antigravity/gemini-placeholder",
  ];
  const requestJson = async (url) => (
    url.endsWith("/healthz")
      ? { status: "ok" }
      : { data: models.map((id) => ({ id })) }
  );

  return {
    codexConfigPath,
    opencodexConfigPath,
    catalogPath,
    routeStatePath,
    backupRoot,
    opencodexExecutable: "opencodex",
    codexExecutable: "codex",
    run,
    requestJson,
    sleep: async () => {},
    now: () => new Date("2026-07-24T00:00:00.000Z"),
    healthAttempts: 2,
    ...overrides,
  };
}

test("enable waits for service health before writing config", async () => {
  const events = [];
  const options = fixtureOptions();
  const originalRun = options.run;
  const originalRequest = options.requestJson;
  options.run = async (command, args) => {
    if (command === "opencodex") {
      events.push("service");
      assert.match(readFileSync(options.codexConfigPath, "utf8"), /codex_local_access/);
    }
    return originalRun(command, args);
  };
  options.requestJson = async (url) => {
    events.push(url.endsWith("/healthz") ? "health" : "models");
    assert.match(readFileSync(options.codexConfigPath, "utf8"), /codex_local_access/);
    return originalRequest(url);
  };

  const result = await createRouteController(options).enable();

  assert.equal(result.ok, true);
  assert.deepEqual(events, ["service", "health", "models"]);
  assert.match(readFileSync(options.codexConfigPath, "utf8"), /^model_provider = "opencodex_local"$/m);
  if (process.platform !== "win32") {
    assert.equal(statSync(options.routeStatePath).mode & 0o777, 0o600);
  }
  assert.equal(existsSync(result.backupPath), true);
});

test("enable refuses non-loopback OpenCodex binding", async () => {
  const options = fixtureOptions();
  writeFileSync(options.opencodexConfigPath, JSON.stringify({ hostname: "0.0.0.0", port: 10100 }));
  const before = readFileSync(options.codexConfigPath, "utf8");

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "NON_LOOPBACK_NO_LOGIN" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("service start failure leaves Codex config untouched", async () => {
  const options = fixtureOptions();
  const originalRun = options.run;
  const before = readFileSync(options.codexConfigPath, "utf8");
  options.run = async (command, args) => (
    command === "opencodex"
      ? { status: 1, stdout: "", stderr: "service failed" }
      : originalRun(command, args)
  );

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "OPENCODEX_SERVICE_FAILED" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("enable routes Codex to the configured loopback port", async () => {
  const requested = [];
  const options = fixtureOptions();
  writeFileSync(options.opencodexConfigPath, JSON.stringify({ hostname: "localhost", port: 10444 }));
  options.requestJson = async (url) => {
    requested.push(url);
    return url.endsWith("/healthz")
      ? { status: "ok" }
      : { data: [{ id: "gpt-placeholder" }] };
  };

  const result = await createRouteController(options).enable();

  assert.equal(result.baseUrl, "http://localhost:10444/v1");
  assert.deepEqual(requested, [
    "http://localhost:10444/healthz",
    "http://localhost:10444/v1/models",
  ]);
  assert.match(
    readFileSync(options.codexConfigPath, "utf8"),
    /^base_url = "http:\/\/localhost:10444\/v1"$/m,
  );
});

test("unhealthy service leaves Codex selector unchanged", async () => {
  let attempts = 0;
  const options = fixtureOptions({
    requestJson: async () => {
      attempts += 1;
      throw new Error("offline");
    },
  });
  const before = readFileSync(options.codexConfigPath, "utf8");

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "OPENCODEX_UNHEALTHY" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
  assert.equal(existsSync(options.routeStatePath), false);
  assert.equal(attempts, 2);
});

test("empty model catalog leaves Codex selector unchanged", async () => {
  const options = fixtureOptions({ models: [] });
  const before = readFileSync(options.codexConfigPath, "utf8");

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "OPENCODEX_MODELS_EMPTY" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("enable adds the OpenCodex catalog reference when Codex does not have one", async () => {
  const options = fixtureOptions();
  const content = readFileSync(options.codexConfigPath, "utf8")
    .replace(/^model_catalog_json\s*=.*\n/m, "");
  writeFileSync(options.codexConfigPath, content);

  await createRouteController(options).enable();

  assert.match(
    readFileSync(options.codexConfigPath, "utf8"),
    new RegExp(`^model_catalog_json = ${JSON.stringify(options.catalogPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"),
  );
  assert.equal(JSON.parse(readFileSync(options.routeStatePath, "utf8")).previousCatalogPath, null);
});

test("reconcile restores a missing managed model catalog reference", async () => {
  const options = fixtureOptions();
  const controller = createRouteController(options);
  await controller.enable();
  const legacyState = JSON.parse(readFileSync(options.routeStatePath, "utf8"));
  delete legacyState.previousCatalogPath;
  writeFileSync(options.routeStatePath, JSON.stringify(legacyState));
  const withoutCatalog = readFileSync(options.codexConfigPath, "utf8")
    .replace(/^model_catalog_json\s*=.*\n/m, "");
  writeFileSync(options.codexConfigPath, withoutCatalog);

  const result = await controller.reconcile();

  assert.equal(result.changed, true);
  assert.match(readFileSync(options.codexConfigPath, "utf8"), /^model_catalog_json\s*=/m);
  assert.equal((await controller.status()).catalogConfigured, true);
  assert.equal(
    JSON.parse(readFileSync(options.routeStatePath, "utf8")).previousCatalogPath,
    options.catalogPath,
  );
});

test("failed post-write Codex validation restores the backup", async () => {
  const options = fixtureOptions();
  let doctorCalls = 0;
  options.run = async (command, args) => {
    if (command === "codex" && args.includes("doctor")) {
      doctorCalls += 1;
      return {
        status: doctorCalls === 1 ? 0 : 1,
        stdout: doctorCalls === 1
          ? doctorReport({ provider: "codex_local_access", authRequired: true })
          : doctorReport({ configOk: false }),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const before = readFileSync(options.codexConfigPath, "utf8");

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "CODEX_ROUTE_VALIDATION_FAILED" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
  assert.equal(existsSync(options.routeStatePath), false);
});

test("failed route-state write restores the original Codex config", async () => {
  const options = fixtureOptions();
  const before = readFileSync(options.codexConfigPath, "utf8");
  let doctorCalls = 0;
  options.run = async (command, args) => {
    if (command === "codex" && args.includes("doctor")) {
      doctorCalls += 1;
      if (doctorCalls === 2) mkdirSync(options.routeStatePath);
      return {
        status: 0,
        stdout: doctorCalls === 1
          ? doctorReport({ provider: "codex_local_access", authRequired: true })
          : doctorReport(),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };

  await assert.rejects(
    () => createRouteController(options).enable(),
    { code: "ROUTE_STATE_WRITE_FAILED" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("reconcile refuses a Codex config that fails doctor validation", async () => {
  const options = fixtureOptions();
  await createRouteController(options).enable();
  const before = readFileSync(options.codexConfigPath, "utf8");
  options.run = async () => ({
    status: 1,
    stdout: doctorReport({ configOk: false }),
    stderr: "",
  });
  const controller = createRouteController(options);

  await assert.rejects(
    () => controller.reconcile(),
    { code: "CODEX_CONFIG_INVALID" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
});

test("reconcile retries while Codex config is in a transient rewrite state", async () => {
  const options = fixtureOptions({ configAttempts: 3, configIntervalMs: 1 });
  await createRouteController(options).enable();
  let doctorCalls = 0;
  let sleepCalls = 0;
  options.run = async (command, args) => {
    if (command === "codex" && args.includes("doctor")) {
      doctorCalls += 1;
      return {
        status: 0,
        stdout: doctorReport({ configOk: doctorCalls >= 3 }),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  options.sleep = async () => { sleepCalls += 1; };

  const result = await createRouteController(options).reconcile();

  assert.equal(result.ok, true);
  assert.equal(doctorCalls, 3);
  assert.equal(sleepCalls, 2);
});

test("disable refuses a Codex config that fails doctor validation", async () => {
  const options = fixtureOptions();
  await createRouteController(options).enable();
  const before = readFileSync(options.codexConfigPath, "utf8");
  options.run = async () => ({
    status: 1,
    stdout: doctorReport({ configOk: false }),
    stderr: "",
  });
  const controller = createRouteController(options);

  await assert.rejects(
    () => controller.disable(),
    { code: "CODEX_CONFIG_INVALID" },
  );
  assert.equal(readFileSync(options.codexConfigPath, "utf8"), before);
  assert.equal(existsSync(options.routeStatePath), true);
});

test("verify classifies GPT, Grok, and Gemini without identities", async () => {
  const options = fixtureOptions();
  const controller = createRouteController(options);
  await controller.enable();

  const status = await controller.status();
  const report = await controller.verify();

  assert.equal(status.codexAutostartShimRequired, false);
  assert.deepEqual(report.modelFamilies, { gpt: true, grok: true, gemini: true });
  assert.deepEqual(report.modelIds, [
    "gpt-placeholder",
    "xai/grok-placeholder",
    "google-antigravity/gemini-placeholder",
  ]);
  assert.equal(report.openAiAuthRequired, false);
  assert.equal(JSON.stringify(report).includes("@"), false);
});

test("verify rejects a catalog file that Codex config does not reference", async () => {
  const options = fixtureOptions();
  const controller = createRouteController(options);
  await controller.enable();
  const content = readFileSync(options.codexConfigPath, "utf8")
    .replace(/^model_catalog_json\s*=.*\n/m, "");
  writeFileSync(options.codexConfigPath, content);

  await assert.rejects(
    () => controller.verify(),
    { code: "ROUTE_CATALOG_NOT_CONFIGURED" },
  );
});

test("disable restores saved provider and leaves other files untouched", async () => {
  const options = fixtureOptions();
  const sentinel = join(options.backupRoot, "..", "account-store-sentinel.json");
  writeFileSync(sentinel, "account-store-placeholder");
  const controller = createRouteController(options);
  await controller.enable();

  const result = await controller.disable();

  assert.equal(result.restoredProvider, "codex_local_access");
  assert.match(readFileSync(options.codexConfigPath, "utf8"), /^model_provider = "codex_local_access"$/m);
  assert.equal(readFileSync(sentinel, "utf8"), "account-store-placeholder");
  assert.equal(existsSync(options.routeStatePath), false);
});

test("disable preserves the catalog reference from a legacy route state", async () => {
  const options = fixtureOptions();
  const controller = createRouteController(options);
  await controller.enable();
  const legacyState = JSON.parse(readFileSync(options.routeStatePath, "utf8"));
  delete legacyState.previousCatalogPath;
  writeFileSync(options.routeStatePath, JSON.stringify(legacyState));

  await controller.disable();

  assert.match(
    readFileSync(options.codexConfigPath, "utf8"),
    /^model_catalog_json\s*=/m,
  );
});

test("backups remain unique when two writes share the same timestamp", async () => {
  const options = fixtureOptions();
  const controller = createRouteController(options);
  const enabled = await controller.enable();

  const disabled = await controller.disable();

  assert.notEqual(disabled.backupPath, enabled.backupPath);
  assert.equal(existsSync(join(enabled.backupPath, "config.toml")), true);
  assert.equal(existsSync(join(disabled.backupPath, "config.toml")), true);
});

test("classifyModelFamilies recognizes current routed ID shapes", () => {
  assert.deepEqual(
    classifyModelFamilies(["gpt-5", "xai/grok-4", "google-antigravity/gemini-3"]),
    { gpt: true, grok: true, gemini: true },
  );
});
