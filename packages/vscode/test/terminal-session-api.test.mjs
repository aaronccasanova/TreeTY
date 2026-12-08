import * as assert from "node:assert/strict";
import * as module from "node:module";
import * as path from "node:path";
import * as nodeTest from "node:test";
import * as url from "node:url";

import { buildSync } from "esbuild";

const testDirPath = path.dirname(url.fileURLToPath(import.meta.url));
const controllerCode = buildSync({
  stdin: {
    contents: [
      'export { TreeTYController } from "./controller";',
      'export { TerminalRecoveryError } from "./vscode-terminal-host";',
      'export { TerminalLinkManager } from "./terminal-links";',
    ].join("\n"),
    resolveDir: path.join(testDirPath, "../src"),
    sourcefile: "terminal-session-api-fixture.ts",
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode", "@treety/core"],
  write: false,
}).outputFiles[0].text;

nodeTest.test("ensuring a session returns its verified identity without interactive open side effects", async () => {
  const fixture = createFixture();
  const terminalIdentity = await fixture.controller.ensureTerminalSession(fixture.target);

  assert.deepEqual(terminalIdentity, fixture.identity);
  assert.deepEqual(fixture.ensuredNodeIds, ["shell"]);
  assert.ok(fixture.terminalTargets.length > 0);
  assert.ok(fixture.terminalTargets.every(target => target.sessionId === "session"));
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session normalizes the configuration path before verifying ownership", async () => {
  const fixture = createFixture();
  const terminalIdentity = await fixture.controller.ensureTerminalSession({
    configFile: path.join(testDirPath, "workspace/.treety") + "/./tree.json",
    nodeId: "shell",
  });

  assert.deepEqual(terminalIdentity, fixture.identity);
  assert.ok(fixture.terminalTargets.every(target => target.configFile === fixture.identity.configFile));
});

nodeTest.test("ensuring a session rejects malformed, missing, group, and ambiguous targets before launch", async () => {
  const fixture = createFixture();
  const invalidTargets = [
    undefined,
    null,
    "shell",
    {},
    { nodeId: "shell" },
    { configFile: "tree.json", nodeId: "shell" },
    { ...fixture.target, nodeId: "" },
    { ...fixture.target, nodeId: 1 },
    { ...fixture.target, sessionId: "session" },
    { ...fixture.target, sessionId: undefined },
    { ...fixture.target, nodeId: "missing" },
    { ...fixture.target, nodeId: "group" },
  ];

  for (const target of invalidTargets) {
    await assert.rejects(fixture.controller.ensureTerminalSession(target));
  }

  fixture.controller.workspaceModels.push({ ...fixture.workspaceModel, id: "duplicate" });

  await assert.rejects(fixture.controller.ensureTerminalSession(fixture.target), /ambiguous/i);
  assert.deepEqual(fixture.ensuredNodeIds, []);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session snapshots the leaf target before waiting for workspace reconciliation", async () => {
  const fixture = createFixture();
  const workspaceReload = createDeferred();
  const target = { ...fixture.target };

  fixture.controller.workspaceReloadPromise = workspaceReload.promise;

  const terminalIdentity = fixture.controller.ensureTerminalSession(target);

  target.configFile = "/other/tree.json";
  target.nodeId = "replacement";
  workspaceReload.resolve();

  assert.deepEqual(await terminalIdentity, fixture.identity);
  assert.deepEqual(fixture.ensuredNodeIds, ["shell"]);
});

nodeTest.test("ensuring a session reports launch cancellation without identity or UI", async () => {
  const fixture = createFixture();

  fixture.workspaceModel.treeTYEngine.ensureTerminalSession = async () => undefined;

  assert.equal(await fixture.controller.ensureTerminalSession(fixture.target), undefined);
  assert.deepEqual(fixture.terminalTargets, []);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session preserves unresolved and conflicting recovery errors without offering to forget", async () => {
  for (const canForget of [true, false]) {
    const fixture = createFixture();
    const recoveryError = new fixture.TerminalRecoveryError("Unresolved previous session", canForget);

    fixture.workspaceModel.treeTYEngine.ensureTerminalSession = async () => { throw recoveryError; };

    await assert.rejects(fixture.controller.ensureTerminalSession(fixture.target), error => error === recoveryError);
    assert.deepEqual(fixture.uiCalls, []);
    assert.deepEqual(fixture.terminalTargets, []);
  }
});

nodeTest.test("ensuring a session does not replace a lost exact run with the node's newer run", async () => {
  const fixture = createFixture();

  fixture.liveIdentity = { ...fixture.identity, sessionId: "replacement" };

  assert.equal(await fixture.controller.ensureTerminalSession(fixture.target), undefined);
  assert.deepEqual(fixture.ensuredNodeIds, ["shell"]);
  assert.ok(fixture.terminalTargets.length > 0);
  assert.ok(fixture.terminalTargets.every(target => target.sessionId === "session"));
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session does not use an unrelated host to verify the returned session ID", async () => {
  const fixture = createFixture();
  const replacementFixture = createFixture();

  fixture.workspaceModel.treeTYEngine.ensureTerminalSession = async () => {
    fixture.controller.workspaceModels = [replacementFixture.workspaceModel];

    return fixture.identity.sessionId;
  };

  assert.equal(await fixture.controller.ensureTerminalSession(fixture.target), undefined);
  assert.deepEqual(replacementFixture.terminalTargets, []);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session waits for workspace reconciliation and stops after disposal", async () => {
  const fixture = createFixture();
  const workspaceReload = createDeferred();

  fixture.controller.workspaceReloadPromise = workspaceReload.promise;

  const terminalIdentity = fixture.controller.ensureTerminalSession(fixture.target);

  await Promise.resolve();
  assert.deepEqual(fixture.ensuredNodeIds, []);
  fixture.controller.disposed = true;
  workspaceReload.resolve();

  assert.equal(await terminalIdentity, undefined);
  assert.deepEqual(fixture.ensuredNodeIds, []);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("ensuring a session returns no identity when deactivated during launch", async () => {
  const fixture = createFixture();

  fixture.workspaceModel.treeTYEngine.ensureTerminalSession = async () => {
    fixture.controller.disposed = true;

    return fixture.identity.sessionId;
  };

  assert.equal(await fixture.controller.ensureTerminalSession(fixture.target), undefined);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a terminal link retains the routed URI and verifies the exact run without UI", async () => {
  const fixture = createFixture();

  assert.equal(await fixture.controller.getTerminalLink(fixture.identity), fixture.externalUri);
  assert.equal(fixture.externalUris.length, 1);

  const externalUri = fixture.externalUris[0];
  const query = new URLSearchParams(externalUri.query);

  assert.equal(externalUri.scheme, "vscode");
  assert.equal(externalUri.authority, "treety.treety");
  assert.equal(externalUri.path, "/open");
  assert.equal(query.get("configUri"), fixture.workspaceModel.configFileUri.toString());
  assert.equal(query.get("nodeId"), fixture.identity.nodeId);
  assert.equal(query.get("sessionId"), fixture.identity.sessionId);
  assert.ok(fixture.terminalTargets.length >= 2);
  assert.ok(fixture.terminalTargets.every(target => target.sessionId === fixture.identity.sessionId));
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a terminal link requires all identity fields at runtime", async () => {
  const fixture = createFixture();
  const invalidIdentities = [
    undefined,
    null,
    {},
    fixture.target,
    { ...fixture.identity, configFile: undefined },
    { ...fixture.identity, configFile: "tree.json" },
    { ...fixture.identity, nodeId: "" },
    { ...fixture.identity, sessionId: undefined },
    { ...fixture.identity, sessionId: "" },
    { ...fixture.identity, sessionId: " " },
    { ...fixture.identity, sessionId: 1 },
  ];

  for (const identity of invalidIdentities) {
    await assert.rejects(fixture.controller.getTerminalLink(identity));
  }

  assert.deepEqual(fixture.externalUris, []);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a link never substitutes a newer session for a stale identity", async () => {
  const fixture = createFixture();

  fixture.liveIdentity = { ...fixture.identity, sessionId: "replacement" };

  assert.equal(await fixture.controller.getTerminalLink(fixture.identity), undefined);
  assert.deepEqual(fixture.externalUris, []);
  assert.ok(fixture.terminalTargets.every(target => target.sessionId === "session"));
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a link returns nothing if its terminal exits while the external URI is resolving", async () => {
  const fixture = createFixture();
  const externalUri = createDeferred();
  const externalUriStarted = createDeferred();

  fixture.resolveExternalUri = async () => {
    externalUriStarted.resolve();

    return externalUri.promise;
  };

  const terminalLink = fixture.controller.getTerminalLink(fixture.identity);

  await externalUriStarted.promise;
  fixture.liveIdentity = { ...fixture.identity, sessionId: "replacement" };
  externalUri.resolve(fixture.externalUri);

  assert.equal(await terminalLink, undefined);
  assert.ok(fixture.terminalTargets.length >= 2);
  assert.ok(fixture.terminalTargets.every(target => target.sessionId === "session"));
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a link retains the original identity when caller-owned input changes during routing", async () => {
  const fixture = createFixture();
  const identity = { ...fixture.identity };

  fixture.resolveExternalUri = async () => {
    identity.configFile = "/other/tree.json";
    identity.nodeId = "replacement";
    identity.sessionId = "replacement";

    return fixture.externalUri;
  };

  assert.equal(await fixture.controller.getTerminalLink(identity), fixture.externalUri);
  assert.ok(fixture.terminalTargets.length >= 2);
  assert.ok(fixture.terminalTargets.every(target => target.configFile === fixture.identity.configFile &&
    target.nodeId === fixture.identity.nodeId && target.sessionId === fixture.identity.sessionId));
});

nodeTest.test("getting a link rejects a changed native terminal handle even if identity fields match", async () => {
  const fixture = createFixture();

  fixture.resolveExternalUri = async () => {
    fixture.liveTerminal = {};

    return fixture.externalUri;
  };

  assert.equal(await fixture.controller.getTerminalLink(fixture.identity), undefined);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a link returns nothing when deactivated during external URI resolution", async () => {
  const fixture = createFixture();

  fixture.resolveExternalUri = async () => {
    fixture.controller.disposed = true;

    return fixture.externalUri;
  };

  assert.equal(await fixture.controller.getTerminalLink(fixture.identity), undefined);
  assert.deepEqual(fixture.uiCalls, []);
});

nodeTest.test("getting a link preserves local desktop support restrictions and routing failures", async () => {
  const fixture = createFixture();
  const routingError = new Error("External URI routing failed");

  fixture.resolveExternalUri = async () => { throw routingError; };

  await assert.rejects(fixture.controller.getTerminalLink(fixture.identity), error => error === routingError);

  fixture.terminalLinkOptions.remoteName = "ssh-remote";

  await assert.rejects(fixture.controller.getTerminalLink(fixture.identity), /local desktop VS Code window/);
  assert.equal(fixture.externalUris.length, 1);
  assert.deepEqual(fixture.uiCalls, []);
});

function createFixture() {
  const fixture = {
    uiCalls: [],
    ensuredNodeIds: [],
    terminalTargets: [],
    externalUris: [],
    externalUri: "vscode://treety.treety/open?opaque-platform-routing=retained",
  };
  const configFilePath = path.join(testDirPath, "workspace/.treety/tree.json");
  const identity = { configFile: configFilePath, nodeId: "shell", sessionId: "session" };
  const terminal = { show: () => fixture.uiCalls.push("reveal terminal") };
  const vscode = {
    Uri: {
      file: filePath => ({ fsPath: filePath, toString: () => url.pathToFileURL(filePath).toString() }),
    },
    env: { clipboard: { writeText: async () => fixture.uiCalls.push("clipboard") } },
    window: {
      terminals: [terminal],
      showWarningMessage: async () => fixture.uiCalls.push("warning"),
      showInformationMessage: async () => fixture.uiCalls.push("information"),
      setStatusBarMessage: () => fixture.uiCalls.push("status bar"),
    },
    workspace: {},
  };
  const controllerFilePath = path.join(testDirPath, "terminal-session-api-fixture.cjs");
  const controllerModule = new module.Module(controllerFilePath);
  const require = module.createRequire(import.meta.url);

  controllerModule.require = name => name === "vscode" ? vscode : require(name);
  controllerModule._compile(controllerCode, controllerFilePath);

  const workspaceModel = {
    kind: "configured",
    id: "workspace",
    configFileUri: vscode.Uri.file(configFilePath),
    resolvedTreeConfig: {
      tree: [
        { kind: "terminal", id: "shell", name: "Shell" },
        { kind: "group", id: "group", name: "Group", children: [] },
      ],
    },
    treeTYEngine: {
      async ensureTerminalSession(nodeId) {
        fixture.ensuredNodeIds.push(nodeId);

        return identity.sessionId;
      },
      async openTerminal() { fixture.uiCalls.push("open"); },
      getTerminalSessionState() { return { hostSessionId: fixture.liveIdentity?.sessionId }; },
    },
    vscodeTerminalHost: {
      async getTerminal(target) {
        fixture.terminalTargets.push(target);

        if (target.configFile !== fixture.liveIdentity?.configFile ||
          target.nodeId !== fixture.liveIdentity?.nodeId ||
          target.sessionId !== fixture.liveIdentity?.sessionId) return undefined;

        return fixture.liveTerminal;
      },
      async getTerminalIdentity(candidateTerminal) {
        return candidateTerminal === terminal ? fixture.liveIdentity : undefined;
      },
      allowNextSessionCreation() { fixture.uiCalls.push("allow creation"); },
      revokeSessionCreation() { fixture.uiCalls.push("revoke creation"); },
    },
  };
  const controller = Object.create(controllerModule.exports.TreeTYController.prototype);

  fixture.resolveExternalUri = async () => fixture.externalUri;
  fixture.terminalLinkOptions = {
    extensionId: "TreeTY.treety",
    uriScheme: "vscode",
    async resolveExternalUri(externalUri) {
      fixture.externalUris.push(externalUri);

      return fixture.resolveExternalUri(externalUri);
    },
  };
  controller.workspaceModels = [workspaceModel];
  controller.workspaceReloadPromise = Promise.resolve();
  controller.disposed = false;
  controller.terminalLinks = new controllerModule.exports.TerminalLinkManager(fixture.terminalLinkOptions);
  controller.setTerminalAttention = async () => fixture.uiCalls.push("attention");
  controller.syncExplorerDirectory = async () => fixture.uiCalls.push("Explorer sync");
  controller.revealNode = async () => fixture.uiCalls.push("reveal node");

  return Object.assign(fixture, {
    controller,
    workspaceModel,
    terminal,
    liveTerminal: terminal,
    identity,
    liveIdentity: identity,
    target: { configFile: configFilePath, nodeId: "shell" },
    TerminalRecoveryError: controllerModule.exports.TerminalRecoveryError,
  });
}

function createDeferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });

  return { promise, resolve };
}
