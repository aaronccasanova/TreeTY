import * as assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as test from "node:test";
import * as url from "node:url";

import { runCodexHook } from "./hook.js";

const environment = {
  TREETY_CONFIG_FILE: "/workspace/.treety/tree.json",
  TREETY_NODE_ID: "shell",
  TREETY_SESSION_ID: "host",
};
const input = {
  cwd: "/workspace with spaces",
  hook_event_name: "UserPromptSubmit",
  session_id: "current",
};
const metadata = { integrations: { codex: { sessionId: "current", features: ["activity", "attention"] } } };
const reporter = [
  "--reporter", "current", "--pid", String(process.ppid), "--session", "host",
  "--metadata-path", "/integrations/codex/sessionId",
];
const guardedReporter = [
  ...reporter, "--if-metadata-at", "/integrations/codex", "--if-metadata", JSON.stringify(metadata.integrations.codex),
];
const resume = ["--cwd", input.cwd, "--", "codex", "resume", "current"];

test.test("maps only top-level work and manual compaction to lifecycle reports", async () => {
  /** @type {string[][]} */
  const commands = [];
  /** @param {string[]} commandArguments */
  function runCommand(commandArguments) {
    if (commandArguments[0] === "show") return JSON.stringify({ node: { kind: "terminal", metadata }, revision: "opaque" });
    if (commandArguments[0] === "metadata") return JSON.stringify(metadata);

    commands.push(commandArguments);

    return "";
  }

  const events = [
    { hook_event_name: "SessionStart", source: "resume" },
    { hook_event_name: "UserPromptSubmit", prompt: "private" },
    { hook_event_name: "PreCompact", trigger: "auto" },
    { hook_event_name: "PostCompact", trigger: "auto" },
    { hook_event_name: "SessionStart", source: "compact" },
    { hook_event_name: "Stop", agent_id: "child" },
    { hook_event_name: "SubagentStop" },
    { hook_event_name: "Stop" },
    { hook_event_name: "PreCompact", trigger: "manual" },
    { hook_event_name: "PostCompact", trigger: "manual" },
    { hook_event_name: "Interrupt" },
    { hook_event_name: "SessionEnd" },
  ];

  for (const event of events) {
    const response = await runCodexHook({ ...input, ...event }, { environment, runCommand });

    assert.deepEqual(response, event.hook_event_name === "Stop" ? {} : undefined);
  }

  assert.deepEqual(commands, [
    ["report", "--activity", "register", "--attention", "register", ...guardedReporter],
    ["report", "--activity", "busy", "--attention", "clear", "--register-if-missing", ...guardedReporter],
    ["report", "--activity", "idle", "--attention", "set", ...guardedReporter],
    ["report", "--activity", "busy", "--attention", "clear", "--register-if-missing", ...guardedReporter],
    ["report", "--activity", "idle", "--attention", "set", ...guardedReporter],
    ["report", "--activity", "idle", ...guardedReporter],
    ["report", "--activity", "unregister", "--attention", "unregister", ...reporter],
  ]);
});

test.test("only a top-level asynchronous question requests attention before the next submission", async () => {
  /** @type {string[][]} */
  const commands = [];
  const question = { ...input, hook_event_name: "PostToolUse", tool_name: "request_user_input_async" };
  const events = [
    { ...question, tool_name: "request_user_input" },
    { ...question, tool_name: "mcp__example__request_user_input_async" },
    { ...question, hook_event_name: "PermissionRequest" },
    { ...question, agent_id: "child" },
    question,
    { ...input, prompt: "answer" },
  ];

  for (const event of events) {
    const response = await runCodexHook(event, {
      environment,
      runCommand(commandArguments) {
        if (commandArguments[0] === "metadata") return JSON.stringify(metadata);

        commands.push(commandArguments);

        return "";
      },
    });

    assert.equal(response, undefined);
  }

  assert.deepEqual(commands, [
    ["report", "--attention", "set", ...guardedReporter],
    ["report", "--activity", "busy", "--attention", "clear", "--register-if-missing", ...guardedReporter],
  ]);
});

test.test("intercepts the existing explicit setup hook locally, including on failure", async () => {
  for (const prompt of ["$treety-codex:treety-setup", "$treety-setup", "/treety-setup"]) {
    const snapshot = JSON.stringify({ node: { kind: "terminal", env: { KEY: "private" } }, revision: "opaque" });
    const configured = JSON.stringify({
      sessionId: "current", features: ["resume", "activity", "attention"],
    });
    /** @type {string[][]} */
    const commands = [];
    const response = await runCodexHook({ ...input, prompt }, {
      environment,
      runCommand(commandArguments) {
        commands.push(commandArguments);

        return commandArguments[0] === "show" ? snapshot : "";
      },
    });

    assert.deepEqual(response, { decision: "block", reason: "Linked codex with resume, activity, attention." });
    assert.deepEqual(commands, [
      ["show", "--revision"],
      ["configure", "--session", "host", "--if-revision", "opaque",
        "--metadata-path", "/integrations/codex", "--metadata", configured, ...resume],
      ["report", "--activity", "register", "--attention", "register", ...reporter,
        "--if-metadata-at", "/integrations/codex", "--if-metadata", configured],
    ]);

    const failure = await runCodexHook({ ...input, prompt }, {
      environment,
      runCommand() { throw new Error("Unavailable."); },
    });

    assert.deepEqual(failure, { decision: "block", reason: "Unavailable." });
  }
});

test.test("never treats ordinary prompts or missing runtime context as setup", async () => {
  for (const missing of Object.keys(environment)) {
    let called = false;
    const options = {
      environment: { ...environment, [missing]: undefined },
      runCommand() {
        called = true;

        return "";
      },
    };

    assert.equal(await runCodexHook({ ...input, prompt: " $treety-setup " }, options), undefined);
    assert.deepEqual(await runCodexHook({ ...input, prompt: "$treety-setup" }, options), {
      decision: "block", reason: "$treety-setup must run inside a TreeTY terminal.",
    });
    assert.equal(called, false);
  }

  const options = { environment, runCommand() { throw new Error("Offline"); } };

  assert.equal(await runCodexHook(input, options), undefined);
  assert.deepEqual(await runCodexHook({ ...input, hook_event_name: "Stop" }, options), {});
});

test.test("loads the command hooks and writes the required stop JSON", () => {
  const hooks = JSON.parse(fs.readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8")).hooks;

  assert.equal(hooks.PostToolUse[0].matcher, "^request_user_input_async$");

  const events = [
    "SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "Interrupt", "SessionEnd", "PreCompact", "PostCompact",
  ];

  for (const event of events) {
    assert.equal(hooks[event][0].hooks[0].command, 'exec node "${PLUGIN_ROOT}/src/hook.js"');
  }

  const hookFilePath = url.fileURLToPath(new URL("./hook.js", import.meta.url));
  const hookResult = childProcess.spawnSync(process.execPath, [hookFilePath], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    input: JSON.stringify({ ...input, hook_event_name: "Stop" }),
  });

  assert.equal(hookResult.status, 0);
  assert.equal(hookResult.stderr, "");
  assert.equal(hookResult.stdout, "{}\n");
});
