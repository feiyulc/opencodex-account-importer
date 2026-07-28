import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLocalRoute,
  disableLocalRoute,
  inspectLocalRoute,
} from "../src/codex-route-config.mjs";

const fallback = `[model_providers.codex_local_access]
name = "LAN fallback"
base_url = "http://192.0.2.10:8080/v1"
wire_api = "responses"
requires_openai_auth = true
`;

test("enables OpenCodex local route and preserves fallback", () => {
  const input = `model = "model-placeholder"
model_provider = "codex_local_access"
openai_base_url = "http://127.0.0.1:10100/v1"

${fallback}`;

  const result = applyLocalRoute(input, { previousProvider: "codex_local_access" });

  assert.match(result.content, /^model_provider = "opencodex_local"$/m);
  assert.match(result.content, /\[model_providers\.opencodex_local\]/);
  assert.match(
    result.content,
    /^http_headers = \{ "X-OpenAI-Actor-Authorization" = "opencodex-local" \}$/m,
  );
  assert.match(result.content, /\[model_providers\.codex_local_access\]/);
  assert.match(result.content, /^openai_base_url = "http:\/\/127\.0\.0\.1:10100\/v1"$/m);
  assert.equal(result.changed, true);
});

test("reconcile is byte-idempotent", () => {
  const first = applyLocalRoute(fallback, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: null,
  });
  const second = applyLocalRoute(first.content, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: null,
  });

  assert.equal(second.content, first.content);
  assert.equal(second.changed, false);
  assert.match(second.content, /^model_catalog_json = "\/safe\/opencodex-catalog\.json"$/m);
});

test("managed catalog reference is added and removed when none existed before enable", () => {
  const enabled = applyLocalRoute(fallback, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: null,
  });
  const disabled = disableLocalRoute(enabled.content, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: null,
  });

  assert.match(enabled.content, /^model_catalog_json = "\/safe\/opencodex-catalog\.json"$/m);
  assert.doesNotMatch(disabled.content, /^model_catalog_json\s*=/m);
});

test("disable restores a previous model catalog reference", () => {
  const input = `model_catalog_json = "/safe/manual-catalog.json"\n\n${fallback}`;
  const enabled = applyLocalRoute(input, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: "/safe/manual-catalog.json",
  });
  const disabled = disableLocalRoute(enabled.content, {
    previousProvider: null,
    catalogPath: "/safe/opencodex-catalog.json",
    previousCatalogPath: "/safe/manual-catalog.json",
  });

  assert.match(enabled.content, /^model_catalog_json = "\/safe\/opencodex-catalog\.json"$/m);
  assert.match(disabled.content, /^model_catalog_json = "\/safe\/manual-catalog\.json"$/m);
});

test("uses the configured loopback OpenCodex endpoint", () => {
  const result = applyLocalRoute(fallback, {
    previousProvider: null,
    baseUrl: "http://localhost:10444/v1",
  });

  assert.match(result.content, /^base_url = "http:\/\/localhost:10444\/v1"$/m);
  assert.equal(inspectLocalRoute(result.content).baseUrl, "http://localhost:10444/v1");
});

test("rejects an unmarked conflicting provider table", () => {
  const input = `[model_providers.opencodex_local]
base_url = "http://example.invalid/v1"
`;

  assert.throws(
    () => applyLocalRoute(input, { previousProvider: null }),
    { code: "ROUTE_PROVIDER_CONFLICT" },
  );
});

test("rejects duplicate or incomplete managed markers", () => {
  const input = `# Managed by opencodex-account-importer: local-route begin
${fallback}`;

  assert.throws(
    () => applyLocalRoute(input, { previousProvider: null }),
    { code: "ROUTE_MARKER_CONFLICT" },
  );
});

test("does not fight an intentional third provider selection", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content;
  const changed = enabled.replace(
    'model_provider = "opencodex_local"',
    'model_provider = "manual_provider"',
  );

  assert.throws(
    () => applyLocalRoute(changed, { previousProvider: "codex_local_access" }),
    { code: "ROUTE_SELECTOR_CONFLICT" },
  );
});

test("disable restores the previous selector and removes only the managed block", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content;
  const disabled = disableLocalRoute(enabled, { previousProvider: "codex_local_access" });

  assert.match(disabled.content, /^model_provider = "codex_local_access"$/m);
  assert.doesNotMatch(disabled.content, /model_providers\.opencodex_local/);
  assert.match(disabled.content, /model_providers\.codex_local_access/);
});

test("disable preserves a provider intentionally selected after enablement", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: "codex_local_access" }).content;
  const changed = enabled.replace(
    'model_provider = "opencodex_local"',
    'model_provider = "manual_provider"',
  );
  const disabled = disableLocalRoute(changed, { previousProvider: "codex_local_access" });

  assert.match(disabled.content, /^model_provider = "manual_provider"$/m);
  assert.doesNotMatch(disabled.content, /model_providers\.opencodex_local/);
});

test("preserves CRLF line endings", () => {
  const input = fallback.replaceAll("\n", "\r\n");
  const output = applyLocalRoute(input, { previousProvider: null }).content;

  assert.equal(/(^|[^\r])\n/.test(output), false);
});

test("inspect reports no-login route fields", () => {
  const enabled = applyLocalRoute(fallback, { previousProvider: null }).content;

  assert.deepEqual(inspectLocalRoute(enabled), {
    activeProvider: "opencodex_local",
    managedBlock: true,
    baseUrl: "http://127.0.0.1:10100/v1",
    requiresOpenaiAuth: false,
  });
});
