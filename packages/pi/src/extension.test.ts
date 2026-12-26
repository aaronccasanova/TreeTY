import * as assert from "node:assert/strict";
import * as test from "node:test";

import registerTreeTYExtension, { assertTreeTYEnvironment } from "./extension";

type PiExtensionAPI = Parameters<typeof registerTreeTYExtension>[0];
type PiCommand = Parameters<PiExtensionAPI["registerCommand"]>[1];
type PiTool = Parameters<PiExtensionAPI["registerTool"]>[0];
type PiToolResult = Awaited<ReturnType<PiTool["execute"]>>;
type PiEventName = Parameters<PiExtensionAPI["on"]>[0];
type PiEventHandler = Parameters<PiExtensionAPI["on"]>[1];
type PiCommandResult = Awaited<ReturnType<PiExtensionAPI["exec"]>>;

interface TreeTYNode {
  kind: string;
  id: string;
  name: string;
  command?: { executable: string; args: string[] };
  metadata?: unknown;
  [propertyName: string]: unknown;
}

interface ExtensionHarnessOptions {
  node?: TreeTYNode;
  executeCommand?: (
    commandArguments: string[],
  ) => Promise<PiCommandResult | undefined>;
}

const piSessionId = "pi-session-123";
const showCommand = ["treety", "show", "--revision"];
const metadataReadCommand = ["treety", "metadata", "get"];
const allFeatures = ["resume", "activity", "attention"];
const resumeCommand = { executable: "pi", args: ["--session", piSessionId] };

for (const commandName of ["treety-link", "treety-setup", "treety_link"]) {
  test.test(`${commandName} links session resume without PI_SESSION_ID and signals activity and attention`, async () => {
    await withTreeTYExtension({}, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start", "startup");
      if (commandName === "treety_link") {
        const toolResult = await extensionHarness.invokeTool(commandName);

        assert.equal(toolResult.content[0]?.type, "text");
        assert.ok(toolResult.content[0]?.text);
        assert.equal(toolResult.details, undefined);
      } else {
        await extensionHarness.invokeCommand(commandName);
      }
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("agent_settled");
      await extensionHarness.emitEvent("session_compact");

      assert.deepEqual(extensionHarness.node.command, resumeCommand);
      assert.equal(extensionHarness.node.cwd, "/workspace/packages/pi");
      assert.deepEqual(extensionHarness.node.metadata, {
        integrations: { pi: { sessionId: piSessionId, features: allFeatures } },
      });
      assert.deepEqual(extensionHarness.treeTYCommands.slice(0, 3).map((command) => command[1]), [
        "metadata", "show", "configure",
      ]);
      assert.deepEqual(extensionHarness.treeTYCommands.slice(3), [
        getReportCommand("register", "register"),
        getReportCommand("busy", "clear"),
        getReportCommand("idle", "set"),
        getReportCommand("idle", "set"),
      ]);
      assert.equal(extensionHarness.notifications.length, commandName === "treety_link" ? 0 : 1);
    });
  });
}

for (const features of [
  ["resume"],
  ["activity"],
  ["attention"],
  ["resume", "activity"],
  ["resume", "attention"],
  ["activity", "attention"],
  allFeatures,
]) {
  for (const commandName of ["treety-link", "treety_link"]) {
    test.test(`${commandName} applies only ${features.join(", ")} and restores the selection on reload`, async () => {
      const customCommand = { executable: "launch", args: ["--custom"] };
      const node: TreeTYNode = {
        kind: "terminal", id: "shell", name: "Shell",
        cwd: "/custom", command: structuredClone(customCommand), restartPolicy: "onOpen",
        metadata: { owner: "platform", integrations: { pi: { label: "keep" }, other: true } },
      };
      const hasResume = features.includes("resume");
      const hasActivity = features.includes("activity");
      const hasAttention = features.includes("attention");
      const expectedReports: string[][] = [];
      const expectedCleanup: string[][] = [];

      if (hasActivity || hasAttention) {
        const register = getReportCommand(hasActivity ? "register" : undefined, hasAttention ? "register" : undefined);
        const busy = getReportCommand(hasActivity ? "busy" : undefined, hasAttention ? "clear" : undefined);
        const idle = getReportCommand(hasActivity ? "idle" : undefined, hasAttention ? "set" : undefined);

        expectedReports.push(register, busy, idle, busy, idle);
        expectedCleanup.push(getReportCommand(hasActivity ? "unregister" : undefined, hasAttention ? "unregister" : undefined));
      }

      await withTreeTYExtension({ node }, async (extensionHarness) => {
        if (commandName === "treety_link") {
          await extensionHarness.invokeTool(commandName, { features });
        } else {
          await extensionHarness.invokeCommand(commandName, `--features ${features.join(",")}`);
        }

        assert.deepEqual(node.command, hasResume ? resumeCommand : customCommand);
        assert.equal(node.cwd, hasResume ? "/workspace/packages/pi" : "/custom");
        assert.equal(node.restartPolicy, "onOpen");
        assert.deepEqual(node.metadata, {
          owner: "platform",
          integrations: { pi: { label: "keep", sessionId: piSessionId, features }, other: true },
        });
        const configureCommands = extensionHarness.treeTYCommands.filter((command) => command[1] === "configure");

        assert.equal(configureCommands.length, 1);

        if (!hasResume) {
          assert.ok(!configureCommands[0]!.some((argument) =>
            ["--cwd", "--clear-cwd", "--", "--clear-command"].includes(argument),
          ));
        }

        for (const phase of ["link", "reload"]) {
          if (phase === "reload") {
            extensionHarness.treeTYCommands.length = 0;
            await extensionHarness.emitEvent("session_start", "reload");
          }

          await extensionHarness.emitEvent("agent_start");
          await extensionHarness.emitEvent("agent_settled");
          await extensionHarness.emitEvent("session_before_compact", "manual");
          await extensionHarness.emitEvent("session_compact", "manual");

          assert.deepEqual(extensionHarness.getReporterCommands(), expectedReports, phase);

          if (phase === "link") {
            await extensionHarness.emitEvent("session_shutdown", "reload");
          } else {
            await extensionHarness.invokeTool("treety_unlink");
          }

          assert.deepEqual(extensionHarness.getReporterCommands(), [...expectedReports, ...expectedCleanup], phase);
        }

        assert.deepEqual(node.command, hasResume ? undefined : customCommand);
        assert.deepEqual(node.metadata, { owner: "platform", integrations: { pi: { label: "keep" }, other: true } });
      });
    });
  }
}

test.test("relinking replaces the feature selection and retires an unused reporter", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.invokeCommand("treety-setup", "--features activity");

    assert.deepEqual(node.command, resumeCommand);
    assert.equal(node.cwd, "/workspace/main");
    assert.ok(!extensionHarness.treeTYCommands.some((command) => command.includes("--clear-command")));
    assert.deepEqual(extensionHarness.getReporterCommands().at(-1), getReportCommand("register", "unregister"));

    await extensionHarness.invokeTool("treety_link", { features: ["resume"] });
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(node.command, resumeCommand);
    assert.deepEqual(extensionHarness.getReporterCommands().at(-1), getReportCommand("unregister"));

    await extensionHarness.invokeCommand("treety-link");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands().slice(-2), [
      getReportCommand("register", "register"), getReportCommand("idle", "set"),
    ]);
  });
});

test.test("switching signals registers and retires them in one report", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features activity");
    await extensionHarness.invokeTool("treety_link", { features: ["attention"] });
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.invokeCommand("treety-link", "--features activity,attention");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"),
      getReportCommand("unregister", "register"),
      getReportCommand(undefined, "clear"),
      getReportCommand(undefined, "set"),
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("idle", "set"),
    ]);
  });
});

test.test("switching to attention during a blocking prompt marks the question until work resumes", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features activity");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.invokeCommand("treety-link", "--features attention");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("agent_settled", { aborted: true });
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"),
      getReportCommand("busy"),
      getReportCommand("idle"),
      getReportCommand("unregister", "register"),
      getReportCommand(undefined, "set"),
      getReportCommand(undefined, "clear"),
      getReportCommand(undefined, "unregister"),
    ]);
  });
});

test.test("activity-only reports preserve attention mid-run, after a prompt, and on retry", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    extensionHarness.setIsIdle(false);
    await extensionHarness.invokeTool("treety_link", { features: ["activity"] });
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("before_agent_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"),
      getReportCommand("busy"),
      getReportCommand("idle"),
      getReportCommand("busy"),
      getReportCommand("busy"),
      getReportCommand("busy"),
      getReportCommand("idle"),
    ]);
  });
});

test.test("failed same-session registration retires busy activity and keeps the new features for retry", async () => {
  const node: TreeTYNode = {
    kind: "terminal", id: "shell", name: "Shell",
    metadata: { integrations: { pi: { sessionId: piSessionId, features: ["activity", "attention"] } } },
  };
  let failRegistration = false;

  await withTreeTYExtension({
    node,
    executeCommand: async (commandArguments) => failRegistration && commandArguments[2] === "register"
      ? { code: 1, stderr: "registration failed", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");

    failRegistration = true;
    await assert.rejects(extensionHarness.invokeTool("treety_link", { features: ["activity"] }), /registration failed/);
    failRegistration = false;
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(node.metadata, { integrations: { pi: { sessionId: piSessionId, features: ["activity"] } } });
    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("register", "unregister"),
      getReportCommand("unregister", "unregister"),
    ]);

    await extensionHarness.invokeCommand("treety-link", "--features activity");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands().slice(4), [
      getReportCommand("register"),
      getReportCommand("busy"),
      getReportCommand("idle"),
    ]);
  });
});

test.test("a failed first registration does not attempt to remove an existing reporter", async () => {
  await withTreeTYExtension({
    executeCommand: async (commandArguments) => commandArguments[2] === "register"
      ? { code: 1, stderr: "registration failed", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await assert.rejects(extensionHarness.invokeCommand("treety-link", "--features activity"), /registration failed/);
    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(extensionHarness.getReporterCommands(), [getReportCommand("register")]);
  });
});

test.test("failed relink cleanup preserves the registration error and retries on shutdown", async () => {
  let failReports = false;

  await withTreeTYExtension({
    node: createLinkedNode(),
    executeCommand: async (commandArguments) => failReports && commandArguments[0] === "report"
      ? { code: 1, stderr: `${commandArguments[2]} failed`, stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    failReports = true;
    await assert.rejects(extensionHarness.invokeCommand("treety-link", "--features activity"), { message: "register failed" });

    failReports = false;
    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.emitEvent("session_shutdown");
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("register", "unregister"),
      getReportCommand("unregister", "unregister"),
      getReportCommand("unregister", "unregister"),
    ]);
  });
});

test.test("retrying a resume-only link retires the reporter after a failed unregister", async () => {
  let failUnregister = true;

  await withTreeTYExtension({
    node: createLinkedNode(),
    executeCommand: async (commandArguments) => failUnregister && commandArguments[2] === "unregister"
      ? { code: 1, stderr: "state locked", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    await assert.rejects(extensionHarness.invokeCommand("treety-link", "--features resume"), /state locked/);
    await extensionHarness.emitEvent("agent_settled");

    failUnregister = false;
    await extensionHarness.invokeCommand("treety-link", "--features resume");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("unregister", "unregister"),
      getReportCommand("unregister", "unregister"),
    ]);
  });
});

test.test("a failed switch retries the old registration cleanup and blocks stale callbacks", async () => {
  let failUnregister = true;

  await withTreeTYExtension({
    executeCommand: async (commandArguments) => failUnregister && commandArguments.includes("unregister")
      ? { code: 1, stderr: "state locked", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features attention");
    await assert.rejects(extensionHarness.invokeCommand("treety-link", "--features activity"), /state locked/);
    await extensionHarness.emitEvent("agent_settled");

    failUnregister = false;
    await extensionHarness.invokeCommand("treety-link", "--features activity");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand(undefined, "register"),
      getReportCommand("register", "unregister"),
      getReportCommand(undefined, "unregister"),
      getReportCommand("register", "unregister"),
    ]);
  });
});

test.test("dropping a reporter during a prompt does not suppress later work", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.invokeCommand("treety-link", "--features resume");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.invokeCommand("treety-link", "--features activity");
    await extensionHarness.emitEvent("agent_start");

    assert.deepEqual(extensionHarness.getReporterCommands().at(-1), getReportCommand("busy"));
  });
});

test.test("dropping resume leaves the startup command intact even after unlink", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features attention");
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node.command, resumeCommand);
    assert.equal(node.cwd, "/workspace/main");
    assert.ok(!extensionHarness.treeTYCommands.some((command) => command.includes("--clear-command")));
  });
});

test.test("linking a replacement session without resume preserves the previous managed command", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    extensionHarness.setSessionId("replacement");
    await extensionHarness.invokeCommand("treety-link", "--features activity");

    assert.deepEqual(node.command, resumeCommand);
    assert.equal(node.cwd, "/workspace/main");
    assert.deepEqual(node.metadata, {
      owner: "platform",
      integrations: {
        pi: { sessionId: "replacement", features: ["activity"], label: "keep this" },
        codex: { sessionId: "unrelated-session" },
      },
    });

    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node.command, resumeCommand);
    assert.ok(!extensionHarness.treeTYCommands.some((command) => command.includes("--clear-command")));
  });
});

test.test("attention-only links mark blocking prompts and clear them when work resumes", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features attention");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("agent_settled", { aborted: true });

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand(undefined, "register"),
      getReportCommand(undefined, "clear"),
      getReportCommand(undefined, "set"),
      getReportCommand(undefined, "clear"),
    ]);
  });
});

test.test("repeated unlink preserves a matching startup command owned by an external launcher", async () => {
  const node = createLinkedNode();
  node.metadata = { owner: "platform" };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeTool("treety_link", { features: ["activity"] });
    await extensionHarness.invokeTool("treety_unlink");
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node.command, resumeCommand);
    assert.equal(node.cwd, "/workspace/main");
    assert.deepEqual(node.metadata, { owner: "platform", integrations: { pi: {} } });
    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"), getReportCommand("unregister"),
    ]);
  });
});

test.test("invalid feature arguments fail before any TreeTY command", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    for (const commandArguments of [
      "activity",
      "--unknown activity",
      "--features",
      "--features missing",
      "--features activity,",
      "--features activity,,attention",
      "--features activity,activity",
      "--features activity --features attention",
      "--features activity extra",
    ]) {
      await assert.rejects(extensionHarness.invokeCommand("treety-link", commandArguments), commandArguments);
    }

    assert.deepEqual(extensionHarness.treeTYCommands, []);
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

test.test("linking refuses to overwrite incompatible metadata containers", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    for (const metadata of [null, "custom", { integrations: [] }, { integrations: { pi: false } }]) {
      node.metadata = metadata;
      const originalNode = structuredClone(node);

      await assert.rejects(extensionHarness.invokeCommand("treety-link"));
      assert.deepEqual(node, originalNode);
    }

    assert.ok(extensionHarness.treeTYCommands.every((command) => command[1] === "show"));
  });
});

test.test("malformed feature metadata never enables a reporter", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    for (const features of [null, "activity", [], ["unknown"], ["activity", 1], ["activity", "activity"]]) {
      node.metadata = { integrations: { pi: { sessionId: piSessionId, features } } };
      await extensionHarness.emitEvent("session_start", "reload");
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("agent_settled");
    }

    assert.deepEqual(extensionHarness.getReporterCommands(), []);
  });
});

test.test("malformed features cannot claim ownership of a matching startup command", async () => {
  const node = createLinkedNode();
  node.metadata = { integrations: { pi: { sessionId: piSessionId, features: ["resume", "unknown"] } } };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    assert.deepEqual(extensionHarness.getReporterCommands(), []);

    await extensionHarness.invokeTool("treety_unlink");
    assert.deepEqual(node.command, resumeCommand);
    assert.deepEqual(node.metadata, { integrations: { pi: {} } });
  });
});

test.test("a failed metadata read suspends reporting until this session reloads successfully", async () => {
  const node = createLinkedNode();
  let failRead = false;

  await withTreeTYExtension({
    node,
    executeCommand: async (commandArguments) => failRead && commandArguments[0] === "metadata"
      ? { code: 1, stderr: "metadata unavailable", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    assert.deepEqual(extensionHarness.getReporterCommands(), [getReportCommand("register", "register")]);

    failRead = true;
    await assert.rejects(extensionHarness.emitEvent("session_start", "reload"), /metadata unavailable/);

    extensionHarness.treeTYCommands.length = 0;
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");
    assert.deepEqual(extensionHarness.getReporterCommands(), []);

    failRead = false;
    node.metadata = { integrations: { pi: { sessionId: piSessionId, features: ["activity"] } } };
    await extensionHarness.emitEvent("session_start", "reload");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"),
      getReportCommand("busy"),
      getReportCommand("idle"),
    ]);
  });
});

test.test("reads current metadata for startup, reload, and resume", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    delete process.env.TREETY_NODE_METADATA;

    for (const reason of ["startup", "reload", "resume"]) {
      await extensionHarness.emitEvent("session_start", reason);
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("agent_settled");
    }

    assert.deepEqual(
      extensionHarness.treeTYCommands,
      Array.from({ length: 3 }, () => [
        metadataReadCommand,
        getReportCommand("register", "register"),
        getReportCommand("busy", "clear"),
        getReportCommand("idle", "set"),
      ]).flat(),
    );

    extensionHarness.treeTYCommands.length = 0;
    extensionHarness.setSessionId("pi-session-replacement");
    await extensionHarness.emitEvent("session_start", "resume");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands(), [getReportCommand("unregister", "unregister")]);
    assert.ok(extensionHarness.treeTYCommands.some((command) => command[1] === "metadata"));
  });
});

test.test("a rejected configuration leaves the existing link and reporter intact", async () => {
  const node = createLinkedNode();
  const originalNode = structuredClone(node);

  await withTreeTYExtension({
    node,
    executeCommand: async (commandArguments) => commandArguments[0] === "configure"
      ? { code: 1, stderr: "configuration changed", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await assert.rejects(
      extensionHarness.invokeCommand("treety-link", "--features resume"),
      /configuration changed/,
    );
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(node, originalNode);
    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"), getReportCommand("idle", "set"),
    ]);
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

test.test("link and unlink keep the environment and unrelated metadata out of command arguments", async () => {
  const node = createLinkedNode();

  node.env = { SECRET: "private-environment" };
  node.metadata = {
    owner: "private-owner",
    integrations: { other: { sessionId: "private-session" }, pi: { label: "keep" } },
  };

  const originalNode = structuredClone(node);

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link");
    await extensionHarness.invokeCommand("treety-unlink");

    assert.doesNotMatch(JSON.stringify(extensionHarness.treeTYCommands), /private-(environment|owner|session)/);
    assert.deepEqual(node.env, originalNode.env);
    assert.deepEqual(node.metadata, originalNode.metadata);
  });
});

test.test("unlink removes only the session link and exact resume command once", async () => {
  const node = createLinkedNode();
  const expectedNode = structuredClone(node);

  delete expectedNode.command;
  expectedNode.metadata = {
    owner: "platform",
    integrations: { pi: { label: "keep this" }, codex: { sessionId: "unrelated-session" } },
  };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node, expectedNode);
    assert.deepEqual(extensionHarness.treeTYCommands[0], showCommand);

    const configureCommand = extensionHarness.treeTYCommands[1]!;

    assert.deepEqual(configureCommand, [
      "treety", "configure", "--if-revision", "revision-1", "--session", "treety-session-123",
      "--metadata-path", "/integrations/pi", "--metadata", JSON.stringify({ label: "keep this" }),
      "--clear-command",
    ]);

    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node, expectedNode);
    assert.deepEqual(extensionHarness.getReporterCommands(), []);
    assert.equal(
      extensionHarness.treeTYCommands.filter((command) => command[1] === "configure").length,
      1,
    );
    assert.equal(extensionHarness.notifications.length, 2);
  });
});

for (const command of [
  { executable: "custom-pi", args: ["--session", piSessionId] },
  { executable: "pi", args: ["--session", piSessionId, "--model", "custom"] },
  { executable: "pi", args: ["--session", "another-session"] },
]) {
  test.test(`unlink preserves a replacement command: ${JSON.stringify(command)}`, async () => {
    const node = createLinkedNode();
    node.command = command;

    await withTreeTYExtension({ node }, async (extensionHarness) => {
      await extensionHarness.invokeCommand("treety-unlink");

      assert.deepEqual(node.command, command);
      assert.ok(!extensionHarness.treeTYCommands[1]!.includes("--clear-command"));
      assert.deepEqual(node.metadata, {
        owner: "platform",
        integrations: { pi: { label: "keep this" }, codex: { sessionId: "unrelated-session" } },
      });
    });
  });
}

test.test("unlink leaves a matching resume command alone without link metadata", async () => {
  const node = createLinkedNode();
  node.metadata = { owner: "platform" };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node.command, resumeCommand);
    assert.deepEqual(node.metadata, { owner: "platform" });
    assert.ok(!extensionHarness.treeTYCommands.some((command) => command[1] === "configure"));
  });
});

test.test("unlink clears metadata without removing empty parent containers", async () => {
  const node = createLinkedNode();
  delete node.command;
  node.metadata = { integrations: { pi: { sessionId: piSessionId } } };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node.metadata, { integrations: { pi: {} } });
    assert.ok(!extensionHarness.treeTYCommands[1]!.includes("--clear-command"));
  });
});

test.test("unlink is harmless when neither session field belongs to this session", async () => {
  const node: TreeTYNode = {
    kind: "terminal", id: "shell", name: "Shell", metadata: ["unrelated"],
  };
  const originalNode = structuredClone(node);

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-unlink");

    assert.deepEqual(node, originalNode);
    assert.deepEqual(extensionHarness.getReporterCommands(), []);
    assert.ok(!extensionHarness.treeTYCommands.some((command) => command[1] === "configure"));
    assert.equal(extensionHarness.notifications.length, 1);
  });
});

test.test("unlink refuses another session's metadata even when the command matches", async () => {
  const node = createLinkedNode();
  node.metadata = { integrations: { pi: { sessionId: "another-session" } } };
  const originalNode = structuredClone(node);

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await assert.rejects(extensionHarness.invokeCommand("treety-unlink"));

    assert.deepEqual(node, originalNode);
    assert.deepEqual(extensionHarness.treeTYCommands, [showCommand]);
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

for (const failedCommand of ["show", "configure"]) {
  test.test(`unlink reports a ${failedCommand} failure without disabling the existing link`, async () => {
    const node = createLinkedNode();
    const originalNode = structuredClone(node);

    await withTreeTYExtension({
      node,
      executeCommand: async (commandArguments) => commandArguments[0] === failedCommand
        ? { code: 1, stderr: "configuration changed", stdout: "" }
        : undefined,
    }, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start", "startup");
      await assert.rejects(extensionHarness.invokeCommand("treety-unlink"), /configuration changed/);
      await extensionHarness.emitEvent("agent_settled");

      assert.deepEqual(node, originalNode);
      assert.deepEqual(extensionHarness.notifications, []);
      assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
    });
  });
}

for (const nodeContent of [
  "not json",
  "null",
  "[]",
  '{"node":{"kind":"group","id":"shell","children":[]},"revision":"revision-1"}',
  '{"node":{"kind":"terminal"}}',
  '{"node":{"kind":"terminal"},"revision":""}',
  '{"node":{"kind":"terminal"},"revision":123}',
]) {
  test.test(`unlink refuses an invalid terminal snapshot: ${nodeContent}`, async () => {
    await withTreeTYExtension({
      executeCommand: async () => ({ code: 0, stderr: "", stdout: nodeContent }),
    }, async (extensionHarness) => {
      await assert.rejects(extensionHarness.invokeCommand("treety-unlink"));

      assert.deepEqual(extensionHarness.treeTYCommands, [showCommand]);
      assert.deepEqual(extensionHarness.notifications, []);
    });
  });
}

test.test("lifecycle events cannot relink an unlinked session through stale launch metadata", async () => {
  const node = createLinkedNode();

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    process.env.TREETY_NODE_METADATA = JSON.stringify(node.metadata);
    await extensionHarness.emitEvent("session_start", "startup");
    await extensionHarness.invokeCommand("treety-unlink");

    const unlinkCommandCount = extensionHarness.treeTYCommands.length;

    for (const reason of ["startup", "reload", "resume", "fork", "new"]) {
      await extensionHarness.emitEvent("session_start", reason);
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("agent_settled");
      await extensionHarness.emitEvent("session_compact");
    }

    assert.deepEqual(
      extensionHarness.treeTYCommands.slice(unlinkCommandCount),
      Array.from({ length: 5 }, () => metadataReadCommand),
    );

    await extensionHarness.invokeCommand("treety-link");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
  });
});

test.test("unlink waits for a pending lifecycle read and prevents later attention writes", async () => {
  const node = createLinkedNode();
  const metadataReadStarted = createDeferred();
  const metadataReadReleased = createDeferred();
  let metadataReadCount = 0;

  await withTreeTYExtension({
    node,
    executeCommand: async (commandArguments) => {
      if (commandArguments[0] !== "metadata") return undefined;
      metadataReadCount += 1;
      if (metadataReadCount !== 1) return undefined;

      const metadataContent = JSON.stringify(node.metadata);
      metadataReadStarted.resolve();
      await metadataReadReleased.promise;

      return { code: 0, stderr: "", stdout: metadataContent };
    },
  }, async (extensionHarness) => {
    const sessionStart = extensionHarness.emitEvent("session_start", "reload");
    await metadataReadStarted.promise;

    const unlink = extensionHarness.invokeCommand("treety-unlink");
    const laterSessionStart = extensionHarness.emitEvent("session_start", "reload");
    await Promise.resolve();

    assert.deepEqual(extensionHarness.treeTYCommands, [metadataReadCommand]);
    metadataReadReleased.resolve();
    await Promise.all([sessionStart, unlink, laterSessionStart]);
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(
      extensionHarness.treeTYCommands.map((command) => command[1]),
      ["metadata", "report", "show", "configure", "report", "metadata"],
    );
  });
});

test.test("commands reject outside TreeTY and lifecycle events leave it alone", async () => {
  assert.throws(() => assertTreeTYEnvironment({}), /inside a TreeTY terminal/);

  await withTreeTYExtension({}, async (extensionHarness) => {
    delete process.env.TREETY_CONFIG_FILE;
    delete process.env.TREETY_NODE_ID;

    await assert.rejects(extensionHarness.invokeCommand("treety-link"), /\/treety-link must run inside a TreeTY terminal/);
    await assert.rejects(extensionHarness.invokeCommand("treety-setup"), /inside a TreeTY terminal/);
    await assert.rejects(extensionHarness.invokeCommand("treety-unlink"), /inside a TreeTY terminal/);
    await extensionHarness.emitEvent("session_start", "startup");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.treeTYCommands, []);
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

test.test("keeps retries, tools, and automatic compaction busy until the full run settles", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("before_agent_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_end");
    await extensionHarness.emitEvent("session_before_compact", "overflow");
    await extensionHarness.emitEvent("session_compact", "overflow");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_end");

    assert.deepEqual(extensionHarness.treeTYCommands.slice(1), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("busy", "clear"),
      getReportCommand("busy", "clear"),
      getReportCommand("busy", "clear"),
    ]);

    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
  });
});

for (const eventName of ["session_compact", "session_compact_failed"] as const) {
  test.test(`manual ${eventName} returns idle at its documented lifecycle boundary`, async () => {
    await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start");
      await extensionHarness.emitEvent("session_before_compact", "manual");
      await extensionHarness.emitEvent(eventName, {
        reason: "manual", aborted: true, isIdle: eventName === "session_compact_failed",
      });

      assert.deepEqual(extensionHarness.treeTYCommands.slice(1), [
        getReportCommand("register", "register"),
        getReportCommand("busy", "clear"),
        getReportCommand("idle", eventName === "session_compact" ? "set" : undefined),
      ]);
    });
  });
}

test.test("manual compaction failure cannot idle a new run started by an earlier handler", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("session_before_compact", "manual");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("session_compact_failed", { reason: "manual", isIdle: false });

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("busy", "clear"));
  });
});

test.test("an interrupted run returns to idle without marking completion or idling a continuation", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled", { aborted: true, isIdle: false });

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("busy", "clear"));

    await extensionHarness.emitEvent("agent_settled", { aborted: true });

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle"));

    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled", { aborted: false });

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
  });
});

test.test("only a blocking prompt during work requests attention and resumes busy on close", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("idle", "set"),
      getReportCommand("busy", "clear"),
      getReportCommand("idle", "set"),
    ]);
  });
});

for (const aborted of [true, false]) {
  test.test(`a late prompt close preserves the ${aborted ? "interruption" : "completion"} state`, async () => {
    await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start");
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("ui_prompt_start");
      await extensionHarness.emitEvent("agent_settled", { aborted });
      await extensionHarness.emitEvent("ui_prompt_end");

      assert.deepEqual(extensionHarness.getReporterCommands(), [
        getReportCommand("register", "register"),
        getReportCommand("busy", "clear"),
        getReportCommand("idle", "set"),
        getReportCommand("idle", aborted ? "clear" : "set"),
      ]);
    });
  });
}

test.test("an activity-only interruption during a prompt preserves manual attention", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    await extensionHarness.invokeCommand("treety-link", "--features activity");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("agent_settled", { aborted: true });
    await extensionHarness.emitEvent("ui_prompt_end");

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register"),
      getReportCommand("busy"),
      getReportCommand("idle"),
      getReportCommand("idle"),
    ]);
  });
});

test.test("a local dialog queued before work starts cannot mark or suppress the new run", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");

    await Promise.all([
      extensionHarness.emitEvent("ui_prompt_start"),
      extensionHarness.emitEvent("ui_prompt_end"),
      extensionHarness.emitEvent("agent_start"),
    ]);

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
    ]);
  });
});

test.test("a prompt that closes after work stops clears its mark without restarting activity", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end", { isIdle: true });
    await extensionHarness.emitEvent("agent_settled", { aborted: true });

    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
      getReportCommand("idle", "set"),
      getReportCommand("idle", "clear"),
      getReportCommand("idle"),
    ]);
  });
});

for (const reason of ["quit", "reload", "new", "resume", "fork"]) {
  test.test(`shutdown for ${reason} releases its registered signals and disables later callbacks`, async () => {
    await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start");
      await extensionHarness.emitEvent("agent_start");
      await extensionHarness.emitEvent("session_shutdown", reason);
      await extensionHarness.emitEvent("agent_settled");
      await extensionHarness.emitEvent("session_compact");
      await extensionHarness.emitEvent("session_shutdown", reason);

      assert.deepEqual(extensionHarness.treeTYCommands.slice(1), [
        getReportCommand("register", "register"),
        getReportCommand("busy", "clear"),
        getReportCommand("unregister", "unregister"),
      ]);
    });
  });
}

test.test("relinking during an active turn immediately publishes busy", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    extensionHarness.setIsIdle(false);
    await extensionHarness.invokeCommand("treety-link");

    assert.deepEqual(extensionHarness.treeTYCommands.slice(-2), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
    ]);
  });
});

test.test("events from a different Pi session cannot signal the linked session's activity", async () => {
  await withTreeTYExtension({ node: createLinkedNode() }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    extensionHarness.setSessionId("pi-session-replacement");
    await extensionHarness.emitEvent("agent_start");
    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(extensionHarness.treeTYCommands, [metadataReadCommand, getReportCommand("register", "register")]);
  });
});

test.test("a missing TreeTY terminal session cannot configure or register activity", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    delete process.env.TREETY_SESSION_ID;

    await assert.rejects(extensionHarness.invokeCommand("treety-link"), /inside a TreeTY terminal/);
    await extensionHarness.emitEvent("session_start");

    assert.deepEqual(extensionHarness.treeTYCommands, []);
  });
});

test.test("registers only the two requested tools with no session arguments", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    assert.deepEqual([...extensionHarness.registeredTools.keys()], ["treety_link", "treety_unlink"]);

    for (const tool of extensionHarness.registeredTools.values()) {
      assert.equal(tool.parameters.type, "object");
      assert.equal(tool.parameters.additionalProperties, false);

      if (tool.name === "treety_link") {
        assert.deepEqual(Object.keys(tool.parameters.properties), ["features"]);
        assert.partialDeepStrictEqual(tool.parameters.properties.features, {
          type: "array",
          items: { type: "string", enum: allFeatures },
          uniqueItems: true,
          minItems: 1,
        });
      } else {
        assert.deepEqual(tool.parameters.properties, {});
      }

      assert.equal(tool.executionMode, "sequential");
      assert.ok(tool.label);
      assert.ok(tool.description);
    }
  });
});

test.test("link tool rejects null features before schema coercion can enable resume", async () => {
  await withTreeTYExtension({}, async (extensionHarness) => {
    const linkTool = extensionHarness.registeredTools.get("treety_link");

    assert.ok(linkTool?.prepareArguments);
    assert.throws(() => linkTool.prepareArguments!({ features: null }));
    assert.throws(() => linkTool.prepareArguments!({ features: "activity" }));
    assert.deepEqual(linkTool.prepareArguments({}), {});
    assert.deepEqual(linkTool.prepareArguments({ features: ["activity"] }), { features: ["activity"] });
    assert.deepEqual(extensionHarness.treeTYCommands, []);
  });
});

test.test("link tool captures the invoking session before waiting for lifecycle work", async () => {
  const metadataReadStarted = createDeferred();
  const metadataReadReleased = createDeferred();

  await withTreeTYExtension({
    executeCommand: async (commandArguments) => {
      if (commandArguments[0] !== "metadata" || commandArguments[1] !== "get") return undefined;

      metadataReadStarted.resolve();
      await metadataReadReleased.promise;

      return { code: 0, stderr: "", stdout: "null" };
    },
  }, async (extensionHarness) => {
    const sessionStart = extensionHarness.emitEvent("session_start");
    await metadataReadStarted.promise;

    extensionHarness.setIsIdle(false);
    const link = extensionHarness.invokeTool("treety_link");
    extensionHarness.setSessionId("pi-session-replacement");
    metadataReadReleased.resolve();

    await Promise.all([sessionStart, link]);
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.node.command, resumeCommand);
    assert.deepEqual(extensionHarness.node.metadata, {
      integrations: { pi: { sessionId: piSessionId, features: allFeatures } },
    });
    assert.deepEqual(extensionHarness.getReporterCommands(), [
      getReportCommand("register", "register"),
      getReportCommand("busy", "clear"),
    ]);
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

test.test("unlink tool removes resume and stops later signals while preserving terminal settings", async () => {
  const node = createLinkedNode();
  const expectedNode = structuredClone(node);
  delete expectedNode.command;
  expectedNode.metadata = {
    owner: "platform",
    integrations: { pi: { label: "keep this" }, codex: { sessionId: "unrelated-session" } },
  };

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await extensionHarness.emitEvent("session_start");
    await extensionHarness.emitEvent("agent_start");

    const toolResult = await extensionHarness.invokeTool("treety_unlink");
    const unlinkCommandCount = extensionHarness.treeTYCommands.length;

    await extensionHarness.emitEvent("agent_settled");
    await extensionHarness.emitEvent("session_compact");
    await extensionHarness.emitEvent("ui_prompt_start");
    await extensionHarness.emitEvent("ui_prompt_end");
    await extensionHarness.emitEvent("session_shutdown");

    assert.deepEqual(node, expectedNode);
    assert.equal(extensionHarness.treeTYCommands.length, unlinkCommandCount);
    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("unregister", "unregister"));
    assert.deepEqual(toolResult, {
      content: [{ type: "text", text: "Unlinked this Pi session. The terminal and saved conversation are preserved." }],
      details: undefined,
    });
    assert.deepEqual(extensionHarness.notifications, []);

    const repeatResult = await extensionHarness.invokeTool("treety_unlink");

    assert.deepEqual(repeatResult.content, [{ type: "text", text: "This Pi session is already unlinked from this TreeTY terminal." }]);
    assert.deepEqual(node, expectedNode);
    assert.equal(extensionHarness.treeTYCommands.filter((command) => command[1] === "configure").length, 1);

    await extensionHarness.invokeTool("treety_link");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
  });
});

test.test("unlink tool preserves a custom command and reports it", async () => {
  const node = createLinkedNode();
  node.command = { executable: "pi", args: ["--session", piSessionId, "--model", "custom"] };
  const command = structuredClone(node.command);

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    const toolResult = await extensionHarness.invokeTool("treety_unlink");

    assert.deepEqual(node.command, command);
    assert.deepEqual(toolResult.content, [{
      type: "text",
      text: "Unlinked this Pi session. The terminal and saved conversation are preserved. The custom startup command was left unchanged.",
    }]);
  });
});

test.test("unlink tool refuses a foreign session and leaves the queue usable", async () => {
  const node = createLinkedNode();
  node.metadata = { integrations: { pi: { sessionId: "another-session" } } };
  const originalNode = structuredClone(node);

  await withTreeTYExtension({ node }, async (extensionHarness) => {
    await assert.rejects(extensionHarness.invokeTool("treety_unlink"), /different Pi session/);

    assert.deepEqual(node, originalNode);
    assert.deepEqual(extensionHarness.treeTYCommands, [showCommand]);
    assert.deepEqual(extensionHarness.notifications, []);

    extensionHarness.setSessionId("another-session");
    const toolResult = await extensionHarness.invokeTool("treety_unlink");

    assert.match(toolResult.content[0]!.text, /Unlinked this Pi session/);
    assert.deepEqual(node.command, originalNode.command);
  });
});

for (const failedCommand of ["show", "configure"]) {
  test.test(`unlink tool reports ${failedCommand} errors and preserves signaling until a successful retry`, async () => {
    const node = createLinkedNode();
    const originalNode = structuredClone(node);
    let commandShouldFail = true;

    await withTreeTYExtension({
      node,
      executeCommand: async (commandArguments) => commandShouldFail && commandArguments[0] === failedCommand
        ? { code: 1, stderr: "configuration changed", stdout: "" }
        : undefined,
    }, async (extensionHarness) => {
      await extensionHarness.emitEvent("session_start");
      await assert.rejects(extensionHarness.invokeTool("treety_unlink"), /configuration changed/);
      await extensionHarness.emitEvent("agent_settled");

      assert.deepEqual(node, originalNode);
      assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
      assert.deepEqual(extensionHarness.notifications, []);

      commandShouldFail = false;
      await extensionHarness.invokeTool("treety_unlink");
      await extensionHarness.emitEvent("agent_settled");

      assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("unregister", "unregister"));
    });
  });
}

test.test("link tool reports command failure without enabling signals and can retry", async () => {
  let commandShouldFail = true;

  await withTreeTYExtension({
    executeCommand: async (commandArguments) => commandShouldFail && commandArguments[0] === "configure"
      ? { code: 1, stderr: "configuration failed", stdout: "" }
      : undefined,
  }, async (extensionHarness) => {
    await assert.rejects(extensionHarness.invokeTool("treety_link"), /configuration failed/);
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.getReporterCommands(), []);
    assert.equal(extensionHarness.node.command, undefined);
    assert.equal(extensionHarness.node.metadata, undefined);

    commandShouldFail = false;
    await extensionHarness.invokeTool("treety_link");
    await extensionHarness.emitEvent("agent_settled");

    assert.deepEqual(extensionHarness.treeTYCommands.at(-1), getReportCommand("idle", "set"));
    assert.deepEqual(extensionHarness.notifications, []);
  });
});

for (const toolName of ["treety_link", "treety_unlink"]) {
  test.test(`${toolName} rejects outside a managed TreeTY terminal`, async () => {
    await withTreeTYExtension({}, async (extensionHarness) => {
      delete process.env.TREETY_SESSION_ID;

      await assert.rejects(extensionHarness.invokeTool(toolName), new RegExp(`${toolName} must run inside a TreeTY terminal`));

      assert.deepEqual(extensionHarness.treeTYCommands, []);
      assert.deepEqual(extensionHarness.notifications, []);
    });
  });
}

function getReportCommand(
  activity: "register" | "busy" | "idle" | "unregister" | undefined,
  attention?: "register" | "clear" | "set" | "unregister",
): string[] {
  const reportCommand = ["treety", "report"];

  if (activity) reportCommand.push("--activity", activity);
  if (attention) reportCommand.push("--attention", attention);

  return [
    ...reportCommand, "--reporter", piSessionId, "--pid", String(process.pid),
    "--metadata-path", "/integrations/pi/sessionId",
  ];
}

async function withTreeTYExtension(
  options: ExtensionHarnessOptions,
  runTest: (extensionHarness: ReturnType<typeof createExtensionHarness>) => Promise<void>,
): Promise<void> {
  const previousEnvironment = { ...process.env };

  delete process.env.PI_SESSION_ID;
  process.env.TREETY_CONFIG_FILE = "/workspace/.treety/tree.json";
  process.env.TREETY_NODE_ID = "shell";
  process.env.TREETY_SESSION_ID = "treety-session-123";
  delete process.env.TREETY_NODE_METADATA;

  try {
    await runTest(createExtensionHarness(options));
  } finally {
    process.env = previousEnvironment;
  }
}

function createExtensionHarness(options: ExtensionHarnessOptions) {
  const registeredCommands = new Map<string, PiCommand>();
  const registeredTools = new Map<string, PiTool>();
  const registeredEventHandlers = new Map<PiEventName, PiEventHandler>();
  const treeTYCommands: string[][] = [];
  const notifications: string[] = [];
  const node: TreeTYNode = options.node ?? { kind: "terminal", id: "shell", name: "Shell" };
  let revision = 0;
  let currentSessionId = piSessionId;
  let isIdle = true;

  const extensionContext = {
    cwd: "/workspace/packages/pi",
    isIdle: () => isIdle,
    sessionManager: { getSessionId: () => currentSessionId },
    ui: { notify: (message: string) => notifications.push(message) },
  };

  registerTreeTYExtension({
    exec: async (command, commandArguments) => {
      treeTYCommands.push([command, ...commandArguments]);

      const commandResult = await options.executeCommand?.(commandArguments);
      if (commandResult) return commandResult;

      if (commandArguments[0] === "show") {
        assert.deepEqual([command, ...commandArguments], showCommand);
        revision += 1;

        return { code: 0, stderr: "", stdout: JSON.stringify({ node, revision: `revision-${revision}` }) };
      }

      if (commandArguments[0] === "metadata" && commandArguments[1] === "get") {
        return { code: 0, stderr: "", stdout: JSON.stringify(node.metadata ?? null) };
      }

      if (commandArguments[0] === "configure") {
        assert.deepEqual(commandArguments.slice(1, 8), [
          "--if-revision", `revision-${revision}`, "--session", "treety-session-123",
          "--metadata-path", "/integrations/pi", "--metadata",
        ]);

        const metadata = (node.metadata ?? {}) as { integrations?: Record<string, unknown> };

        metadata.integrations ??= {};
        metadata.integrations.pi = JSON.parse(commandArguments[8]!);
        node.metadata = metadata;

        if (commandArguments.includes("--cwd")) {
          node.cwd = commandArguments[commandArguments.indexOf("--cwd") + 1];
        }

        if (commandArguments.includes("--clear-command")) delete node.command;

        const commandSeparatorIndex = commandArguments.indexOf("--");

        if (commandSeparatorIndex !== -1) {
          assert.ok(!commandArguments.includes("--clear-command"));
          node.command = {
            executable: commandArguments[commandSeparatorIndex + 1]!,
            args: commandArguments.slice(commandSeparatorIndex + 2),
          };
        }
      }

      return { code: 0, stderr: "", stdout: "" };
    },
    on: (eventName, eventHandler) => registeredEventHandlers.set(eventName, eventHandler),
    registerCommand: (commandName, command) => registeredCommands.set(commandName, command),
    registerTool: (tool) => registeredTools.set(tool.name, tool),
  });

  return {
    node,
    treeTYCommands,
    getReporterCommands: () => treeTYCommands.filter((command) => command[1] === "report"),
    notifications,
    registeredTools,
    setSessionId: (sessionId: string) => {
      currentSessionId = sessionId;
    },
    setIsIdle: (nextIsIdle: boolean) => {
      isIdle = nextIsIdle;
    },
    invokeTool: async (
      toolName: string,
      parameters: Parameters<PiTool["execute"]>[1] = {},
    ): Promise<PiToolResult> => {
      const tool = registeredTools.get(toolName);

      assert.ok(tool, `${toolName} must be registered`);

      return tool.execute("tool-call-123", parameters, undefined, undefined, {
        cwd: extensionContext.cwd,
        isIdle: extensionContext.isIdle,
        sessionManager: extensionContext.sessionManager,
      });
    },
    invokeCommand: async (commandName: string, commandArguments = "") => {
      const command = registeredCommands.get(commandName);
      assert.ok(command, `${commandName} must be registered`);
      await command.handler(commandArguments, extensionContext);
    },
    emitEvent: async (
      eventName: PiEventName | "agent_end",
      eventDetails: string | { reason?: string; aborted?: boolean; isIdle?: boolean } = {},
    ) => {
      if (eventName === "agent_end") {
        assert.ok(!registeredEventHandlers.has(eventName as PiEventName));
        return;
      }

      const eventHandler = registeredEventHandlers.get(eventName);

      assert.ok(eventHandler, `${eventName} must be registered`);

      const event = typeof eventDetails === "string"
        ? { type: eventName, reason: eventDetails }
        : { type: eventName, reason: "manual", ...eventDetails };

      if (["before_agent_start", "agent_start", "session_before_compact"].includes(eventName)) {
        isIdle = false;
      }

      if (eventName === "agent_settled") isIdle = true;
      if ("isIdle" in event && typeof event.isIdle === "boolean") isIdle = event.isIdle;

      await eventHandler(event, extensionContext);

      if (eventName.startsWith("session_compact") && event.reason === "manual") isIdle = true;
    },
  };
}

function createLinkedNode(): TreeTYNode {
  return {
    kind: "terminal",
    id: "shell",
    name: "Persistent shell",
    cwd: "/workspace/main",
    projectDir: "/workspace",
    env: { KEEP: "yes" },
    shell: { path: "/bin/zsh", args: ["-l"] },
    restartPolicy: "onOpen",
    command: { executable: "pi", args: ["--session", piSessionId] },
    metadata: {
      owner: "platform",
      integrations: {
        pi: { sessionId: piSessionId, label: "keep this" },
        codex: { sessionId: "unrelated-session" },
      },
    },
  };
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}
