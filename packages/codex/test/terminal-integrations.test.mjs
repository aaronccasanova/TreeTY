import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as test from "node:test";

import { runCli } from "../../cli/dist/cli.js";
import { loadTreeStateFile, registerTreeNodeSession } from "../../core/dist/index.js";
import { runTerminalEvent } from "../src/terminal.js";

test.test("all seven feature selections preserve a custom launcher and control only selected signals", async (context) => {
  const fixture = await createTerminalFixture(context);

  for (let mask = 1; mask < 8; mask++) {
    const features = ["resume", "activity", "attention"].filter((feature, index) => mask & (1 << index));
    const metadata = { integrations: { codex: { sessionId: "current", features } } };
    const activity = features.includes("activity");
    const attention = features.includes("attention");

    await fixture.run("configure", "--metadata", JSON.stringify(metadata), "--cwd", "/custom", "--", "launcher");
    await fixture.run("attention", "set");
    const terminal = await fixture.readTerminal();

    await fixture.report("start");
    await fixture.report("busy");
    const busy = await fixture.readState();
    const session = busy.sessions["host-session"];

    assert.equal(session.activity?.state, activity ? "busy" : undefined);
    assert.equal(Boolean(session.attentionReporter), attention);
    assert.equal(Boolean(busy.needsAttention), !attention);

    for (const reporter of Object.values(session)) {
      assert.equal(reporter.metadataPath, "/integrations/codex/sessionId");
    }

    await fixture.run("attention", "clear");
    await fixture.report("request-attention");
    const requested = await fixture.readState();

    assert.equal(Boolean(requested.needsAttention), attention);
    assert.deepEqual(requested.sessions, busy.sessions);

    await fixture.run("attention", "set");
    await fixture.report("idle");
    assert.equal((await fixture.readState()).needsAttention, true);

    await fixture.run("attention", "clear");
    await fixture.report("busy");
    await fixture.report("idle");
    assert.equal((await fixture.readState()).needsAttention, undefined);

    await fixture.report("busy");
    await fixture.report("complete");
    const complete = await fixture.readState();

    assert.equal(Boolean(complete.needsAttention), attention);
    assert.equal(complete.sessions["host-session"].activity?.state, activity ? "idle" : undefined);

    await fixture.run("attention", "set");
    await fixture.report("cancel");
    const cancelled = await fixture.readState();

    assert.equal(Boolean(cancelled.needsAttention), !attention);
    assert.equal(cancelled.sessions["host-session"].activity?.state, activity ? "idle" : undefined);

    await fixture.report("end");
    assert.deepEqual((await fixture.readState()).sessions["host-session"], {});
    assert.deepEqual(await fixture.readTerminal(), terminal);
  }
});

test.test("attention requests preserve idle state and independent activity reporters", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.report("link");
  const idle = await fixture.readState();

  await fixture.report("request-attention");
  assert.deepEqual(await fixture.readState(), { ...idle, needsAttention: true });
  await fixture.report("busy");
  assert.equal((await fixture.readState()).needsAttention, undefined);

  await fixture.report("link", { features: "attention" });
  const independent = ["--reporter", "other", "--pid", "432"];

  await fixture.run("report", "--activity", "register", ...independent);
  await fixture.run("report", "--activity", "busy", ...independent);
  const busy = await fixture.readState();

  await fixture.report("request-attention");
  assert.deepEqual(await fixture.readState(), { ...busy, needsAttention: true });
  await fixture.report("busy");
  assert.deepEqual(await fixture.readState(), busy);
});

test.test("only an explicit resume selection for the current session fills an empty startup command", async (context) => {
  const fixture = await createTerminalFixture(context);

  for (const features of [undefined, [], ["resume", "resume"], ["unknown"], null, "activity", ["activity"]]) {
    const metadata = { integrations: { codex: { sessionId: "current", features } } };

    await fixture.run("metadata", "set", JSON.stringify(metadata));
    await fixture.report("start");
    assert.equal((await fixture.readTerminal()).command, undefined);

    const session = (await fixture.readState()).sessions["host-session"];

    assert.equal(Boolean(session.activity), features === undefined || features?.[0] === "activity");
    assert.equal(Boolean(session.attentionReporter), features === undefined);
    await fixture.report("end");
  }

  await fixture.run("metadata", "set", '{"integrations":{"codex":{"sessionId":"other","features":["resume"]}}}');
  await fixture.report("start");
  assert.equal((await fixture.readTerminal()).command, undefined);

  await fixture.run("metadata", "set-path", "/integrations/codex/sessionId", '"current"');
  await fixture.report("start");
  const terminal = await fixture.readTerminal();

  assert.deepEqual(terminal.command, { executable: "codex", args: ["resume", "current"] });
  assert.equal(terminal.cwd, "/work");
  assert.deepEqual((await fixture.readState()).sessions["host-session"], {});
});

test.test("link and unlink preserve unrelated settings, reports, and unowned commands", async (context) => {
  const fixture = await createTerminalFixture(context);
  const independent = ["--reporter", "independent", "--pid", "321"];
  const metadata = { owner: "team", integrations: { codex: { extra: true }, other: { sessionId: "other" } } };

  await fixture.run("metadata", "set", JSON.stringify(metadata));
  await fixture.run("report", "--activity", "register", ...independent);
  await fixture.run("report", "--activity", "busy", ...independent);
  await fixture.report("link", { features: "attention" });
  await fixture.report("busy");
  await fixture.report("complete");
  await fixture.report("unlink");

  assert.deepEqual((await fixture.readTerminal()).metadata, metadata);
  assert.equal((await fixture.readState()).sessions["host-session"].activity.state, "busy");
  assert.equal((await fixture.readState()).needsAttention, true);

  await fixture.report("link");
  await fixture.report("link", { cwd: "/elsewhere", features: "activity" });
  await fixture.report("unlink");

  assert.equal((await fixture.readTerminal()).cwd, "/work");
  assert.equal((await fixture.readTerminal()).command.executable, "codex");

  await fixture.report("link");
  await fixture.run("configure", "--", "custom");
  await fixture.report("unlink");
  assert.equal((await fixture.readTerminal()).command.executable, "custom");

  await fixture.report("link");
  await fixture.report("unlink");
  await fixture.report("unlink");
  assert.equal((await fixture.readTerminal()).command, undefined);
  assert.equal((await fixture.readState()).needsAttention, true);
});

test.test("stale events cannot revive a reporter or replace another process or session", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.report("link");
  await fixture.report("busy");
  await fixture.report("end");
  const ended = await fixture.readState();

  assert.deepEqual(ended.sessions["host-session"], {});
  await fixture.reportLate("request-attention");
  await fixture.reportLate("complete");
  assert.deepEqual(await fixture.readState(), ended);

  await fixture.report("start");
  await fixture.report("busy");
  await fixture.run("metadata", "set-path", "/integrations/codex/features", '["attention"]');
  await fixture.report("start", { processId: "222" });
  const replacement = await fixture.readState();

  assert.equal(replacement.sessions["host-session"].activity, undefined);
  assert.equal(replacement.sessions["host-session"].attentionReporter.processId, 222);
  assert.equal(replacement.needsAttention, undefined);
  await fixture.reportLate("request-attention");
  await fixture.reportLate("complete");
  await fixture.reportLate("end");
  assert.deepEqual(await fixture.readState(), replacement);

  await fixture.run("metadata", "set-path", "/integrations/codex/sessionId", '"replacement"');
  const terminal = await fixture.readTerminal();

  await fixture.reportLate("request-attention", { processId: "222" });
  assert.deepEqual(await fixture.readState(), replacement);
  await fixture.reportLate("busy");
  await fixture.reportLate("complete");
  await assert.rejects(fixture.report("unlink"));
  assert.deepEqual(await fixture.readTerminal(), terminal);
  assert.deepEqual(await fixture.readState(), replacement);
});

test.test("busy can recover a missed start without displacing an independent reporter", async (context) => {
  const fixture = await createTerminalFixture(context);
  const metadata = { integrations: { codex: { sessionId: "current", features: ["activity"] } } };

  await fixture.run("metadata", "set", JSON.stringify(metadata));
  await fixture.run("attention", "set");
  await fixture.report("busy");
  const busy = await fixture.readState();

  assert.equal(busy.sessions["host-session"].activity.state, "busy");
  assert.equal(busy.sessions["host-session"].activity.processId, 111);
  assert.equal(busy.needsAttention, true);

  await fixture.run("report", "--activity", "register", "--reporter", "builder", "--pid", "222");
  const replacement = await fixture.readState();

  await fixture.reportLate("busy");
  assert.deepEqual(await fixture.readState(), replacement);
});

test.test("a completion is one guarded write even when feature selection changes mid-event", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.report("link");
  await fixture.report("busy");
  const busy = await fixture.readState();
  let reportCount = 0;

  await fixture.reportLate("complete", {
    async runCommand(commandArguments) {
      if (commandArguments[0] === "report") {
        reportCount++;
        await fixture.run("metadata", "set-path", "/integrations/codex/features", '["activity"]');
      }

      return fixture.run(...commandArguments);
    },
  });

  assert.equal(reportCount, 1);
  assert.deepEqual(await fixture.readState(), busy);
});

test.test("link rejects a concurrent edit instead of overwriting it with a stale snapshot", async (context) => {
  const fixture = await createTerminalFixture(context);

  await assert.rejects(fixture.report("link", {
    async runCommand(commandArguments) {
      if (commandArguments[0] === "configure") await fixture.run("configure", "--", "new-launcher");

      return fixture.run(...commandArguments);
    },
  }), /changed since it was read/);

  const terminal = await fixture.readTerminal();

  assert.equal(terminal.command.executable, "new-launcher");
  assert.equal(terminal.metadata, undefined);
  assert.deepEqual((await fixture.readState()).sessions["host-session"], {});
});

test.test("invalid features, incompatible metadata, and retired host sessions fail before linking", async (context) => {
  const fixture = await createTerminalFixture(context);
  const terminal = await fixture.readTerminal();

  for (const features of ["", "activity,activity", "unknown", "resume,", "resume,other"]) {
    await assert.rejects(fixture.report("link", { features }));
  }

  for (const sessionId of ["", "bad id", "--invalid"]) {
    await assert.rejects(fixture.report("link", { sessionId }), /Invalid session ID/);
  }

  for (const processId of ["0", "invalid", "1.2"]) {
    await assert.rejects(fixture.report("link", { processId }), /Invalid reporter PID/);
  }

  await assert.rejects(fixture.report("typo"), /Unknown terminal event/);
  await assert.rejects(fixture.report("link", { hostSessionId: "retired" }));
  assert.deepEqual(await fixture.readTerminal(), terminal);

  await fixture.run("metadata", "set", '{"integrations":"reserved"}');
  await assert.rejects(fixture.report("link"));
  assert.deepEqual((await fixture.readTerminal()).metadata, { integrations: "reserved" });
  assert.deepEqual((await fixture.readState()).sessions["host-session"], {});
});

test.test("a changed selection releases only the superseded reporters", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.report("link");
  await fixture.report("busy");
  await fixture.run("metadata", "set-path", "/integrations/codex/features", '["attention"]');
  await fixture.report("complete");

  const completed = await fixture.readState();

  assert.equal(completed.needsAttention, true);
  assert.equal(completed.sessions["host-session"].activity, undefined);
  assert.equal(completed.sessions["host-session"].attentionReporter.processId, 111);

  await fixture.run("metadata", "set-path", "/integrations/codex/features", '["resume"]');
  await fixture.report("start", { processId: "222" });
  assert.deepEqual((await fixture.readState()).sessions["host-session"], {});
  assert.equal((await fixture.readState()).needsAttention, true);
});

test.test("an invalid selection retires this process without announcing a completion", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.report("link");
  await fixture.report("busy");
  await fixture.run("metadata", "set-path", "/integrations/codex/features", '["unknown"]');
  await fixture.report("complete");

  const state = await fixture.readState();

  assert.deepEqual(state.sessions["host-session"], {});
  assert.equal(state.needsAttention, undefined);
});

test.test("unrelated metadata edits preserve a pending completion and stay out of command arguments", async (context) => {
  const fixture = await createTerminalFixture(context);

  await fixture.run("configure", "--env", "KEY=private", "--metadata", '{"owner":"private"}');

  async function runCommand(commandArguments) {
    assert.doesNotMatch(JSON.stringify(commandArguments), /private/);

    if (commandArguments.includes("idle")) await fixture.run("metadata", "set-path", "/owner", '"new owner"');

    return fixture.run(...commandArguments);
  }

  for (const action of ["link", "busy", "complete", "unlink"]) await fixture.report(action, { runCommand });

  assert.equal((await fixture.readState()).needsAttention, true);
  assert.equal((await fixture.readTerminal()).metadata.owner, "new owner");
});

async function createTerminalFixture(context) {
  const temporaryDirPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "treety-terminal-")));
  const treeConfigFilePath = path.join(temporaryDirPath, ".treety", "tree.json");

  context.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  async function runCommand(commandArguments) {
    const messages = [];
    const errors = [];
    const exitCode = await runCli(commandArguments, {
      currentDirPath: temporaryDirPath,
      homeDirPath: temporaryDirPath,
      environment: { TREETY_NODE_ID: "shell", TREETY_SESSION_ID: "host-session" },
      output: {
        writeOutput: message => messages.push(message),
        writeError: message => errors.push(message),
      },
    });

    if (exitCode !== 0) throw new Error(errors.join("\n"));

    return messages.join("\n");
  }

  function report(action, options) {
    return runTerminalEvent({
      key: "codex",
      action,
      sessionId: "current",
      processId: "111",
      hostSessionId: "host-session",
      cwd: "/work",
      command: ["codex", "resume", "current"],
      runCommand,
      ...options,
    });
  }

  await runCommand(["init"]);
  await runCommand(["add", "terminal", "Shell", "--id", "shell"]);
  await registerTreeNodeSession(treeConfigFilePath, "shell", "host-session");

  return {
    report,
    run: (...commandArguments) => runCommand(commandArguments),
    readTerminal: async () => JSON.parse(await runCommand(["show"])),
    readState: async () => (await loadTreeStateFile(treeConfigFilePath)).nodes.shell,
    async reportLate(action, options) {
      try {
        await report(action, options);
      } catch (error) {
        assert.match(error.message, /no longer registered|does not match|metadata changed since it was read/);
      }
    },
  };
}
