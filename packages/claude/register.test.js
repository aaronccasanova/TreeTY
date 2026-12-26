import * as assert from "node:assert/strict";
import * as test from "node:test";

import { register } from "./hooks/register.js";

test.test("falls back to main turns on older builds and retires the ending session after a switch", async () => {
  const mod = createMod();

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.report("turn.start", { agentId: "child" });
  await mod.report("turn.complete", { agentId: "child", reason: "answer" });
  await mod.report("turn.complete", { reason: "answer", answer: "private" });
  await mod.report("turn.start");
  await mod.report("turn.complete", { isAborted: true });
  await mod.report("session.end", { sessionId: "previous" });

  assert.deepEqual(mod.commands, [
    ["treety", "integration", "claude", "start", "--reporter", "current", "--pid", "721",
      "--cwd", "/workspace with spaces", "--", "claude", "--resume", "current"],
    ["treety", "integration", "claude", "busy", "--reporter", "current", "--pid", "721"],
    ["treety", "integration", "claude", "complete", "--reporter", "current", "--pid", "721"],
    ["treety", "integration", "claude", "busy", "--reporter", "current", "--pid", "721"],
    ["treety", "integration", "claude", "idle", "--reporter", "current", "--pid", "721"],
    ["treety", "integration", "claude", "end", "--reporter", "previous", "--pid", "721"],
  ]);
});

test.test("manual compaction reports work and completion without any turn events", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  assert.deepEqual(mod.actions(), ["start", "busy"]);

  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.actions(), ["start", "busy", "complete"]);
});

test.test("waiting for input marks the terminal until work resumes", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.report("turn.start");
  await mod.changeStatus("busy");
  await mod.changeStatus("waiting");
  assert.deepEqual(mod.actions(), ["start", "busy", "complete"]);

  await mod.changeStatus("busy");
  await mod.report("turn.complete", { reason: "answer" });
  await mod.changeStatus("idle");
  await mod.advance(1000);
  assert.deepEqual(mod.actions(), ["start", "busy", "complete", "busy", "complete"]);
});

test.test("a background agent and its continuation share one busy interval", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.report("turn.start", { agentId: "child" });
  await mod.report("turn.complete", { reason: "answer" });
  await mod.advance(2000);
  assert.deepEqual(mod.actions(), ["start", "busy"]);

  await mod.report("turn.complete", { agentId: "child", isAborted: true });
  await mod.changeStatus("idle");
  await mod.advance(800);
  await mod.changeStatus("busy");
  await mod.report("turn.start");
  await mod.advance(500);
  assert.deepEqual(mod.actions(), ["start", "busy"]);

  await mod.changeStatus("idle");
  await mod.report("turn.complete", { reason: "answer" });
  await mod.advance(1000);
  assert.deepEqual(mod.actions(), ["start", "busy", "complete"]);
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
    assert.deepEqual(mod.actions(), ["start", "busy", "idle"]);

    await mod.changeStatus("busy");
    await mod.changeStatus("idle");
    await mod.advance(1000);
    assert.deepEqual(mod.actions().slice(-2), ["busy", "complete"]);
  }
});

test.test("interrupting a prompt dismisses its attention mark without reporting more work", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.changeStatus("waiting");
  await mod.report("session.stop", { isTurnRunning: true });
  await mod.changeStatus("idle");
  await mod.advance(1000);

  assert.deepEqual(mod.actions(), ["start", "busy", "complete", "cancel"]);
});

test.test("a failed relink leaves the prior session's completion pending", async () => {
  const mod = createMod("idle");

  await mod.report("session.start");
  await mod.changeStatus("busy");
  await mod.changeStatus("idle");

  const run = mod.api.process.run;

  mod.api.process.run = async () => ({ exitCode: 1, stderr: "Invalid features", stdout: "" });
  const response = await mod.runCommand("treety-link", "--features unknown");

  assert.equal(response.text, "Invalid features");
  mod.api.process.run = run;
  await mod.advance(1000);

  assert.deepEqual(mod.actions(), ["start", "busy", "complete"]);
});

test.test("pending completion cannot outlive the session, a link change, or new work", async () => {
  for (const change of ["end", "switch", "link", "unlink", "busy"]) {
    const mod = createMod("idle");

    await mod.report("session.start");
    await mod.changeStatus("busy");
    await mod.changeStatus("idle");

    if (change === "end") await mod.report("session.end", { sessionId: "current" });
    if (change === "switch") mod.api.session.id = async () => "replacement";
    if (change === "link" || change === "unlink") await mod.runCommand("treety-" + change);
    if (change === "busy") mod.api.session.info = async () => ({ state: { status: "busy" } });

    await mod.advance(2000);
    assert.equal(mod.actions().includes("complete"), false, change);
  }
});

test.test("handles both local commands without forwarding a prompt", async () => {
  const mod = createMod();

  delete mod.api.process.hookEnv;

  await mod.report("session.start");
  assert.deepEqual(mod.registeredCommands, ["treety-link", "treety-unlink"]);

  const response = await mod.runCommand("treety-link", "--features activity,attention");
  assert.deepEqual(response, { text: "Done.", isTextDisplayOnly: true });

  await mod.runCommand("treety-unlink");

  assert.deepEqual(mod.commands.slice(1), [
    ["treety", "integration", "claude", "link", "--reporter", "current",
      "--cwd", "/workspace with spaces", "--features", "activity,attention",
      "--", "claude", "--resume", "current"],
    ["treety", "integration", "claude", "unlink", "--reporter", "current",
      "--", "claude", "--resume", "current"],
  ]);

  await mod.runCommand("treety-link", "--features activity --pid 123");
  await mod.runCommand("treety-unlink", "unexpected");
  assert.equal(mod.commands.length, 3);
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
  const timers = new Set();
  const commands = [];
  const registeredCommands = [];
  const handlers = new Map();
  const api = {
    env: { get: async () => "present" },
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

        return { exitCode: 0, stdout: "Done.\n", stderr: "" };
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
    actions: () => commands.map((command) => command[3]),
    async advance(milliseconds) {
      now += milliseconds;

      for (const timer of timers) {
        if (timer.at > now) continue;

        timers.delete(timer);
        await timer.callback();
      }
    },
    changeStatus(nextStatus) {
      status = nextStatus;

      return this.report("session.state", { status });
    },
    async report(name, event = {}) {
      const next = Object.assign((input) => input, { event: name });

      for (const [pattern, handler] of handlers) {
        if (pattern !== name && !(pattern === "session.*" && name.startsWith("session."))) continue;

        assert.equal(await handler(api, event, next), event);
      }
    },
    runCommand(command, args = "") {
      return handlers.get(command)(api, { command, args }, () => assert.fail("Forwarded a local command"));
    },
  };
}
