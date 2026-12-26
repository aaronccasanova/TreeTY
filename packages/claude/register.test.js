import * as assert from "node:assert/strict";
import * as test from "node:test";

import { register } from "./hooks/register.js";

const registerSignals = ["--activity", "register", "--attention", "register"];
const unregisterSignals = ["--activity", "unregister", "--attention", "unregister"];
const busy = ["--activity", "busy", "--attention", "clear", "--register-if-missing"];
const idle = ["--activity", "idle"];
const complete = ["--activity", "idle", "--attention", "set"];
const requestAttention = ["--attention", "set"];
const cancel = ["--activity", "idle", "--attention", "clear"];

test.test("falls back to main turns on older builds and retires the ending session after a switch", async () => {
  const mod = createMod();

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.report("turn.start", { agentId: "child" });
  await mod.report("turn.complete", { agentId: "child", reason: "answer" });
  await mod.report("turn.complete", { reason: "answer", answer: "private" });
  await mod.report("turn.start");
  await mod.report("turn.complete", { isAborted: true });
  mod.api.session.cwd = async () => { throw new Error("Session has ended."); };
  await mod.report("session.end", { sessionId: "previous" });

  const reporter = [
    "--reporter", "current", "--pid", "721", "--session", "host",
    "--metadata-path", "/integrations/claude/sessionId",
    "--if-metadata-at", "/integrations/claude", "--if-metadata", JSON.stringify(mod.terminal.metadata.integrations.claude),
  ];

  assert.deepEqual(mod.commands, [
    ["treety", "show", "--revision"],
    ["treety", "report", ...registerSignals, ...reporter],
    ["treety", "metadata", "get"],
    ["treety", "report", ...busy, ...reporter],
    ["treety", "metadata", "get"],
    ["treety", "report", ...complete, ...reporter],
    ["treety", "metadata", "get"],
    ["treety", "report", ...busy, ...reporter],
    ["treety", "metadata", "get"],
    ["treety", "report", ...idle, ...reporter],
    ["treety", "report", ...unregisterSignals, "--reporter", "previous", "--pid", "721",
      "--session", "host", "--metadata-path", "/integrations/claude/sessionId"],
  ]);
});

test.test("local commands and dialogs leave activity and attention alone between runs", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("waiting", "dialog open");
  await mod.changeStatus("busy");
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals]);

  await mod.changeStatus("busy");
  await mod.runCommand("treety-link");
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals, registerSignals]);

  await mod.report("turn.start");
  await mod.changeStatus("idle");
  await mod.advance(1000);
  await mod.changeStatus("waiting", "dialog open");
  await mod.changeStatus("busy");
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals, registerSignals, busy, complete]);
});

test.test("manual compaction reports work and completion without any turn events", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  assert.deepEqual(await mod.runCommand("compact"), { text: "Compacted" });
  assert.deepEqual(mod.reports(), [registerSignals, busy]);

  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);
});

test.test("a subagent can start work without a main turn on builds with session state", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.spawnAgent("worker");
  await mod.report("turn.complete", { agentId: "worker", reason: "answer" });
  await mod.changeStatus("idle");
  await mod.advance(1000);

  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);
});

test.test("waiting for input marks the terminal until work resumes", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.changeStatus("busy");
  await mod.changeStatus("waiting");
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);

  await mod.changeStatus("busy");
  await mod.report("turn.complete", { reason: "answer" });
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete, busy, complete]);
});

test.test("an open question keeps attention when the last running background agent finishes", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.spawnAgent("first");
  await mod.spawnAgent("second");

  mod.api.agent.list = async () => [
    { id: "first", status: "running" },
    { id: "second", status: "running" },
  ];

  await mod.changeStatus("waiting", "input needed");
  assert.deepEqual(mod.reports(), [registerSignals, busy, requestAttention]);

  await mod.report("turn.complete", { agentId: "first" });
  assert.deepEqual(mod.reports(), [registerSignals, busy, requestAttention]);

  await mod.report("turn.complete", { agentId: "second" });
  assert.deepEqual(mod.reports(), [registerSignals, busy, requestAttention, idle]);

  await mod.changeStatus("busy");
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.reports().slice(-2), [busy, complete]);
});

test.test("answering while a background agent works ends the wait before the agent finishes", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.spawnAgent("worker");
  mod.api.agent.list = async () => [{ id: "worker", status: "running" }];
  await mod.changeStatus("waiting");
  await mod.changeStatus("busy");
  await mod.report("turn.complete", { agentId: "worker" });

  assert.deepEqual(mod.reports(), [registerSignals, busy, requestAttention, busy]);
});

test.test("a late agent list cannot restore attention after an answer", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.spawnAgent("worker");

  mod.api.agent.list = async () => {
    await mod.changeStatus("busy");

    return [{ id: "worker", status: "running" }];
  };

  await mod.changeStatus("waiting");
  await mod.report("turn.complete", { agentId: "worker" });
  assert.deepEqual(mod.reports(), [registerSignals, busy, busy]);
});

test.test("a foreground, blocked, or already finished agent does not keep a wait busy", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.spawnAgent("foreground", false);
  await mod.spawnAgent("blocked");
  await mod.spawnAgent("finished", true, true);

  mod.api.agent.list = async () => [
    { id: "foreground", status: "running" },
    { id: "blocked", status: "waiting" },
    { id: "finished", status: "completed" },
  ];

  await mod.changeStatus("waiting");
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);

  await mod.changeStatus("busy");
  delete mod.api.agent;
  await mod.changeStatus("waiting");
  assert.deepEqual(mod.reports().slice(-2), [busy, complete]);
});

test.test("a background agent and its continuation share one busy interval", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.report("turn.start", { agentId: "child" });
  await mod.report("turn.complete", { reason: "answer" });
  await mod.advance(2000);
  assert.deepEqual(mod.reports(), [registerSignals, busy]);

  await mod.report("turn.complete", { agentId: "child", isAborted: true });
  await mod.changeStatus("idle");
  await mod.advance(800);
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.advance(500);
  assert.deepEqual(mod.reports(), [registerSignals, busy]);

  await mod.changeStatus("idle");
  await mod.report("turn.complete", { reason: "answer" });
  await mod.advance(1000);
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);
});

test.test("interrupted turns settle without marks in either event order", async () => {
  for (const idleFirst of [true, false]) {
    const mod = createMod("idle");

    await mod.report("session.start");
    await mod.changeStatus("busy");
    await mod.report("turn.start");
    if (idleFirst) await mod.changeStatus("idle");
    await mod.report("turn.complete", { isAborted: true });
    if (!idleFirst) await mod.changeStatus("idle");
    await mod.advance(1000);
    assert.deepEqual(mod.reports(), [registerSignals, busy, idle]);

    await mod.changeStatus("busy");
    await mod.report("turn.start");
    await mod.changeStatus("idle");
    await mod.advance(1000);
    assert.deepEqual(mod.reports().slice(-2), [busy, complete]);
  }
});

test.test("interrupting a prompt dismisses its attention mark without reporting more work", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.changeStatus("waiting");
  await mod.report("session.stop", { isTurnRunning: true });
  await mod.changeStatus("idle");
  await mod.advance(1000);

  assert.deepEqual(mod.reports(), [registerSignals, busy, complete, cancel]);
});

test.test("a denied permission can interrupt a turn even when its completion reports an answer", async () => {
  for (const busyFirst of [false, true]) {
    const mod = createMod("idle");

    await mod.report("session.start");
    await mod.report("turn.start");
    await mod.changeStatus("waiting", "permission prompt");
    await mod.report("classic.Interrupt", { hook_event_name: "Interrupt", source: "user", reason: "permission_denied" });
    if (busyFirst) await mod.changeStatus("busy");
    await mod.changeStatus("idle");
    await mod.report("turn.complete", { reason: "answer" });
    await mod.advance(1000);

    assert.deepEqual(mod.reports(), busyFirst
      ? [registerSignals, busy, complete, busy, idle]
      : [registerSignals, busy, complete, cancel]);
  }
});

test.test("an answer without an interruption signal still requests review", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.changeStatus("waiting", "input needed");
  await mod.changeStatus("idle");
  await mod.report("turn.complete", { reason: "answer" });
  await mod.advance(1000);

  assert.deepEqual(mod.reports(), [registerSignals, busy, complete, complete]);
});

test.test("a failed relink leaves the prior session's completion pending", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.changeStatus("idle");

  const run = mod.api.process.run;

  mod.api.process.run = async () => ({ exitCode: 1, stderr: "Invalid features", stdout: "" });
  const response = await mod.runCommand("treety-link", "--features unknown");

  assert.equal(response.text, "Invalid features");
  mod.api.process.run = run;
  await mod.advance(1000);

  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);
});

test.test("pending completion cannot outlive the session, a link change, or new work", async () => {
  for (const change of ["end", "switch", "link", "unlink", "busy"]) {
    const mod = createMod("idle");

    await mod.report("session.start");
    await mod.changeStatus("busy");
    await mod.report("turn.start");
    await mod.changeStatus("idle");

    if (change === "end") await mod.report("session.end", { sessionId: "current" });
    if (change === "switch") mod.api.session.id = async () => "replacement";
    if (change === "link" || change === "unlink") await mod.runCommand("treety-" + change);
    if (change === "busy") mod.api.session.info = async () => ({ state: { status: "busy" } });

    await mod.advance(2000);
    assert.equal(mod.reports().some((report) => report.includes("set")), false, change);
  }
});

test.test("handles both local commands without forwarding a prompt", async () => {
  const mod = createMod();

  delete mod.api.process.hookEnv;

  await mod.report("session.start");
  assert.deepEqual(mod.registeredCommands, ["treety-link", "treety-unlink"]);

  const response = await mod.runCommand("treety-link", "--features activity,attention");
  assert.deepEqual(response, { text: "Linked claude with activity, attention.", isTextDisplayOnly: true });

  const linkedMetadata = JSON.stringify({ sessionId: "current", features: ["activity", "attention"] });
  const configure = [
    "treety", "configure", "--session", "host", "--if-revision", "opaque",
    "--metadata-path", "/integrations/claude", "--metadata",
  ];
  const reporter = [
    "--reporter", "current", "--pid", "parent", "--session", "host",
    "--metadata-path", "/integrations/claude/sessionId", "--if-metadata-at", "/integrations/claude", "--if-metadata",
  ];

  assert.deepEqual(await mod.runCommand("treety-unlink"), { text: "Unlinked claude.", isTextDisplayOnly: true });
  assert.deepEqual(mod.commands.slice(2), [
    ["treety", "show", "--revision"],
    [...configure, linkedMetadata],
    ["treety", "report", ...registerSignals, ...reporter, linkedMetadata],
    ["treety", "show", "--revision"],
    [...configure, "{}"],
    ["treety", "report", ...unregisterSignals, ...reporter, "{}"],
  ]);

  await mod.runCommand("treety-link", "--features activity --pid 123");
  await mod.runCommand("treety-unlink", "unexpected");
  assert.equal(mod.commands.length, 8);
});

test.test("linking with resume supplies the Claude command and working directory", async () => {
  const mod = createMod();

  mod.terminal.env = { TOKEN: "private-environment-value" };
  mod.terminal.metadata = {
    owner: "private-metadata-value",
    integrations: { other: { sessionId: "private-other-session" } },
  };

  await mod.runCommand("treety-link");
  assert.deepEqual(mod.commands[1], [
    "treety", "configure", "--session", "host", "--if-revision", "opaque",
    "--metadata-path", "/integrations/claude", "--metadata",
    JSON.stringify({ sessionId: "current", features: ["resume", "activity", "attention"] }),
    "--cwd", "/workspace with spaces", "--", "claude", "--resume", "current",
  ]);

  await mod.report("turn.start");
  await mod.report("turn.complete", { reason: "answer" });
  assert.deepEqual(mod.reports(), [registerSignals, busy, complete]);

  mod.terminal.command = { executable: "claude", args: ["--resume", "current"] };
  await mod.runCommand("treety-unlink");
  assert.equal(mod.commands.at(-2).at(-1), "--clear-command");
  assert.doesNotMatch(JSON.stringify(mod.commands), /private-/);
});

test.test("a missing link guards its report against a concurrent link", async () => {
  const mod = createMod();

  delete mod.terminal.metadata.integrations.claude;
  await mod.report("session.start");
  assert.deepEqual(mod.reports(), [unregisterSignals]);
  assert.deepEqual(mod.commands.at(-1).slice(-4), ["--if-metadata-at", "/integrations/claude", "--if-metadata", "null"]);
});

test.test("a resume-only link retires both signals for its own path", async () => {
  const mod = createMod();

  await mod.runCommand("treety-link", "--features resume");
  assert.deepEqual(mod.reports(), [[...unregisterSignals, "--unregister-by-path"]]);
  assert.deepEqual(mod.commands.at(-1).slice(-4), [
    "--if-metadata-at", "/integrations/claude", "--if-metadata",
    JSON.stringify({ sessionId: "current", features: ["resume"] }),
  ]);
});

test.test("each event honors the current metadata and feature selection", async () => {
  const mod = createMod();

  mod.terminal.metadata.integrations.claude.features = ["activity"];
  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.report("turn.complete", { reason: "answer" });

  mod.terminal.metadata.integrations.claude.features = ["attention"];
  await mod.report("turn.start");
  await mod.report("turn.complete", { reason: "answer" });

  mod.terminal.metadata.integrations.claude.sessionId = "another";
  await mod.report("turn.start");
  await mod.report("turn.complete", { reason: "answer" });

  assert.deepEqual(mod.reports(), [
    ["--activity", "register", "--attention", "unregister", "--unregister-by-path"],
    ["--activity", "busy", "--attention", "unregister", "--register-if-missing"],
    ["--activity", "idle", "--attention", "unregister"],
    ["--activity", "unregister", "--attention", "clear", "--register-if-missing"],
    ["--activity", "unregister", "--attention", "set"],
  ]);
  assert.deepEqual(mod.commands.slice(-2), [["treety", "metadata", "get"], ["treety", "metadata", "get"]]);
});

test.test("skips the CLI outside managed terminals and lets turns proceed on CLI failure", async () => {
  const mod = createMod();

  for (const missing of ["TREETY_CONFIG_FILE", "TREETY_NODE_ID", "TREETY_SESSION_ID"]) {
    mod.api.env.get = async (name) => name === missing ? undefined : "present";
    await mod.report("turn.start");
    await mod.report("turn.complete");
    assert.match((await mod.runCommand("treety-link")).text, /TreeTY terminal/);
  }

  assert.deepEqual(mod.commands, []);

  mod.api.env.get = async () => "present";
  mod.api.process.run = async () => { throw new Error("unavailable"); };

  await mod.report("turn.start");
  assert.match((await mod.runCommand("treety-link")).text, /PATH/);
});

function createMod(initialStatus) {
  let status = initialStatus;
  let now = 0;
  const terminal = { kind: "terminal", id: "node", metadata: { integrations: { claude: { sessionId: "current" } } } };
  const timers = new Set();
  const commands = [];
  const registeredCommands = [];
  const handlers = new Map();
  const api = {
    env: { get: async (name) => name === "TREETY_SESSION_ID" ? "host" : "present" },
    agent: { list: async () => [] },
    session: {
      id: async () => "current",
      cwd: async () => "/workspace with spaces",
      info: async () => status ? { state: { status } } : {},
    },
    clock: {
      after(delay, callback) {
        const timer = { at: now + delay, callback, cancel: () => timers.delete(timer) };

        timers.add(timer);

        return timer;
      },
    },
    command: { register: async (command) => registeredCommands.push(command.name) },
    process: {
      hookEnv: async () => ({ CLAUDE_PID: "721" }),
      run: async (command) => {
        commands.push(command);

        let stdout = "";

        if (command[1] === "show") stdout = JSON.stringify({ node: terminal, revision: "opaque" });
        if (command[1] === "metadata") stdout = JSON.stringify(terminal.metadata);
        if (command[1] === "configure" && command.includes("--metadata")) {
          terminal.metadata.integrations.claude = JSON.parse(command[command.indexOf("--metadata") + 1]);
        }

        return { exitCode: 0, stdout, stderr: "" };
      },
    },
  };

  register((name, matcher, handler) => {
    handlers.set(matcher.command ?? name, handler ?? matcher);
  });

  return {
    api,
    commands,
    registeredCommands,
    terminal,
    reports: () => commands
      .filter((command) => command[1] === "report")
      .map((command) => command.slice(2, command.indexOf("--reporter"))),
    async advance(milliseconds) {
      now += milliseconds;

      for (const timer of timers) {
        if (timer.at > now) continue;

        timers.delete(timer);
        await timer.callback();
      }
    },
    changeStatus(nextStatus, waitingFor) {
      status = nextStatus;

      return this.report("session.state", { status, waitingFor });
    },
    async report(name, event = {}) {
      const next = Object.assign((input) => input, { event: name });

      for (const [pattern, handler] of handlers) {
        if (pattern !== name && !(pattern.endsWith(".*") && name.startsWith(pattern.slice(0, -1)))) continue;

        assert.equal(await handler(api, event, next), event);
      }
    },
    async spawnAgent(agentId, background = true, finishBeforeReturn = false) {
      const result = { agentId, model: "test" };

      const next = async () => {
        await this.report("turn.start", { agentId });
        if (finishBeforeReturn) await this.report("turn.complete", { agentId });

        return result;
      };

      assert.equal(await handlers.get("agent.spawn")(api, { background }, next), result);
    },
    runCommand(command, args = "") {
      const event = { command, args };
      const next = (input) => {
        assert.equal(command, "compact", "Forwarded a local command");
        assert.equal(input, event);

        return { text: "Compacted" };
      };

      return handlers.get(command)(api, event, next);
    },
  };
}
