import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const work = await mkdtemp(join(tmpdir(), "opencodex-account-importer-"));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
    ...options,
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `Command failed: ${command}`);
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

try {
  const pack = JSON.parse(run("npm", ["pack", "--ignore-scripts", "--pack-destination", work, "--json"]));
  const packedFiles = new Set(pack[0].files.map((entry) => entry.path));
  for (const required of [
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/FORMATS.md",
  ]) {
    if (!packedFiles.has(required)) throw new Error(`Published package is missing ${required}`);
  }
  const tarball = join(work, pack[0].filename);
  const prefix = join(work, "prefix");
  run("npm", ["install", "--ignore-scripts", "--prefix", prefix, tarball]);

  const cli = join(prefix, "node_modules", "opencodex-account-importer", "bin", "ocx-import.mjs");
  const installer = join(prefix, "node_modules", "opencodex-account-importer", "bin", "ocx-import-install-macos.mjs");
  const releaseBuilder = join(prefix, "node_modules", "opencodex-account-importer", "bin", "ocx-import-build-macos.mjs");
  const macosRunner = join(prefix, "node_modules", "opencodex-account-importer", "bin", "ocx-import-macos.mjs");
  run(process.execPath, [cli, "--version"]);
  run(process.execPath, [cli, "--help"]);
  run(process.execPath, [installer, "--help"]);
  run(process.execPath, [releaseBuilder, "--help"]);
  run(process.execPath, [macosRunner, "--help"]);
  const installedBin = join(prefix, "node_modules", ".bin");
  const installerCommand = join(
    installedBin,
    process.platform === "win32" ? "ocx-import-install-macos.cmd" : "ocx-import-install-macos",
  );
  run(installerCommand, ["--help"]);
  const releaseBuilderCommand = join(
    installedBin,
    process.platform === "win32" ? "ocx-import-build-macos.cmd" : "ocx-import-build-macos",
  );
  run(releaseBuilderCommand, ["--help"]);

  const importHome = join(work, "import-home");
  const importFile = join(work, "account.json");
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const accessToken = `${encode({ alg: "none" })}.${encode({ exp: 2000000000 })}.signature`;
  await writeFile(importFile, JSON.stringify({
    type: "codex",
    account_id: "workspace-package-smoke",
    email: "package-smoke@example.invalid",
    access_token: accessToken,
    refresh_token: "refresh-placeholder",
  }));
  const importEnv = { ...process.env, OPENCODEX_HOME: importHome };
  run(process.execPath, [cli, "--file", importFile, "--dry-run"], { env: importEnv });
  run(process.execPath, [cli, "--file", importFile], { env: importEnv });
  run(process.execPath, [cli, "--verify"], { env: importEnv });

  const codexDir = join(work, "codex");
  const importerDir = join(work, "importer");
  const opencodexDir = join(work, "opencodex");
  await Promise.all([
    mkdir(codexDir, { recursive: true }),
    mkdir(importerDir, { recursive: true }),
    mkdir(opencodexDir, { recursive: true }),
  ]);
  const codexConfig = join(codexDir, "config.toml");
  const routeState = join(importerDir, "route-state.json");
  const catalog = join(codexDir, "opencodex-catalog.json");
  const opencodexConfig = join(opencodexDir, "config.json");
  await writeFile(codexConfig, `model_provider = "opencodex_local"

# Managed by opencodex-account-importer: local-route begin
[model_providers.opencodex_local]
name = "OpenCodex Local"
base_url = "http://127.0.0.1:10100/v1"
wire_api = "responses"
requires_openai_auth = false
# Managed by opencodex-account-importer: local-route end
`);
  await writeFile(routeState, JSON.stringify({ schemaVersion: 1, previousProvider: null }));
  await writeFile(catalog, JSON.stringify({ models: [{ slug: "gpt-placeholder" }] }));
  await writeFile(opencodexConfig, JSON.stringify({ hostname: "127.0.0.1", port: 10100 }));
  run(process.execPath, [cli, "route", "status"], {
    env: {
      ...process.env,
      OCX_IMPORT_CODEX_CONFIG: codexConfig,
      OCX_IMPORT_ROUTE_STATE: routeState,
      OCX_IMPORT_CATALOG: catalog,
      OCX_IMPORT_OPENCODEX_CONFIG: opencodexConfig,
    },
  });
  if (process.platform === "win32") {
    const wrapper = join(prefix, "node_modules", ".bin", "ocx-import.cmd");
    run(wrapper, ["--version"]);
  }
  console.log("Package install smoke test passed.");
} finally {
  await rm(work, { recursive: true, force: true });
}
