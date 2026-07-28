import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SafeWorkflowError,
  formatMacResult,
  runMacImportWorkflow,
} from "../src/macos-workflow.mjs";

const tempRoots = [];
test.afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture({ directory = false, overrides = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ocx-macos-workflow-"));
  tempRoots.push(root);
  const inputPath = join(root, directory ? "exports" : "export.json");
  if (directory) mkdirSync(inputPath);
  else writeFileSync(inputPath, "{}\n");
  const calls = [];
  const cliPath = "/safe/runtime/bin/ocx-import.mjs";
  const nodePath = "/safe/runtime/node";
  const opencodexPath = "/safe/runtime/opencodex";
  const liveAccountId = "live-account-1";
  const targetAccountFingerprint = createHash("sha256")
    .update(`opencodex-live-account:openai\0${liveAccountId}`)
    .digest("hex");
  const importedRows = Array.from({ length: 5 }, () => ({
    provider: "openai",
    sourceFormat: "sub2api-openai-oauth",
    targetAccountFingerprint,
  }));
  let proxyRunning = true;
  let proxyPid = 100;
  const run = (command, args) => {
    calls.push({ command, args });
    const joined = args.join(" ");
    if (joined.includes("--dry-run")) {
      return {
        status: 0,
        stdout: JSON.stringify({
          imported: importedRows,
        }),
        stderr: "",
      };
    }
    if (command === nodePath && args[0] === cliPath && args.includes("--verify")) {
      return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
    }
    if (command === nodePath && args[0] === cliPath && args.includes("route")) {
      if (args.includes("verify")) {
        return {
          status: 0,
          stdout: JSON.stringify({
            ok: true,
            modelFamilies: { gpt: true, grok: true, gemini: true },
          }),
          stderr: "",
        };
      }
      return { status: 0, stdout: JSON.stringify({ ok: true, changed: true }), stderr: "" };
    }
    if (command === nodePath && args[0] === cliPath) {
      return {
        status: 0,
        stdout: JSON.stringify({
          imported: importedRows,
          backupPath: "/safe/backup/location",
        }),
        stderr: "",
      };
    }
    if (command === opencodexPath && args[0] === "health") {
      return proxyRunning
        ? { status: 0, stdout: JSON.stringify({ ok: true, pid: proxyPid }), stderr: "" }
        : { status: 1, stdout: JSON.stringify({ ok: false, pid: null }), stderr: "" };
    }
    if (command === opencodexPath && args[0] === "service" && args[1] === "stop") {
      proxyRunning = false;
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === opencodexPath && args[0] === "service" && args[1] === "start") {
      proxyRunning = true;
      proxyPid += 1;
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === opencodexPath && args.join(" ") === "account list --json --all") {
      return {
        status: 0,
        stdout: JSON.stringify({ accounts: [{ provider: "openai", id: liveAccountId }] }),
        stderr: "",
      };
    }
    return { status: 1, stdout: "", stderr: "unexpected command" };
  };
  return {
    options: {
      inputPath,
      cliPath,
      nodePath,
      opencodexPath,
      routeEnabled: true,
      run,
      ...overrides,
    },
    calls,
    targetAccountFingerprint,
  };
}

test("successful file import reloads the OpenCodex service before route reconciliation", () => {
  const { options, calls } = fixture();

  const result = runMacImportWorkflow(options);

  assert.deepEqual(calls.map(({ args }) => args), [
    [options.cliPath, "--file", options.inputPath, "--dry-run"],
    ["health", "--json"],
    ["service", "stop"],
    ["health", "--json"],
    [options.cliPath, "--file", options.inputPath],
    [options.cliPath, "--verify"],
    ["service", "start"],
    ["health", "--json"],
    ["account", "list", "--json", "--all"],
    [options.cliPath, "route", "reconcile"],
    [options.cliPath, "route", "verify"],
  ]);
  assert.deepEqual(result, {
    imported: 5,
    formats: ["sub2api-openai-oauth"],
    backupPath: "/safe/backup/location",
    verified: true,
    restart: "restarted",
    route: "verified",
    modelFamilies: { gpt: true, grok: true, gemini: true },
  });
});

test("directory input uses --dir without changing ordering", () => {
  const { options, calls } = fixture({ directory: true });

  runMacImportWorkflow(options);

  const importCalls = calls.filter(({ command, args }) => command === options.nodePath && args[1] === "--dir");
  assert.equal(importCalls.length, 2);
  assert.deepEqual(importCalls[0].args.slice(0, 2), [options.cliPath, "--dir"]);
  assert.deepEqual(importCalls[1].args.slice(0, 2), [options.cliPath, "--dir"]);
});

test("access-only imports succeed and the macOS summary warns that they expire", () => {
  const { options, calls, targetAccountFingerprint } = fixture();
  const originalRun = options.run;
  options.run = (command, args) => {
    if (command === options.nodePath && args[0] === options.cliPath && !args.includes("--verify") && !args.includes("route")) {
      calls.push({ command, args });
      return {
        status: 0,
        stdout: JSON.stringify({
          imported: [{
            provider: "openai",
            sourceFormat: "sub2api-openai-oauth",
            refreshable: false,
            targetAccountFingerprint,
          }],
          backupPath: args.includes("--dry-run") ? null : "/safe/backup/location",
        }),
        stderr: "",
      };
    }
    return originalRun(command, args);
  };

  const result = runMacImportWorkflow(options);
  const summary = formatMacResult(result);

  assert.equal(result.imported, 1);
  assert.equal(result.accessOnly, 1);
  assert.match(summary, /短期账号: 1/);
  assert.match(summary, /到期后需重新导入/);
});

test("dry-run failure stops before any write", () => {
  const { options, calls } = fixture();
  options.run = (command, args) => {
    calls.push({ command, args });
    return { status: 1, stdout: "", stderr: "sensitive failure" };
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error instanceof SafeWorkflowError && error.code === "DRY_RUN_FAILED",
  );
  assert.equal(calls.length, 1);
});

test("dry-run reports an access-only expiry reason without exposing identities or paths", () => {
  const { options, calls } = fixture();
  const identity = "private-user@example.invalid";
  const token = "eyJheader.eyJpayload.signature";
  options.run = (command, args) => {
    calls.push({ command, args });
    return {
      status: 1,
      stdout: "",
      stderr: JSON.stringify({
        imported: 0,
        errors: [{
          file: options.inputPath,
          code: "SUB2API_OPENAI_ACCESS_TOKEN_EXPIRED",
          error: `Sub2API OpenAI OAuth 的 access token 已过期 ${identity} ${token} ${options.inputPath}`,
        }],
      }),
    };
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error instanceof SafeWorkflowError
      && error.code === "DRY_RUN_FAILED"
      && error.message.includes("access token 已过期")
      && error.message.includes("SUB2API_OPENAI_ACCESS_TOKEN_EXPIRED")
      && !error.message.includes(identity)
      && !error.message.includes(token)
      && !error.message.includes(options.inputPath),
  );
  assert.equal(calls.length, 1);
});

test("dry-run reports a safe OpenCodex alias-state reason", () => {
  const { options, calls } = fixture();
  options.run = (command, args) => {
    calls.push({ command, args });
    return {
      status: 1,
      stdout: "",
      stderr: JSON.stringify({
        imported: 0,
        errors: [{
          code: "CODEX_ACCOUNT_ALIAS_INVALID",
          error: "导入器身份别名指向不存在的 OpenCodex 记录",
        }],
      }),
    };
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error instanceof SafeWorkflowError
      && error.code === "DRY_RUN_FAILED"
      && error.message.includes("导入器身份别名指向不存在的 OpenCodex 记录")
      && error.message.includes("CODEX_ACCOUNT_ALIAS_INVALID"),
  );
  assert.equal(calls.length, 1);
});

test("OpenCodex verify failure reports the backup and restarts the stopped service", () => {
  const { options, calls } = fixture();
  const originalRun = options.run;
  options.run = (command, args) => {
    if (command === options.nodePath && args.includes("--verify")) {
      calls.push({ command, args });
      return { status: 1, stdout: JSON.stringify({ ok: false }), stderr: "" };
    }
    return originalRun(command, args);
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error.code === "VERIFY_FAILED" && error.message.includes("/safe/backup/location"),
  );
  assert.equal(calls.some(({ args }) => args[0] === "service" && args[1] === "stop"), true);
  assert.equal(calls.some(({ args }) => args[0] === "service" && args[1] === "start"), true);
});

test("stopped proxy does not reload the service or claim route verification", () => {
  const { options, calls } = fixture();
  const originalRun = options.run;
  options.run = (command, args) => {
    if (command === options.opencodexPath && args[0] === "health") {
      calls.push({ command, args });
      return { status: 1, stdout: JSON.stringify({ ok: false }), stderr: "" };
    }
    return originalRun(command, args);
  };

  const result = runMacImportWorkflow(options);

  assert.equal(result.restart, "not-running");
  assert.equal(result.route, "skipped");
  assert.equal(calls.some(({ args }) => args[0] === "service"), false);
});

test("service start failure reports the verified import as incomplete", () => {
  const { options, calls } = fixture();
  const originalRun = options.run;
  options.run = (command, args) => {
    if (command === options.opencodexPath && args[0] === "service" && args[1] === "start") {
      calls.push({ command, args });
      return { status: 1, stdout: "", stderr: "service reload failed" };
    }
    return originalRun(command, args);
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error.code === "PROXY_RESTART_FAILED",
  );
  assert.equal(calls.some(({ args }) => args.includes("reconcile")), false);
});

test("service command timeout does not fail an import when health reached the requested state", () => {
  const { options } = fixture();
  const originalRun = options.run;
  options.run = (command, args, runOptions) => {
    if (command === options.opencodexPath && args[0] === "service") {
      const result = originalRun(command, args, runOptions);
      return { ...result, status: 1, timedOut: true };
    }
    return originalRun(command, args, runOptions);
  };

  const result = runMacImportWorkflow(options);

  assert.equal(result.restart, "restarted");
  assert.equal(result.verified, true);
});

test("an unhealthy proxy after service reload never reaches route reconciliation", () => {
  const { options, calls } = fixture({ overrides: {
    healthAttempts: 2,
    healthIntervalMs: 0,
    sleep: () => {},
  } });
  const originalRun = options.run;
  let healthCalls = 0;
  options.run = (command, args) => {
    if (command === options.opencodexPath && args[0] === "health") {
      healthCalls += 1;
      calls.push({ command, args });
      if (healthCalls === 1) return { status: 0, stdout: JSON.stringify({ ok: true, pid: 100 }), stderr: "" };
      return { status: 1, stdout: JSON.stringify({ ok: false, pid: null }), stderr: "" };
    }
    return originalRun(command, args);
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error.code === "PROXY_RESTART_FAILED",
  );
  assert.equal(healthCalls, 4);
  assert.equal(calls.some(({ args }) => args.includes("reconcile")), false);
});

test("a restarted service that omits the imported account fails live verification", () => {
  const { options, calls } = fixture({ overrides: {
    liveAccountAttempts: 2,
    liveAccountIntervalMs: 0,
    sleep: () => {},
  } });
  const originalRun = options.run;
  options.run = (command, args) => {
    if (command === options.opencodexPath && args.join(" ") === "account list --json --all") {
      calls.push({ command, args });
      return { status: 0, stdout: JSON.stringify({ accounts: [] }), stderr: "" };
    }
    return originalRun(command, args);
  };

  assert.throws(
    () => runMacImportWorkflow(options),
    (error) => error.code === "LIVE_ACCOUNT_VERIFY_FAILED",
  );
  assert.equal(calls.some(({ args }) => args.includes("reconcile")), false);
});

test("live verification retries until the imported account becomes visible", () => {
  const { options, calls } = fixture({ overrides: {
    liveAccountAttempts: 2,
    liveAccountIntervalMs: 0,
    sleep: () => {},
  } });
  const originalRun = options.run;
  let listCalls = 0;
  options.run = (command, args, runOptions) => {
    if (command === options.opencodexPath && args.join(" ") === "account list --json --all") {
      listCalls += 1;
      if (listCalls === 1) {
        calls.push({ command, args });
        return { status: 0, stdout: JSON.stringify({ accounts: [] }), stderr: "" };
      }
    }
    return originalRun(command, args, runOptions);
  };

  const result = runMacImportWorkflow(options);

  assert.equal(result.restart, "restarted");
  assert.equal(listCalls, 2);
});

test("live verification retries a transient account-list command failure", () => {
  const { options, calls } = fixture({ overrides: {
    liveAccountAttempts: 2,
    liveAccountIntervalMs: 0,
    sleep: () => {},
  } });
  const originalRun = options.run;
  let listCalls = 0;
  options.run = (command, args, runOptions) => {
    if (command === options.opencodexPath && args.join(" ") === "account list --json --all") {
      listCalls += 1;
      if (listCalls === 1) {
        calls.push({ command, args });
        return { status: 1, stdout: "", stderr: "service is still loading" };
      }
    }
    return originalRun(command, args, runOptions);
  };

  const result = runMacImportWorkflow(options);

  assert.equal(result.restart, "restarted");
  assert.equal(listCalls, 2);
});

test("formatted errors never include input paths or identities", () => {
  const { options } = fixture();
  const identity = "identity@example.invalid";
  options.run = () => ({
    status: 1,
    stdout: "",
    stderr: `${options.inputPath} ${identity} ${"x".repeat(1000)}`,
  });

  let message = "";
  try {
    runMacImportWorkflow(options);
  } catch (error) {
    message = error.message;
  }
  assert.equal(message.includes(options.inputPath), false);
  assert.equal(message.includes(identity), false);
  assert.ok(message.length <= 500);
});

test("formatMacResult contains only safe summary fields", () => {
  const summary = formatMacResult({
    imported: 2,
    formats: ["cliproxyapi-codex"],
    backupPath: "/safe/backup",
    verified: true,
    restart: "restarted",
    route: "verified",
    modelFamilies: { gpt: true, grok: false, gemini: true },
  });

  assert.match(summary, /导入账号: 2/);
  assert.match(summary, /路由: 已验证/);
  assert.doesNotMatch(summary, /token|email/i);
});
