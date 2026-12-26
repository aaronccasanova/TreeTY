import * as assert from "node:assert/strict";
import * as test from "node:test";

import { register } from "./hooks/register.js";

test.test("reports only main turns and retires the ending session after a switch", async () => {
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

function createMod() {
  const commands = [];
  const registeredCommands = [];
  const handlers = new Map();
  const api = {
    env: { get: async () => "present" },
    session: { id: async () => "current", cwd: async () => "/workspace with spaces" },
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
    async report(name, event = {}) {
      const forwarded = await handlers.get(name)(api, event, (input) => input);

      assert.equal(forwarded, event);
    },
    runCommand(command, args = "") {
      return handlers.get(command)(api, { command, args }, () => assert.fail("Forwarded a local command"));
    },
  };
}
