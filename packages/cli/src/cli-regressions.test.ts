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
    "init", "list", "add", "rename", "show", "configure", "metadata", "report",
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
    ["configure", "shell", "--if-revision", "--clear-command"],
    ["configure", "shell", "--metadata-path", "--clear-metadata"],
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

test.test("independent reporters preserve omitted signals and manual marks", async (testContext) => {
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
    ["report", "--activity", "register", ...activityArguments],
    ["report", "--activity", "busy", ...activityArguments],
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
      "report", "--attention", action, ...reportArguments, ...metadataGuard,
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

  assert.equal(await runCli(["report", "--activity", "idle", ...activityArguments], cliFixture.runCliOptions), 0);
  assert.equal((await loadTreeStateFile(cliFixture.treeConfigFilePath)).nodes.shell?.needsAttention, true);
  assert.deepEqual(cliFixture.errors, []);
});

test.test("reports validate both owners and the metadata snapshot before changing either signal", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const reporterArguments = ["report", "--reporter", "builder", "--pid", "parent", "--json"];

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Build", "--id", "shell"], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  assert.equal(await runCli([
    ...reporterArguments, "--activity", "register", "--attention", "register", "--if-metadata", "null",
  ], cliFixture.runCliOptions), 0);
  assert.equal(JSON.parse(cliFixture.messages.at(-1) ?? "").state.sessions["host-session"].activity.processId, process.ppid);

  const metadata = '{"owner":"builder","mode":"fast"}';

  assert.equal(await runCli(["metadata", "set", metadata], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    ...reporterArguments, "--activity", "busy", "--attention", "set", "--if-metadata", '{"mode":"fast","owner":"builder"}',
  ], cliFixture.runCliOptions), 0);

  const busyState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(busyState.nodes.shell?.needsAttention, true);
  assert.equal(busyState.nodes.shell?.sessions?.["host-session"]?.activity?.state, "busy");
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1) ?? "").state, busyState.nodes.shell);

  assert.equal(await runCli(["metadata", "set-path", "/mode", '"full"'], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    ...reporterArguments, "--activity", "idle", "--attention", "clear", "--if-metadata", metadata,
  ], cliFixture.runCliOptions), 1);
  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), busyState);

  assert.equal(await runCli([
    "report", "--attention", "register", "--reporter", "review", "--pid", "456",
  ], cliFixture.runCliOptions), 0);

  const replacementState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(await runCli([
    ...reporterArguments, "--activity", "idle", "--attention", "clear",
  ], cliFixture.runCliOptions), 1);
  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), replacementState);
});

test.test("reports can claim missing signals without replacing a current reporter", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const reportArguments = ["report", "--reporter", "builder", "--register-if-missing"];

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Build", "--id", "shell"], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  assert.equal(await runCli([...reportArguments, "--pid", "123", "--attention", "set"], cliFixture.runCliOptions), 0);

  const initialTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(initialTreeState.nodes.shell?.needsAttention, true);
  assert.equal(initialTreeState.nodes.shell?.sessions?.["host-session"]?.activity, undefined);
  assert.equal(await runCli([
    ...reportArguments, "--pid", "456", "--activity", "busy", "--attention", "clear",
  ], cliFixture.runCliOptions), 1);
  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), initialTreeState);

  assert.equal(await runCli([
    ...reportArguments, "--pid", "123", "--activity", "busy", "--attention", "clear",
  ], cliFixture.runCliOptions), 0);

  const updatedTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(updatedTreeState.nodes.shell?.needsAttention, undefined);
  assert.equal(updatedTreeState.nodes.shell?.sessions?.["host-session"]?.activity?.state, "busy");
});

test.test("report guards can check one metadata value while unrelated settings change", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const build = { id: "builder", target: "debug" };
  const reportArguments = [
    "report", "--reporter", "builder", "--pid", "123", "--metadata-path", "/build/id",
    "--if-metadata-at", "/build", "--if-metadata", JSON.stringify(build),
  ];

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    "add", "terminal", "Build", "--id", "shell", "--metadata", JSON.stringify({ build }),
  ], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  assert.equal(await runCli(["metadata", "set-path", "/owner", '"team"'], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    ...reportArguments, "--activity", "busy", "--attention", "set", "--register-if-missing",
  ], cliFixture.runCliOptions), 0);

  const busyState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(busyState.nodes.shell?.needsAttention, true);
  assert.equal(busyState.nodes.shell?.sessions?.["host-session"]?.activity?.state, "busy");
  assert.equal(await runCli(["metadata", "set-path", "/build/target", '"release"'], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    ...reportArguments, "--activity", "idle", "--attention", "clear",
  ], cliFixture.runCliOptions), 1);
  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), busyState);
});

test.test("only explicit path cleanup can unregister a different process", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const reportArguments = ["report", "--reporter", "builder", "--metadata-path", "/owner"];

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    "add", "terminal", "Build", "--id", "shell", "--metadata", '{"owner":"builder","other":"builder"}',
  ], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");
  assert.equal(await runCli([
    ...reportArguments, "--pid", "123", "--attention", "set", "--register-if-missing",
  ], cliFixture.runCliOptions), 0);

  assert.equal(await runCli([
    ...reportArguments, "--pid", "456", "--activity", "register", "--attention", "unregister",
  ], cliFixture.runCliOptions), 0);

  const initialTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  assert.equal(initialTreeState.nodes.shell?.sessions?.["host-session"]?.attentionReporter?.processId, 123);
  assert.equal(await runCli([
    "report", "--reporter", "stale", "--pid", "456", "--metadata-path", "/owner",
    "--attention", "unregister", "--unregister-by-path",
  ], cliFixture.runCliOptions), 1);
  assert.equal(await runCli([
    "report", "--reporter", "builder", "--pid", "456", "--metadata-path", "/other",
    "--attention", "unregister", "--unregister-by-path",
  ], cliFixture.runCliOptions), 0);
  assert.deepEqual(await loadTreeStateFile(cliFixture.treeConfigFilePath), initialTreeState);

  assert.equal(await runCli([...reportArguments, "--pid", "456", "--activity", "unregister"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    ...reportArguments, "--pid", "456", "--activity", "busy", "--register-if-missing",
    "--attention", "unregister", "--unregister-by-path",
  ], cliFixture.runCliOptions), 0);

  const updatedTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);
  const session = updatedTreeState.nodes.shell?.sessions?.["host-session"];

  assert.equal(session?.activity?.state, "busy");
  assert.equal(session?.activity?.processId, 456);
  assert.equal(session?.attentionReporter, undefined);
  assert.equal(updatedTreeState.nodes.shell?.needsAttention, true);
});

test.test("configure can guard both the live session and the stored node", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Build", "--id", "shell"], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");
  assert.equal(await runCli(["show"], cliFixture.runCliOptions), 0);

  const snapshot = cliFixture.messages.at(-1)!;
  const configureArguments = ["configure", "--if-node", snapshot, "--cwd", "/work", "--json"];

  assert.equal(await runCli([...configureArguments, "--session", "retired"], cliFixture.runCliOptions), 1);
  assert.equal(await runCli([...configureArguments, "--session", "host-session"], cliFixture.runCliOptions), 0);
  assert.equal(JSON.parse(cliFixture.messages.at(-1) ?? "").node.cwd, "/work");

  assert.equal(await runCli([
    "configure", "--session", "host-session", "--if-node", snapshot, "--clear-cwd",
  ], cliFixture.runCliOptions), 1);
  assert.equal((await loadTreeConfigFile(cliFixture.treeConfigFilePath)).tree[0]?.cwd, "/work");
});

test.test("node revisions guard scoped metadata and startup changes in the same write", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);

  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli([
    "add", "terminal", "Build", "--id", "shell", "--metadata", '{"build":{"owner":"team"}}',
  ], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");
  assert.equal(await runCli(["show"], cliFixture.runCliOptions), 0);

  const originalNode = cliFixture.messages.at(-1)!;

  assert.equal(await runCli(["show", "--revision"], cliFixture.runCliOptions), 0);

  const snapshot = JSON.parse(cliFixture.messages.at(-1)!);

  assert.equal(typeof snapshot.revision, "string");
  assert.ok(snapshot.revision);
  assert.deepEqual(snapshot.node, JSON.parse(originalNode));

  for (const options of [
    ["--if-revision", snapshot.revision, "--if-node", originalNode],
    ["--if-revision", snapshot.revision, "--if-revision", snapshot.revision],
    ["--if-revision", "outdated"],
    ["--metadata-path", "/build"],
    ["--metadata-path", "/build", "--metadata-path", "/other", "--metadata", "true"],
    ["--metadata-path", "invalid", "--clear-metadata"],
  ]) {
    assert.equal(await runCli(["configure", ...options, "--cwd", "/unused"], cliFixture.runCliOptions), 1, options.join(" "));
  }

  assert.equal(await runCli(["show", "--revision"], cliFixture.runCliOptions), 0);
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1)!), snapshot);
  assert.equal(await runCli([
    "configure", "--if-revision", snapshot.revision, "--metadata-path", "/build/target",
    "--metadata", '"release"', "--", "make", "release",
  ], cliFixture.runCliOptions), 0);

  const clearArguments = [
    "configure", "--session", "host-session", "--metadata-path", "/build/target",
    "--clear-metadata", "--clear-command", "--if-revision",
  ];

  assert.equal(await runCli([...clearArguments, snapshot.revision], cliFixture.runCliOptions), 1);
  assert.equal(await runCli(["show", "--revision"], cliFixture.runCliOptions), 0);

  const updatedSnapshot = JSON.parse(cliFixture.messages.at(-1)!);

  assert.notEqual(updatedSnapshot.revision, snapshot.revision);
  assert.deepEqual(updatedSnapshot.node.metadata, { build: { owner: "team", target: "release" } });
  assert.deepEqual(updatedSnapshot.node.command, { executable: "make", args: ["release"] });
  assert.equal(await runCli([...clearArguments, updatedSnapshot.revision], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["show"], cliFixture.runCliOptions), 0);
  assert.deepEqual(JSON.parse(cliFixture.messages.at(-1)!), snapshot.node);
});

test.test("reporter commands reject invalid options and terminal targets without writing", async (testContext) => {
  const cliFixture = await createCliFixture(testContext);
  const reporterArguments = ["--reporter", "builder", "--pid", "123"];

  assert.equal(await runCli(["report", "--help"], cliFixture.runCliOptions), 0);
  assert.match(cliFixture.messages.at(-1) ?? "", /--activity <register\|busy\|idle\|unregister>/);
  assert.match(cliFixture.messages.at(-1) ?? "", /--attention <register\|set\|clear\|unregister>/);
  assert.equal(await runCli(["init"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "group", "Tasks", "--id", "tasks"], cliFixture.runCliOptions), 0);
  assert.equal(await runCli(["add", "terminal", "Build", "--id", "shell"], cliFixture.runCliOptions), 0);
  await registerTreeNodeSession(cliFixture.treeConfigFilePath, "shell", "host-session");

  const initialTreeState = await loadTreeStateFile(cliFixture.treeConfigFilePath);

  for (const commandArguments of [
    ["attention", "set", ...reporterArguments],
    ["report", ...reporterArguments],
    ["report", "busy", ...reporterArguments],
    ["report", "--attention", "register", "--reporter", "builder"],
    ["report", "--attention", "register", "--pid", "123"],
    ["report", "--attention", "register", ...reporterArguments, "--node", "tasks"],
    ["report", "--attention", "register", ...reporterArguments, "--session", "retired"],
    ["report", "--attention", "register", ...reporterArguments, "--attention", "register"],
    ["report", "--activity", "register", ...reporterArguments, "--activity", "busy"],
    ["report", "--attention", "register", ...reporterArguments, "--", "ignored"],
    ["report", "--attention", "busy", ...reporterArguments],
    ["report", "--attention", "set", ...reporterArguments],
    ["report", "--activity", "set", ...reporterArguments],
    ["report", "--activity", "register", ...reporterArguments, "--attention", "preserve"],
    ["report", "--activity", "register", ...reporterArguments, "--if-metadata", "{"],
    ["report", "--activity", "register", ...reporterArguments, "--if-node", "{}"],
    ["report", "--activity", "register", ...reporterArguments, "--if-metadata-at", "/owner"],
    [
      "report", "--activity", "register", ...reporterArguments,
      "--if-metadata-at", "/owner", "--if-metadata-at", "/other", "--if-metadata", "null",
    ],
    ["report", "--activity", "register", ...reporterArguments, "--if-metadata-at", "invalid", "--if-metadata", "null"],
    ["report", "--attention", "unregister", ...reporterArguments, "--unregister-by-path"],
    ["report", "--attention", "register", ...reporterArguments, "--unregister-by-path", "--metadata-path", "/owner"],
    ["report", "--activity", "register", ...reporterArguments, "--register-if-missing"],
    ["report", "--attention", "unregister", ...reporterArguments, "--register-if-missing"],
    ["report", "--activity", "register", ...reporterArguments, "--pid", "456"],
    ["report", "--activity", "register", ...reporterArguments, "--other", "ignored"],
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
      "report", "--activity", action, "--reporter", "reporter", "--pid", "123", "--json",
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
