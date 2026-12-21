import * as assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import * as fs from "node:fs/promises";
import * as module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import * as nodeTest from "node:test";
import * as url from "node:url";

import * as core from "@treety/core";
import { buildSync } from "esbuild";

const testDirPath = path.dirname(url.fileURLToPath(import.meta.url));
const controllerCode = buildSync({
  entryPoints: [path.join(testDirPath, "../src/controller.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode", "@treety/core"],
  write: false,
}).outputFiles[0].text;

nodeTest.test("saves and refreshes a new nested leaf before revealing it and focusing its terminal", async (testContext) => {
  const fixture = await createFixture(testContext);
  const revealStarted = createDeferred();
  const revealFinished = createDeferred();
  let revealedNodeTreeEntry;

  fixture.controller.revealNode = async (nodeTreeEntry) => {
    revealedNodeTreeEntry = nodeTreeEntry;
    fixture.calls.push("reveal");
    revealStarted.resolve();
    await revealFinished.promise;
  };

  const creating = fixture.controller.createTerminal(fixture.groupTreeEntry);

  await revealStarted.promise;
  assert.deepEqual(fixture.calls, ["refresh", "reveal"]);
  assert.equal(revealedNodeTreeEntry.treeNode.parentId, "group");
  assert.equal(revealedNodeTreeEntry.treeNode.name, "Shell");
  assert.equal(revealedNodeTreeEntry.treeNode.env.EXAMPLE, "inherited");

  const treeConfig = await core.loadTreeConfigFile(fixture.configFilePath);

  assert.equal(core.getTreeNode(treeConfig, revealedNodeTreeEntry.treeNode.id).name, "Shell");
  assert.deepEqual(treeConfig.tree[0].metadata, { description: "Project terminals" });
  revealFinished.resolve();
  await creating;
  assert.deepEqual(fixture.calls, ["refresh", "reveal", "launch", "focus"]);
});

nodeTest.test("creates at the root and still opens the terminal when revealing the tree fails", async (testContext) => {
  const fixture = await createFixture(testContext);

  fixture.controller.revealNode = async (nodeTreeEntry) => {
    assert.equal(nodeTreeEntry.treeNode.parentId, undefined);
    fixture.calls.push("reveal");
    throw new Error("tree unavailable");
  };

  await assert.rejects(fixture.controller.createTerminal(), /tree unavailable/);
  assert.deepEqual(fixture.calls, ["refresh", "reveal", "launch", "focus"]);
});

nodeTest.test("uses the current model if a workspace reload replaces it during reveal", async (testContext) => {
  const fixture = await createFixture(testContext);
  const replacementStarted = createDeferred();
  const replacementFinished = createDeferred();

  fixture.controller.revealNode = async () => {
    void fixture.controller.queueWorkspaceOperation(async () => {
      replacementStarted.resolve();
      await replacementFinished.promise;
      fixture.controller.workspaceModels = [{
        ...fixture.workspaceModel,
        treeTYEngine: {
          openTerminal: async () => { fixture.calls.push("focus replacement"); },
        },
      }];
    });
  };

  const creating = fixture.controller.createTerminal();

  await replacementStarted.promise;
  assert.deepEqual(fixture.calls, ["refresh"]);
  replacementFinished.resolve();
  await creating;
  assert.deepEqual(fixture.calls, ["refresh", "focus replacement"]);
});

nodeTest.test("cancellation, invalid configuration, and a removed parent never reveal or open a terminal", async (testContext) => {
  const fixture = await createFixture(testContext);

  fixture.vscode.window.showInputBox = async () => undefined;
  await fixture.controller.createTerminal();
  assert.deepEqual(fixture.calls, []);

  fixture.vscode.window.showInputBox = async () => "Shell";
  await fs.writeFile(fixture.configFilePath, "invalid JSON");
  await assert.rejects(fixture.controller.createTerminal());
  assert.deepEqual(fixture.calls, []);

  await fs.writeFile(fixture.configFilePath, JSON.stringify(core.createEmptyTreeConfig()));
  await assert.rejects(fixture.controller.createTerminal(fixture.groupTreeEntry), /does not exist/);
  assert.deepEqual(fixture.calls, []);
});

nodeTest.test("a leaf removed during reveal is never launched", async (testContext) => {
  const fixture = await createFixture(testContext);

  fixture.controller.revealNode = async (nodeTreeEntry) => {
    fixture.workspaceModel.resolvedTreeConfig.tree = fixture.workspaceModel.resolvedTreeConfig.tree.filter(
      (treeNode) => treeNode.id !== nodeTreeEntry.treeNode.id,
    );
  };

  await assert.rejects(fixture.controller.createTerminal(), /no longer available/);
  assert.deepEqual(fixture.calls, ["refresh"]);
});

nodeTest.test("reports launch failures while keeping the saved leaf", async (testContext) => {
  const fixture = await createFixture(testContext);

  fixture.terminalHost.createSession = async () => { throw new Error("launch failed"); };

  await assert.rejects(fixture.controller.createTerminal(), /launch failed/);

  const treeConfig = await core.loadTreeConfigFile(fixture.configFilePath);

  assert.equal(treeConfig.tree[1].name, "Shell");
  assert.deepEqual(fixture.calls, ["refresh", "reveal"]);
});

nodeTest.test("group creation and background configuration changes never reveal or focus a terminal", async (testContext) => {
  const fixture = await createFixture(testContext);

  await fixture.controller.createGroup();
  assert.deepEqual(fixture.calls, ["refresh"]);

  await core.mutateTreeConfigFile(fixture.configFilePath, (treeConfig) =>
    core.addTreeTerminal(treeConfig, { name: "Background shell" }),
  );
  await fixture.controller.queueWorkspaceOperation(() =>
    fixture.controller.reconcileWorkspace(fixture.workspaceModel.configFileUri, "config"),
  );
  assert.deepEqual(fixture.calls, ["refresh", "refresh"]);
});

nodeTest.test("a mixed watcher update starts only the new terminal when a stopped sibling inherits onOpen", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [
      {
        kind: "group",
        id: "group",
        name: "Previews",
        restartPolicy: "onOpen",
        children: [{ kind: "terminal", id: "preview", name: "Preview" }],
      },
      { kind: "terminal", id: "old-shell", name: "Old shell", restartPolicy: "manual" },
    ],
  });
  const terminalLaunchRequests = [];
  const closedSessionIds = [];
  let terminalHostEventListener;

  fixture.terminalHost.getSessions = async () => [];
  fixture.terminalHost.subscribe = (listener) => {
    terminalHostEventListener = listener;

    return { dispose() {} };
  };
  fixture.terminalHost.createSession = async (terminalLaunchRequest) => {
    terminalLaunchRequests.push(terminalLaunchRequest);

    return {
      id: `session-${terminalLaunchRequests.length}`,
      nodeId: terminalLaunchRequest.nodeId,
    };
  };
  fixture.terminalHost.closeSession = (sessionId) => { closedSessionIds.push(sessionId); };

  await fixture.workspaceModel.treeTYEngine.start();

  assert.deepEqual(terminalLaunchRequests.map((terminalLaunchRequest) => terminalLaunchRequest.nodeId), ["preview"]);
  terminalHostEventListener({ type: "closed", nodeId: "preview", sessionId: "session-1" });

  const terminalSessionState = fixture.workspaceModel.treeTYEngine.getTerminalSessionState("preview");

  assert.equal(terminalSessionState.status, "stopped");
  assert.equal(fixture.workspaceModel.treeConfig.tree[0].children[0].restartPolicy, undefined);
  assert.equal(fixture.workspaceModel.resolvedTreeConfig.tree[0].children[0].restartPolicy, "onOpen");

  let configFileChangeListener;
  const watcherSubscriptions = fixture.controller.getConfigFileWatcherSubscriptions({
    onDidCreate: () => ({ dispose() {} }),
    onDidChange: (listener) => {
      configFileChangeListener = listener;

      return { dispose() {} };
    },
    onDidDelete: () => ({ dispose() {} }),
  });

  testContext.after(() => {
    for (const watcherSubscription of watcherSubscriptions) watcherSubscription.dispose();
  });

  await core.mutateTreeConfigFile(fixture.configFilePath, (treeConfig) =>
    core.addTreeTerminal(core.removeTreeNode(treeConfig, "old-shell"), {
      id: "new-preview",
      name: "New preview",
      parentId: "group",
    }),
  );

  configFileChangeListener(fixture.workspaceModel.configFileUri);
  await fixture.controller.workspaceReloadPromise;
  configFileChangeListener(fixture.workspaceModel.configFileUri);
  await fixture.controller.workspaceReloadPromise;

  assert.deepEqual(
    terminalLaunchRequests.map((terminalLaunchRequest) => terminalLaunchRequest.nodeId),
    ["preview", "new-preview"],
  );
  assert.deepEqual(closedSessionIds, []);
  assert.equal(fixture.calls.includes("focus"), false);
  assert.deepEqual(
    fixture.workspaceModel.treeTYEngine.getTerminalSessionState("preview"),
    terminalSessionState,
  );
  assert.equal(fixture.workspaceModel.treeTYEngine.getTerminalSessionState("new-preview").hostSessionId, "session-2");
  assert.equal(fixture.workspaceModel.treeConfig.tree[0].children[1].restartPolicy, undefined);
  assert.equal(fixture.workspaceModel.resolvedTreeConfig.tree[0].children[1].restartPolicy, "onOpen");
  assert.throws(
    () => fixture.workspaceModel.treeTYEngine.getTerminalSessionState("old-shell"),
    /does not exist/,
  );
  assert.equal(core.getTreeNode(fixture.workspaceModel.treeConfig, "old-shell"), undefined);
});

nodeTest.test("the actions gear marks and clears a whole group without opening terminals", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [{
      kind: "group", id: "group", name: "Services",
      children: [
        { kind: "terminal", id: "logs", name: "Logs" },
        { kind: "group", id: "nested", name: "Nested", children: [
          { kind: "terminal", id: "shell", name: "Shell" },
        ] },
        { kind: "group", id: "empty", name: "Empty", children: [] },
      ],
    }],
  });
  const mark = "$(bell) Mark attention";
  const clear = "$(bell-slash) Clear attention";

  async function chooseAction(nodeId, expectedLabels, selection) {
    fixture.vscode.window.showQuickPick = async (items) => {
      const attentionItems = items.filter((item) => item.label.includes("attention"));

      assert.deepEqual(attentionItems.map((item) => item.label), expectedLabels);

      return attentionItems.find((item) => item.label === selection);
    };

    const nodeTreeEntry = await fixture.controller.resolveCommandNodeEntry(nodeId);

    await fixture.controller.showNodeActions(nodeTreeEntry);
  }

  await chooseAction("empty", []);
  await chooseAction("group", [mark], mark);
  assert.deepEqual(fixture.calls, ["refresh"]);
  assert.deepEqual(fixture.workspaceModel.treeState.nodes, {
    logs: { needsAttention: true }, shell: { needsAttention: true },
  });

  await chooseAction("group", [clear]);
  await chooseAction("logs", [clear], clear);
  await chooseAction("group", [mark, clear], mark);
  await chooseAction("group", [clear], clear);
  await chooseAction("logs", [mark]);
  assert.deepEqual(fixture.workspaceModel.treeState.nodes, {});
  assert.deepEqual(fixture.calls, ["refresh", "refresh", "refresh", "refresh"]);
});

nodeTest.test("opening a running terminal clears its group mark before the state watcher refreshes", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [{
      kind: "group", id: "group", name: "Services",
      children: [
        { kind: "terminal", id: "logs", name: "Logs" },
        { kind: "terminal", id: "shell", name: "Shell" },
      ],
    }],
  });
  const terminalTreeEntry = await fixture.controller.resolveCommandNodeEntry("logs");

  await fixture.workspaceModel.treeTYEngine.ensureTerminalSession("logs");

  // The CLI has finished writing, but the controller still sees two unmarked terminals.
  childProcess.execFileSync(process.execPath, [
    path.join(testDirPath, "../dist/cli.js"),
    "attention", "set", "group", "--config", fixture.configFilePath,
  ]);
  assert.deepEqual(fixture.workspaceModel.treeState.nodes, {});
  assert.deepEqual((await core.loadTreeStateFile(fixture.configFilePath)).nodes, {
    logs: { needsAttention: true },
    shell: { needsAttention: true },
  });

  assert.equal(await fixture.controller.openTerminal(terminalTreeEntry), true);
  await fixture.controller.reconcileWorkspace(fixture.workspaceModel.stateFileUri, "state");

  const treeState = await core.loadTreeStateFile(fixture.configFilePath);

  assert.deepEqual(treeState.nodes, { shell: { needsAttention: true } });
  assert.deepEqual(fixture.workspaceModel.treeState, treeState);
  assert.deepEqual(fixture.calls.filter((call) => call !== "refresh"), ["launch", "focus"]);
});

nodeTest.test("opening an unmarked running terminal does not require a configuration write or reload", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [{ kind: "terminal", id: "logs", name: "Logs" }],
  });
  const terminalTreeEntry = await fixture.controller.resolveCommandNodeEntry("logs");

  await fixture.workspaceModel.treeTYEngine.ensureTerminalSession("logs");

  // A configuration edit in progress must not prevent revealing an existing session.
  await fs.writeFile(fixture.configFilePath, "{");

  assert.equal(await fixture.controller.openTerminal(terminalTreeEntry), true);
  assert.deepEqual(fixture.calls, ["launch", "focus"]);
});

nodeTest.test("a terminal action picked after a refresh cannot mark a replacement group", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [{ kind: "terminal", id: "logs", name: "Logs" }],
  });
  const nodeTreeEntry = await fixture.controller.resolveCommandNodeEntry("logs");

  fixture.vscode.window.showQuickPick = async (items) => {
    await core.writeTreeConfigFile(fixture.configFilePath, {
      version: 1,
      tree: [{
        kind: "group", id: "logs", name: "Logs",
        children: [{ kind: "terminal", id: "shell", name: "Shell" }],
      }],
    });
    await fixture.controller.reconcileWorkspace(fixture.workspaceModel.configFileUri, "config");
    nodeTreeEntry.treeNode = fixture.workspaceModel.resolvedTreeConfig.tree[0];

    return items.find((item) => item.label === "$(bell) Mark attention");
  };

  await assert.rejects(fixture.controller.showNodeActions(nodeTreeEntry), /no longer a terminal/);
  assert.deepEqual((await core.loadTreeStateFile(fixture.configFilePath)).nodes, {});
});

nodeTest.test("attention commands guard the node kind before and during a write", async (testContext) => {
  const fixture = await createFixture(testContext, {
    version: 1,
    tree: [{
      kind: "group", id: "group", name: "Services",
      children: [{ kind: "terminal", id: "logs", name: "Logs" }],
    }],
  });
  const terminalTreeEntry = await fixture.controller.resolveCommandNodeEntry("logs");

  await fixture.controller.setTerminalAttention(fixture.groupTreeEntry, true);
  await fixture.controller.setGroupAttention(terminalTreeEntry, true);
  assert.deepEqual(fixture.calls, []);

  await fixture.controller.setGroupAttention(fixture.groupTreeEntry, true);
  assert.deepEqual(fixture.workspaceModel.treeState.nodes, { logs: { needsAttention: true } });

  await fixture.controller.setGroupAttention(fixture.groupTreeEntry, false);
  assert.deepEqual(fixture.workspaceModel.treeState.nodes, {});
  assert.deepEqual(fixture.calls, ["refresh", "refresh"]);

  await core.writeTreeConfigFile(fixture.configFilePath, {
    version: 1,
    tree: [{ kind: "terminal", id: "group", name: "Replacement" }],
  });
  await assert.rejects(fixture.controller.setGroupAttention(fixture.groupTreeEntry, true), /no longer a group/);
  assert.deepEqual((await core.loadTreeStateFile(fixture.configFilePath)).nodes, {});
});

async function createFixture(testContext, initialTreeConfig) {
  const workspaceDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-create-terminal-"));

  testContext.after(() => fs.rm(workspaceDirPath, { recursive: true, force: true }));

  const configFilePath = path.join(workspaceDirPath, "tree.json");
  const treeConfig = initialTreeConfig ?? core.addTreeGroup(core.createEmptyTreeConfig(), {
    id: "group",
    name: "Project",
    env: { EXAMPLE: "inherited" },
    metadata: { description: "Project terminals" },
  });

  await core.writeTreeConfigFile(configFilePath, treeConfig);

  const calls = [];
  const terminalHost = {
    createSession: async (terminalLaunchRequest) => {
      calls.push("launch");

      return { id: "session", nodeId: terminalLaunchRequest.nodeId };
    },
    revealSession: () => { calls.push("focus"); },
    closeSession() {},
    updateActivity() {},
    dispose() {},
  };
  const resolvedTreeConfig = core.resolveTreeConfig(treeConfig, workspaceDirPath);
  const treeTYEngine = new core.TreeTYEngine(resolvedTreeConfig, terminalHost);

  testContext.after(() => treeTYEngine.dispose());

  const workspaceModel = {
    kind: "configured",
    id: "workspace",
    name: "Workspace",
    configFileUri: createFileUri(configFilePath),
    stateFileUri: createFileUri(core.getTreeStateFilePath(configFilePath)),
    workspaceDirUri: createFileUri(workspaceDirPath),
    treeConfig,
    treeState: { version: 1, nodes: {} },
    resolvedTreeConfig,
    treeTYEngine,
    vscodeTerminalHost: terminalHost,
  };
  const vscode = {
    workspace: {
      fs: {
        readFile: (uri) => fs.readFile(uri.fsPath),
        stat: (uri) => fs.stat(uri.fsPath),
      },
      getConfiguration: () => ({ get: (_name, defaultValue) => defaultValue }),
    },
    window: { showInputBox: async () => " Shell " },
  };
  const controllerModule = new module.Module(path.join(testDirPath, "controller-fixture.cjs"));
  const require = module.createRequire(import.meta.url);

  controllerModule.require = (name) => name === "vscode" ? vscode : require(name);
  controllerModule._compile(controllerCode, path.join(testDirPath, "controller-fixture.cjs"));

  // Exercise the controller's commands and reconciliation without native watchers.
  const controller = Object.create(controllerModule.exports.TreeTYController.prototype);

  controller.workspaceModels = [workspaceModel];
  controller.workspaceReloadPromise = Promise.resolve();
  controller.workspaceModelChangeEmitter = { fire: () => { calls.push("refresh"); } };
  controller.revealNode = async () => { calls.push("reveal"); };

  return {
    controller,
    workspaceModel,
    terminalHost,
    vscode,
    calls,
    configFilePath,
    groupTreeEntry: { kind: "node", workspaceModel, treeNode: resolvedTreeConfig.tree[0] },
  };
}

function createFileUri(filePath) {
  return { fsPath: filePath, toString: () => url.pathToFileURL(filePath).toString() };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((promiseResolve) => { resolve = promiseResolve; });

  return { promise, resolve };
}
