import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const work = await mkdtemp(join(tmpdir(), "opencodex-account-importer-"));

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `Command failed: ${command}`);
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

try {
  const pack = JSON.parse(run("npm", ["pack", "--ignore-scripts", "--pack-destination", work, "--json"]));
  const tarball = join(work, pack[0].filename);
  const prefix = join(work, "prefix");
  run("npm", ["install", "--ignore-scripts", "--prefix", prefix, tarball]);

  const cli = join(prefix, "node_modules", "opencodex-account-importer", "bin", "ocx-import.mjs");
  run(process.execPath, [cli, "--version"]);
  run(process.execPath, [cli, "--help"]);
  if (process.platform === "win32") {
    const wrapper = join(prefix, "node_modules", ".bin", "ocx-import.cmd");
    run(wrapper, ["--version"]);
  }
  console.log("Package install smoke test passed.");
} finally {
  await rm(work, { recursive: true, force: true });
}
