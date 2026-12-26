import * as assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as test from "node:test";

import {
  getTreeNode,
  getTreeStateFilePath,
  loadTreeConfigFile,
  loadTreeStateFile,
  registerTreeNodeSession,
  treeTYNodeIdEnvironmentName,
  treeTYSessionIdEnvironmentName,
} from "@treety/core";

import { runCli } from "./cli";
import { parseCommandArguments } from "./command-options";

test.test("command help is scoped, supports aliases, and needs no configuration", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  for (const commandName of [
    "init", "list", "add", "rename", "show", "configure", "metadata", "integration", "activity",
    "attention", "uri", "current", "move", "remove", "config", "version", "ls", "rm",
  ]) {
    assert.equal(await runCli([commandName, "--help"], cliFixture.runCliOptions), 0);

    const commandHelp = cliFixture.messages.at(-1) ?? "";

    assert.match(commandHelp, /^Usage:/);
    assert.equal(await runCli(["help", commandName], cliFixture.runCliOptions), 0);
    assert.equal(cliFixture.messages.at(-1), commandHelp);
  }

  assert.equal(await runCli(["move", "-h"], cliFixture.runCliOptions), 0);
  assert.match(cliFixture.messages.at(-1) ?? "", /--node <node-id>/);
  assert.match(cliFixture.messages.at(-1) ?? "", /--before <sibling-id>/);
  assert.doesNotMatch(cliFixture.messages.at(-1) ?? "", /--shell|--env|treety add/);
  assert.equal(await runCli(["uri", "--help"], cliFixture.runCliOptions), 0);
  assert.doesNotMatch(cliFixture.messages.at(-1) ?? "", /--config|--global|--node/);
  assert.equal(await runCli(["help", "missing"], cliFixture.runCliOptions), 1);
  assert.match(cliFixture.errors.at(-1) ?? "", /Unknown command/);
  assert.equal(await runCli(["--help"], cliFixture.runCliOptions), 0);
  assert.match(cliFixture.messages.at(-1) ?? "", /treety add/);
  assert.match(cliFixture.messages.at(-1) ?? "", /treety remove/);
  await assert.rejects(fs.access(cliFixture.treeConfigFilePath), { code: "ENOENT" });
});

test.test("explicit empty IDs never fall back to terminal context", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Shell", "--id", "shell"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["attention", "set"], cliFixture.runCliOptions), 0);

  const treeConfigFileContent = await fs.readFile(cliFixture.treeConfigFilePath, "utf8");
  const treeStateFilePath = getTreeStateFilePath(cliFixture.treeConfigFilePath);
  const treeStateFileContent = await fs.readFile(treeStateFilePath, "utf8");

  for (const commandArguments of [
    ["show", ""],
    ["remove", "", "--yes"],
    ["rm", "", "-y"],
    ["rename", "", "Changed"],
    ["move", "", "--root"],
    ["configure", "", "--cwd", "/other"],
    ["metadata", "get", ""],
    ["metadata", "set", "", "{}"],
    ["metadata", "clear", ""],
    ["metadata", "set-path", "", "/owner", '"other"'],
    ["metadata", "clear-path", "", "/owner"],
    ["attention", "clear", ""],
    ["show", "--node", ""],
    ["remove", "--node=", "--yes"],
    ["remove", "shell", "--node=", "--yes"],
    ["show", "shell", "--config="],
    ["add", "terminal", "Empty ID", "--id="],
  ]) {
    const previousMessageCount = cliFixture.messages.length;

    assert.equal(await runCli(commandArguments, cliFixture.runCliOptions), 1, commandArguments.join(" "));
    assert.match(cliFixture.errors.at(-1) ?? "", /empty/);
    assert.equal(cliFixture.messages.length, previousMessageCount);
    assert.equal(await fs.readFile(cliFixture.treeConfigFilePath, "utf8"), treeConfigFileContent);
    assert.equal(await fs.readFile(treeStateFilePath, "utf8"), treeStateFileContent);
  }

  assert.equal(await runCli(["show"], cliFixture.runCliOptions), 0);
  assert.equal(JSON.parse(cliFixture.messages.at(-1) ?? "").id, "shell");
  assert.equal(await runCli(["rename", "Current shell"], cliFixture.runCliOptions), 0);
});

test.test("missing option values fail without consuming flags or changing either config", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const globalConfigFilePath = path.join(cliFixture.temporaryDirPath, ".config", "treety", "tree.json");

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["init", "-g"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Shell", "--id", "shell"], cliFixture.runCliOptions), 0);

  const treeConfigFileContent = await fs.readFile(cliFixture.treeConfigFilePath, "utf8");
  const globalConfigFileContent = await fs.readFile(globalConfigFilePath, "utf8");

  for (const commandArguments of [
    ["show", "shell", "--config", "--global"],
    ["add", "terminal", "Other", "--id", "--global"],
    ["move", "shell", "--parent", "-g"],
    ["configure", "shell", "--cwd", "-g"],
    ["configure", "shell", "--env", "--json"],
    ["remove", "--node", "--global", "--yes"],
    ["configure", "shell", "--cwd"],
    ["remove", "shell", "--yes=false"],
    ["remove", "shell", "--json"],
  ]) {
    const previousMessageCount = cliFixture.messages.length;

    assert.equal(await runCli(commandArguments, cliFixture.runCliOptions), 1, commandArguments.join(" "));
    assert.equal(cliFixture.messages.length, previousMessageCount);
    assert.equal(await fs.readFile(cliFixture.treeConfigFilePath, "utf8"), treeConfigFileContent);
    assert.equal(await fs.readFile(globalConfigFilePath, "utf8"), globalConfigFileContent);
  }
});

test.test("explicit dash values, repeated options, and startup arguments retain their identity", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const startupArguments = ["--help", "--global", "--", "$literal"];
  const parsedCommandArguments = parseCommandArguments([
    "add", "terminal", "Shell", "--", "example-tool", "", ...startupArguments,
  ]);

  assert.deepEqual(parsedCommandArguments.terminalCommandArguments, ["example-tool", "", ...startupArguments]);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    "add", "terminal", "Shell", "--id=-shell", "--shell", "/bin/sh",
    "--shell-arg=-l", "--shell-arg=--login", "--env", "FIRST=one", "--env=SECOND=-g",
    "--unset-env", "THIRD", "--unset-env", "FOURTH", "--", "example-tool", ...startupArguments,
  ], cliFixture.runCliOptions), 0);

  const treeConfig = await loadTreeConfigFile(cliFixture.treeConfigFilePath);

  assert.deepEqual(treeConfig.tree[0], {
    kind: "terminal",
    id: "-shell",
    name: "Shell",
    metadata: undefined,
    env: { FIRST: "one", SECOND: "-g", THIRD: null, FOURTH: null },
    shell: { path: "/bin/sh", args: ["-l", "--login"] },
    command: { executable: "example-tool", args: startupArguments },
  });
  assert.equal(await runCli([
    "configure", "--node=-shell", "--shell", "/bin/sh", "--shell-arg=-i",
    "--", "example-tool", "--version", "--unknown=value",
  ], cliFixture.runCliOptions), 0);

  const updatedTreeConfig = await loadTreeConfigFile(cliFixture.treeConfigFilePath);
  const treeNode = updatedTreeConfig.tree[0];

  assert.equal(treeNode?.kind, "terminal");
  assert.deepEqual(treeNode?.shell, { path: "/bin/sh", args: ["-i"] });
  assert.deepEqual(treeNode?.kind === "terminal" && treeNode.command, {
    executable: "example-tool", args: ["--version", "--unknown=value"],
  });
});

test.test("JSON receipts return generated IDs and each committed config mutation", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init", "--json"], cliFixture.runCliOptions), 0);
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
    configFilePath: cliFixture.treeConfigFilePath,
    config: { version: 1, defaults: { restartPolicy: "manual" }, tree: [] },
  });
  assert.equal(await runCli(["add", "group", "Group", "--id", "group", "--json"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Generated", "--parent", "group", "--json"], cliFixture.runCliOptions), 0);

  const addReceipt = JSON.parse(cliFixture.messages.at(-1) ?? "");

  assert.match(addReceipt.node.id, /^[0-9a-f-]{36}$/);
  assert.equal(addReceipt.configFilePath, cliFixture.treeConfigFilePath);

  for (const commandArguments of [
    ["rename", addReceipt.node.id, "Renamed"],
    ["configure", addReceipt.node.id, "--cwd", "/workspace"],
    ["move", addReceipt.node.id, "--root"],
    ["metadata", "set", addReceipt.node.id, '{"owner":"example"}'],
    ["metadata", "set-path", addReceipt.node.id, "/count", "2"],
    ["metadata", "clear-path", addReceipt.node.id, "/owner"],
    ["metadata", "set-path", addReceipt.node.id, "", '{"replaced":true}'],
    ["metadata", "clear-path", addReceipt.node.id, ""],
    ["metadata", "clear", addReceipt.node.id],
    ["move", addReceipt.node.id, "--parent", "group"],
  ]) {
    const previousMessageCount = cliFixture.messages.length;

    assert.equal(await runCli([...commandArguments, "--json"], cliFixture.runCliOptions), 0);
    assert.equal(cliFixture.messages.length, previousMessageCount + 1);

    const treeConfig = await loadTreeConfigFile(cliFixture.treeConfigFilePath);
    const receipt = JSON.parse(cliFixture.messages.at(-1) ?? "");

    assert.deepEqual(receipt, {
      configFilePath: cliFixture.treeConfigFilePath,
      node: JSON.parse(JSON.stringify(getTreeNode(treeConfig, addReceipt.node.id))),
    });
  }

  assert.equal(await runCli(["remove", "group", "--yes", "--json"], cliFixture.runCliOptions), 0);
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
    configFilePath: cliFixture.treeConfigFilePath,
    removedNodeIds: ["group", addReceipt.node.id],
  });
  assert.deepEqual((await loadTreeConfigFile(cliFixture.treeConfigFilePath)).tree, []);
  assert.deepEqual(cliFixture.errors, []);
});

test.test("attention reports leave activity alone and busy can preserve manual marks", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const activityArguments = ["--reporter", "builder", "--pid", "123"];
  const reportArguments = ["--reporter", "review", "--pid", "456", "--session", "host-session", "--json"];

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    "add", "terminal", "Build", "--id", "shell", "--metadata", '{"owner":"review"}',
  ], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  for (const commandArguments of [
    ["attention", "set"],
    ["activity", "register", ...activityArguments],
    ["activity", "busy", ...activityArguments, "--attention", "preserve"],
  ]) {
    assert.equal(await runCli(commandArguments, cliFixture.runCliOptions), 0);
  }

  const initialTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);
  const initialActivity = initialTreeState.nodes.shell?.sessions?.["host-session"]?.activity;

  assert.equal(initialTreeState.nodes.shell?.needsAttention, true);
  assert.deepEqual(initialActivity, { sessionId: "host-session", reporterId: "builder", processId: 123, state: "busy" });

  for (const action of ["register", "clear", "set", "unregister"]) {
    const metadataGuard = action === "register" ? ["--metadata-path", "/owner"] : [];

    assert.equal(await runCli([
      "attention", "report", action, ...reportArguments, ...metadataGuard,
    ], cliFixture.runCliOptions), 0);

    const receipt = JSON.parse(cliFixture.messages.at(-1) ?? "");
    const session = receipt.state.sessions["host-session"];

    assert.equal(receipt.nodeId, "shell");
    assert.equal(Boolean(receipt.state.needsAttention), action !== "clear");
    assert.deepEqual(session.activity, initialActivity);
    assert.deepEqual(session.attentionReporter, action === "unregister" ? undefined : {
      sessionId: "host-session", reporterId: "review", processId: 456, metadataPath: "/owner",
    });
    assert.deepEqual(receipt.state, (await loadTreeStateFile(cliFixture.treeConfigFilePath)).nodes.shell);
  }

  assert.equal(await runCli(["activity", "busy", ...activityArguments], cliFixture.runCliOptions), 0);
  assert.equal((await loadTreeStateFile(cliFixture.treeConfigFilePath)).nodes.shell?.needsAttention, undefined);
  assert.deepEqual(cliFixture.errors, []);
});

test.test("reporter commands reject invalid options and terminal targets without writing", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const reporterArguments = ["--reporter", "builder", "--pid", "123"];

  assert.equal(await runCli(["attention", "report", "--help"], cliFixture.runCliOptions), 0);
  assert.match(cliFixture.messages.at(-1) ?? "", /attention report <register\|set\|clear\|unregister>/);
  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "group", "Tasks", "--id", "tasks"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Build", "--id", "shell"], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  const initialTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  for (const commandArguments of [
    ["attention", "set", ...reporterArguments],
    ["attention", "report", "register", "--reporter", "builder"],
    ["attention", "report", "register", "--pid", "123"],
    ["attention", "report", "register", ...reporterArguments, "--node", "tasks"],
    ["attention", "report", "register", ...reporterArguments, "--session", "retired"],
    ["attention", "report", "register", ...reporterArguments, "--attention", "set"],
    ["attention", "report", "register", ...reporterArguments, "--", "ignored"],
    ["attention", "report", "busy", ...reporterArguments],
    ["attention", "report", "set", ...reporterArguments],
    ["activity", "register", ...reporterArguments, "--attention", "preserve"],
    ["activity", "idle", ...reporterArguments, "--attention", "preserve"],
    ["activity", "unregister", ...reporterArguments, "--attention", "preserve"],
  ]) {
    assert.equal(await runCli(commandArguments, cliFixture.runCliOptions), 1, commandArguments.join(" "));
  }

  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), initialTreeState);
});

test.test("attention and activity JSON receipts contain the returned node state", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Shell", "--id", "shell"], cliFixture.runCliOptions), 0);

  for (const action of ["set", "clear"]) {
    assert.equal(await runCli(["attention", action, "--json"], cliFixture.runCliOptions), 0);
    assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
      configFilePath: cliFixture.treeConfigFilePath,
      nodeId: "shell",
      state: action === "set" ? { needsAttention: true } : {},
    });
  }

  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  for (const action of ["register", "busy", "idle", "unregister"]) {
    assert.equal(await runCli([
      "activity", action, "--reporter", "reporter", "--pid", "123", "--json",
    ], cliFixture.runCliOptions), 0);

    const treeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

    assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
      configFilePath: cliFixture.treeConfigFilePath,
      nodeId: "shell",
      state: treeState.nodes.shell,
    });
  }

  assert.deepEqual(cliFixture.errors, []);
});

test.test("attention accepts group IDs and reports the targeted terminals", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  for (const commandArguments of [
    ["init"],
    ["add", "group", "Services", "--id", "services"],
    ["add", "group", "Nested", "--id", "nested", "--parent", "services"],
    ["add", "terminal", "Build", "--id", "build", "--parent", "services"],
    ["add", "terminal", "Preview", "--id", "preview", "--parent", "nested"],
    ["add", "terminal", "Shell", "--id", "shell"],
    ["attention", "set"],
  ]) {
    assert.equal(await runCli(commandArguments, cliFixture.runCliOptions), 0);
  }

  for (const action of ["set", "clear"]) {
    const target = action === "set" ? ["services"] : ["--node", "services"];

    assert.equal(await runCli(["attention", action, ...target, "--json"], cliFixture.runCliOptions), 0);
    assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
      configFilePath: cliFixture.treeConfigFilePath,
      nodeId: "services",
      terminalNodeIds: ["preview", "build"],
      needsAttention: action === "set",
    });

    const treeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

    assert.deepEqual(treeState.nodes, {
      shell: { needsAttention: true },
      ...(action === "set" ? { build: { needsAttention: true }, preview: { needsAttention: true } } : {}),
    });
  }

  assert.deepEqual(cliFixture.errors, []);
});

test.test("only an explicit group target can update descendants", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "group", "Services", "--id", "shell"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["attention", "set", "shell", "--json"], cliFixture.runCliOptions), 0);
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? ""), {
    configFilePath: cliFixture.treeConfigFilePath,
    nodeId: "shell",
    terminalNodeIds: [],
    needsAttention: true,
  });

  assert.equal(await runCli([
    "add", "terminal", "Preview", "--id", "preview", "--parent", "shell",
  ], cliFixture.runCliOptions), 0);
  assert.deepEqual((await loadTreeStateFile(cliFixture.treeConfigFilePath)).nodes, {});

  assert.equal(await runCli(["attention", "set", "preview"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["attention", "clear"], cliFixture.runCliOptions), 1);
  assert.match(cliFixture.errors.at(-1) ?? "", /no longer a terminal/);
  assert.deepEqual((await loadTreeStateFile(cliFixture.treeConfigFilePath)).nodes, {
    preview: { needsAttention: true },
  });
});

test.test("concurrent mutation receipts retain their own node snapshots", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Shell", "--id", "shell"], cliFixture.runCliOptions), 0);

  const renameReceipts = await Promise.all(["First", "Second"].map(async (name) => {
    const messages: string[] = [];
    const exitCode = await runCli(["rename", "shell", name, "--json"], {
      ...cliFixture.runCliOptions,
      output: {
        writeError: cliFixture.runCliOptions.output.writeError,
        writeOutput: (message) => messages.push(message),
      },
    });

    assert.equal(exitCode, 0);
    assert.equal(messages.length, 1);

    return JSON.parse(messages[0] ?? "");
  }));

  assert.deepEqual(renameReceipts.map((receipt) => receipt.node.name), ["First", "Second"]);
});

test.test("the executable preserves stdout, stderr, exit codes, and quoted empty arguments", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const cliFilePath = path.join(__dirname, "cli.js");

  for (const commandArguments of [
    ["init", "--json"],
    ["add", "terminal", "Shell", "--id", "shell", "--json"],
  ]) {
    const cliProcessResult = childProcess.spawnSync(process.execPath, [cliFilePath, ...commandArguments], {
      cwd: cliFixture.temporaryDirPath,
      env: { [treeTYNodeIdEnvironmentName]: "shell" },
      encoding: "utf8",
    });

    assert.equal(cliProcessResult.status, 0, cliProcessResult.stderr);
    assert.equal(cliProcessResult.stderr, "");
    assert.equal(JSON.parse(cliProcessResult.stdout).configFilePath, cliFixture.treeConfigFilePath);
  }

  const treeConfigFileContent = await fs.readFile(cliFixture.treeConfigFilePath, "utf8");
  const cliProcessResult = childProcess.spawnSync(process.execPath, [cliFilePath, "remove", "", "--yes", "--json"], {
    cwd: cliFixture.temporaryDirPath,
    env: { [treeTYNodeIdEnvironmentName]: "shell" },
    encoding: "utf8",
  });

  assert.equal(cliProcessResult.status, 1);
  assert.equal(cliProcessResult.stdout, "");
  assert.match(cliProcessResult.stderr, /^TreeTY: A node ID cannot be empty\.\n$/);
  assert.equal(await fs.readFile(cliFixture.treeConfigFilePath, "utf8"), treeConfigFileContent);
});

test.test("metadata controls all seven feature combinations without changing a custom launcher", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);

  for (let mask = 1; mask < 8; mask++) {
    const features = ["resume", "activity", "attention"].filter((feature, index) => mask & (1 << index));
    const metadata = { integrations: { example: { sessionId: "current", features } } };

    await fixture.run("configure", "--metadata", JSON.stringify(metadata), "--cwd", "/custom", "--", "launcher");
    await fixture.run("attention", "set");

    const terminal = await fixture.readTerminal();

    await fixture.report("start", "--cwd", "/different", ...fixture.resume);
    await fixture.report("busy");

    const busy = await fixture.readState();
    const session = busy.sessions!["host-session"]!;

    assert.equal(session.activity?.state, features.includes("activity") ? "busy" : undefined);
    assert.equal(Boolean(session.attentionReporter), features.includes("attention") && !features.includes("activity"));
    assert.equal(Boolean(busy.needsAttention), !features.includes("attention"));

    if (session.activity) assert.equal(session.activity.metadataPath, "/integrations/example/sessionId");

    await fixture.run("attention", "clear");
    await fixture.report("request-attention");

    const requested = await fixture.readState();

    assert.equal(Boolean(requested.needsAttention), features.includes("attention"));
    assert.deepEqual(requested.sessions, busy.sessions);

    await fixture.run("attention", "set");
    await fixture.report("busy");
    await fixture.report("idle");
    assert.equal(Boolean((await fixture.readState()).needsAttention), !features.includes("attention"));

    await fixture.run("attention", "clear");
    await fixture.report("busy");
    await fixture.report("complete");

    const complete = await fixture.readState();

    assert.equal(Boolean(complete.needsAttention), features.includes("attention"));
    assert.equal(complete.sessions!["host-session"]?.activity?.state, features.includes("activity") ? "idle" : undefined);

    await fixture.run("attention", "set");
    await fixture.report("cancel");

    const cancelled = await fixture.readState();

    assert.equal(Boolean(cancelled.needsAttention), !features.includes("attention"));
    assert.equal(cancelled.sessions!["host-session"]?.activity?.state, features.includes("activity") ? "idle" : undefined);

    await fixture.report("end");
    assert.deepEqual((await fixture.readState()).sessions!["host-session"], {});
    assert.deepEqual(await fixture.readTerminal(), terminal);
  }
});

test.test("attention requests preserve idle state and independent activity reporters", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);

  await fixture.report("link", "--cwd", "/work", ...fixture.resume);
  const idle = await fixture.readState();

  await fixture.report("request-attention");
  assert.deepEqual(await fixture.readState(), { ...idle, needsAttention: true });
  await fixture.report("busy");
  assert.equal((await fixture.readState()).needsAttention, undefined);

  await fixture.report("link", "--cwd", "/work", "--features", "attention", ...fixture.resume);
  const independent = ["--reporter", "other", "--pid", "432"];

  await fixture.run("activity", "register", ...independent);
  await fixture.run("activity", "busy", ...independent);
  const busy = await fixture.readState();

  await fixture.report("request-attention");
  assert.deepEqual(await fixture.readState(), { ...busy, needsAttention: true });
  await fixture.report("busy");
  assert.deepEqual(await fixture.readState(), busy);
});

test.test("metadata resume fills an empty command only for a matching explicit selection", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);

  for (const features of [undefined, [], ["resume", "resume"], ["unknown"], null, "activity", ["activity"]]) {
    const metadata = { integrations: { example: { sessionId: "current", features } } };

    await fixture.run("metadata", "set", JSON.stringify(metadata));
    await fixture.report("start", "--cwd", "/work", ...fixture.resume);
    assert.equal((await fixture.readTerminal()).command, undefined);

    const session = (await fixture.readState()).sessions!["host-session"]!;

    assert.equal(Boolean(session.activity), features === undefined || features?.[0] === "activity");
    await fixture.report("end");
  }

  await fixture.run("metadata", "set", '{"integrations":{"example":{"sessionId":"other","features":["resume"]}}}');
  await fixture.report("start", "--cwd", "/work", ...fixture.resume);
  assert.equal((await fixture.readTerminal()).command, undefined);

  await fixture.run("metadata", "set-path", "/integrations/example/sessionId", '"current"');
  await fixture.report("start", "--cwd", "/work", ...fixture.resume);
  const terminal = await fixture.readTerminal();

  assert.deepEqual(terminal.command, { executable: "tool", args: ["resume", "current"] });
  assert.equal(terminal.cwd, "/work");
  assert.deepEqual((await fixture.readState()).sessions!["host-session"], {});
});

test.test("link and unlink preserve other settings, independent signals, and unowned commands", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);
  const independent = ["--reporter", "independent", "--pid", "321"];
  const metadata = { owner: "team", integrations: { example: { extra: true }, other: { sessionId: "other" } } };

  await fixture.run("metadata", "set", JSON.stringify(metadata));
  await fixture.run("activity", "register", ...independent);
  await fixture.run("activity", "busy", ...independent);
  await fixture.report("link", "--cwd", "/work", "--features", "attention", ...fixture.resume);
  await fixture.report("busy");
  await fixture.report("complete");
  await fixture.report("unlink", ...fixture.resume);

  assert.deepEqual((await fixture.readTerminal()).metadata, metadata);
  assert.equal((await fixture.readState()).sessions!["host-session"]?.activity?.state, "busy");
  assert.equal((await fixture.readState()).needsAttention, true);

  await fixture.report("link", "--cwd", "/work", ...fixture.resume);
  await fixture.report("link", "--cwd", "/elsewhere", "--features", "activity", ...fixture.resume);
  await fixture.report("unlink", ...fixture.resume);

  assert.equal((await fixture.readTerminal()).cwd, "/work");
  assert.equal((await fixture.readTerminal()).command?.executable, "tool");

  await fixture.report("link", "--cwd", "/work", ...fixture.resume);
  await fixture.run("configure", "--", "custom");
  await fixture.report("unlink", ...fixture.resume);
  assert.equal((await fixture.readTerminal()).command?.executable, "custom");

  await fixture.report("link", "--cwd", "/work", ...fixture.resume);
  await fixture.report("unlink", ...fixture.resume);
  await fixture.report("unlink", ...fixture.resume);
  assert.equal((await fixture.readTerminal()).command, undefined);
  assert.equal((await fixture.readState()).needsAttention, true);
});

test.test("stale callbacks cannot revive or replace reporters, change marks, or unlink a new session", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);

  await fixture.report("link", "--cwd", "/work", ...fixture.resume);
  await fixture.report("busy");
  await fixture.report("end");
  await fixture.report("request-attention");
  await fixture.report("complete");
  assert.deepEqual((await fixture.readState()).sessions!["host-session"], {});
  assert.equal((await fixture.readState()).needsAttention, undefined);

  await fixture.report("start");
  await fixture.report("busy");
  await fixture.run("metadata", "set-path", "/integrations/example/features", '["attention"]');
  await fixture.run("integration", "example", "start", "--reporter", "current", "--pid", "222");
  await fixture.report("request-attention");
  await fixture.report("complete");
  await fixture.report("end");

  const replacement = await fixture.readState();

  assert.equal(replacement.sessions!["host-session"]?.activity, undefined);
  assert.equal(replacement.sessions!["host-session"]?.attentionReporter?.processId, 222);
  assert.equal(replacement.needsAttention, undefined);

  await fixture.run("metadata", "set-path", "/integrations/example/sessionId", '"replacement"');
  const terminal = await fixture.readTerminal();

  await fixture.run("integration", "example", "request-attention", "--reporter", "current", "--pid", "222");
  assert.equal((await fixture.readState()).needsAttention, undefined);
  await fixture.report("busy");
  await fixture.report("complete");
  await fixture.reject("integration", "example", "unlink", ...fixture.reporter, ...fixture.resume);

  assert.deepEqual(await fixture.readTerminal(), terminal);
  assert.deepEqual(await fixture.readState(), replacement);
});

test.test("invalid features, incompatible metadata, and stale host sessions fail before linking", async (testContext) => {
  const fixture = await createIntegrationFixture(testContext);
  const link = ["integration", "example", "link", ...fixture.reporter, "--cwd", "/work"];
  const initialTerminal = await fixture.readTerminal();

  for (const features of ["", "activity,activity", "unknown", "resume,", "resume,other"]) {
    await fixture.reject(...link, "--features", features, ...fixture.resume);
  }

  await fixture.reject(...link, "--features", "resume", "--features", "activity", ...fixture.resume);
  await fixture.reject(...link, "--session", "retired", ...fixture.resume);
  assert.deepEqual(await fixture.readTerminal(), initialTerminal);

  await fixture.run("metadata", "set", '{"integrations":"reserved"}');
  await fixture.reject(...link, ...fixture.resume);
  assert.deepEqual((await fixture.readTerminal()).metadata, { integrations: "reserved" });
  assert.deepEqual((await fixture.readState()).sessions!["host-session"], {});
});

async function createIntegrationFixture(testContext: test.TestContext) {
  const fixture = await createCliFixture(testContext);
  const reporter = ["--reporter", "current", "--pid", "111"];
  const resume = ["--", "tool", "resume", "current"];

  async function run(...commandArguments: string[]) {
    const exitCode = await runCli(commandArguments, fixture.runCliOptions);

    assert.equal(exitCode, 0, fixture.errors.at(-1));
  }

  await run("init");
  await run("add", "terminal", "Shell", "--id", "shell");
  await registerTreeNodeSession(fixture.treeConfigFilePath, "shell", "host-session");

  return {
    run,
    reporter,
    resume,
    report: (action: string, ...options: string[]) => run("integration", "example", action, ...reporter, ...options),
    async reject(...commandArguments: string[]) {
      assert.equal(await runCli(commandArguments, fixture.runCliOptions), 1);
    },
    async readTerminal() {
      const terminal = getTreeNode(await loadTreeConfigFile(fixture.treeConfigFilePath), "shell");

      if (terminal?.kind !== "terminal") assert.fail("Missing terminal.");

      return terminal;
    },
    async readState() {
      return (await loadTreeStateFile(fixture.treeConfigFilePath)).nodes.shell!;
    },
  };
}

async function createCliFixture(testContext: test.TestContext) {
  const temporaryDirPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "treety-cli-regression-")));
  const messages: string[] = [];
  const errors: string[] = [];

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  return {
    temporaryDirPath,
    treeConfigFilePath: path.join(temporaryDirPath, ".treety", "tree.json"),
    messages,
    errors,
    runCliOptions: {
      currentDirPath: temporaryDirPath,
      homeDirPath: temporaryDirPath,
      environment: {
        [treeTYNodeIdEnvironmentName]: "shell",
        [treeTYSessionIdEnvironmentName]: "host-session",
      },
      output: {
        writeOutput: (message: string) => messages.push(message),
        writeError: (message: string) => errors.push(message),
      },
    },
  };
}
