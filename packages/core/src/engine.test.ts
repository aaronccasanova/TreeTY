import * as assert from "node:assert/strict";
import * as test from "node:test";

import {
  Disposable,
  HostedTerminalSession,
  ResolvedTreeConfig,
  TerminalHost,
  TerminalHostEvent,
  TerminalHostEventListener,
  TerminalLaunchRequest,
  TreeTYEngine,
} from "./index";

class FakeTerminalHost implements TerminalHost {
  public readonly terminalLaunchRequests: TerminalLaunchRequest[] = [];

  public readonly revealedSessionIds: string[] = [];

  public readonly closedSessionIds: string[] = [];

  public hostedTerminalSessions: HostedTerminalSession[] = [];

  private readonly terminalHostEventListeners = new Set<TerminalHostEventListener>();

  public async getSessions(): Promise<HostedTerminalSession[]> {
    return this.hostedTerminalSessions;
  }

  public async createSession(
    terminalLaunchRequest: TerminalLaunchRequest,
  ): Promise<HostedTerminalSession> {
    this.terminalLaunchRequests.push(terminalLaunchRequest);

    const hostedTerminalSession = {
      id: `session-${this.terminalLaunchRequests.length}`,
      nodeId: terminalLaunchRequest.nodeId,
    };

    this.hostedTerminalSessions.push(hostedTerminalSession);

    return hostedTerminalSession;
  }

  public revealSession(hostSessionId: string): void {
    this.revealedSessionIds.push(hostSessionId);
  }

  public closeSession(hostSessionId: string): void {
    this.closedSessionIds.push(hostSessionId);
  }

  public subscribe(
    terminalHostEventListener: TerminalHostEventListener,
  ): Disposable {
    this.terminalHostEventListeners.add(terminalHostEventListener);

    return {
      dispose: () => {
        this.terminalHostEventListeners.delete(terminalHostEventListener);
      },
    };
  }

  public emitHostEvent(terminalHostEvent: TerminalHostEvent): void {
    for (const terminalHostEventListener of this.terminalHostEventListeners) {
      terminalHostEventListener(terminalHostEvent);
    }
  }

  public dispose(): void {
    this.terminalHostEventListeners.clear();
  }
}

const resolvedTreeConfig: ResolvedTreeConfig = {
  version: 1,
  workspaceDirPath: "/workspace",
  tree: [
    {
      kind: "terminal",
      id: "shell",
      name: "Shell",
      cwd: "/workspace",
      env: {},
      needsAttention: false,
      restartPolicy: "manual",
    },
    {
      kind: "terminal",
      id: "worker",
      name: "Worker",
      cwd: "/workspace",
      env: {},
      metadata: {
        owner: "platform",
      },
      needsAttention: false,
      restartPolicy: "onOpen",
      command: {
        executable: "pnpm",
        args: ["run", "worker"],
      },
    },
  ],
};

test.test("reattaches restored sessions and reveals them without duplication", async () => {
  const terminalHost = new FakeTerminalHost();

  terminalHost.hostedTerminalSessions = [
    {
      id: "restored-shell",
      nodeId: "shell",
    },
  ];

  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();
  assert.equal(await treeTYEngine.openTerminal("shell"), true);

  assert.equal(terminalHost.terminalLaunchRequests.length, 1);
  assert.equal(terminalHost.terminalLaunchRequests[0]?.nodeId, "worker");
  assert.deepEqual(terminalHost.terminalLaunchRequests[0]?.metadata, {
    owner: "platform",
  });
  assert.deepEqual(terminalHost.revealedSessionIds, ["restored-shell"]);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "idle");
  assert.equal(treeTYEngine.getTerminalSessionState("worker").status, "running");
});

test.test("quiet ensure creates a session and reuses its exact identity without revealing", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  assert.equal(await treeTYEngine.ensureTerminalSession("shell"), "session-1");
  assert.equal(await treeTYEngine.ensureTerminalSession("shell"), "session-1");
  assert.equal(terminalHost.terminalLaunchRequests.length, 1);
  assert.equal(terminalHost.terminalLaunchRequests[0]?.background, true);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "idle");

  assert.equal(await treeTYEngine.openTerminal("shell"), true);
  assert.equal(terminalHost.terminalLaunchRequests.length, 1);
  assert.deepEqual(terminalHost.revealedSessionIds, ["session-1"]);
});

test.test("open, restart, and automatic startup preserve default host presentation", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();

  assert.deepEqual(terminalHost.revealedSessionIds, []);
  assert.equal(await treeTYEngine.openTerminal("shell"), true);
  assert.equal(await treeTYEngine.restartTerminal("shell"), true);
  assert.deepEqual(
    terminalHost.terminalLaunchRequests.map((terminalLaunchRequest) => terminalLaunchRequest.nodeId),
    ["worker", "shell", "shell"],
  );

  for (const terminalLaunchRequest of terminalHost.terminalLaunchRequests) {
    assert.equal(Object.hasOwn(terminalLaunchRequest, "background"), false);
  }

  assert.deepEqual(terminalHost.revealedSessionIds, ["session-2", "session-3"]);
});

test.test("quiet ensure reuses a restored session without changing its activity", async () => {
  const terminalHost = new FakeTerminalHost();

  terminalHost.hostedTerminalSessions = [
    { id: "restored-shell", nodeId: "shell" },
  ];

  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  terminalHost.emitHostEvent({
    type: "started",
    sessionId: "restored-shell",
    nodeId: "shell",
  });

  const terminalSessionState = treeTYEngine.getTerminalSessionState("shell");

  assert.equal(await treeTYEngine.ensureTerminalSession("shell"), "restored-shell");
  assert.deepEqual(treeTYEngine.getTerminalSessionState("shell"), terminalSessionState);
  assert.deepEqual(terminalHost.terminalLaunchRequests, []);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
});

test.test("quiet ensure and ordinary open share an in-flight launch without adding a reveal", async () => {
  for (const commandNames of [
    ["ensureTerminalSession", "ensureTerminalSession"],
    ["ensureTerminalSession", "openTerminal"],
    ["openTerminal", "ensureTerminalSession"],
  ] as const) {
    let finishCreation: (() => void) | undefined;
    const creationReady = new Promise<void>((resolve) => {
      finishCreation = resolve;
    });
    let creationCount = 0;

    class DeferredTerminalHost extends FakeTerminalHost {
      public override async createSession(
        terminalLaunchRequest: TerminalLaunchRequest,
      ): Promise<HostedTerminalSession> {
        creationCount += 1;

        await creationReady;

        return await super.createSession(terminalLaunchRequest);
      }
    }

    const terminalHost = new DeferredTerminalHost();
    const treeTYEngine = new TreeTYEngine({
      ...resolvedTreeConfig,
      tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
    }, terminalHost);

    await treeTYEngine.start();

    const terminalCommands = commandNames.map((commandName) =>
      treeTYEngine[commandName]("shell"),
    );

    await Promise.resolve();

    assert.equal(creationCount, 1);
    assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "starting");
    assert.deepEqual(terminalHost.revealedSessionIds, []);

    finishCreation?.();

    assert.deepEqual(
      await Promise.all(terminalCommands),
      commandNames.map((commandName) =>
        commandName === "ensureTerminalSession" ? "session-1" : true,
      ),
    );
    assert.equal(terminalHost.terminalLaunchRequests.length, 1);
    assert.equal(
      terminalHost.terminalLaunchRequests[0]?.background,
      commandNames[0] === "ensureTerminalSession" ? true : undefined,
    );
    assert.deepEqual(
      terminalHost.revealedSessionIds,
      commandNames.filter((commandName) => commandName === "openTerminal").map(() => "session-1"),
    );
  }
});

test.test("quiet ensure propagates uncertain ownership without a fallback launch", async () => {
  let creationCount = 0;

  class UncertainTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      creationCount += 1;

      if (creationCount === 1) throw new Error("session ownership is uncertain");

      return await super.createSession(terminalLaunchRequest);
    }
  }

  const terminalHost = new UncertainTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  await assert.rejects(Promise.all([
    treeTYEngine.ensureTerminalSession("shell"),
    treeTYEngine.ensureTerminalSession("shell"),
  ]), /session ownership is uncertain/);

  assert.equal(creationCount, 1);
  assert.deepEqual(terminalHost.terminalLaunchRequests, []);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "failed");
  assert.equal(await treeTYEngine.ensureTerminalSession("shell"), "session-1");
  assert.equal(creationCount, 2);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
});

test.test("quiet ensure rejects unknown terminal nodes without launching", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine({ ...resolvedTreeConfig, tree: [] }, terminalHost);

  await treeTYEngine.start();

  await assert.rejects(treeTYEngine.ensureTerminalSession("unknown"), /does not exist/);
  assert.deepEqual(terminalHost.terminalLaunchRequests, []);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
});

test.test("adopts sessions discovered after startup and reveals them without launching", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.map((treeNode) => ({
      ...treeNode,
      restartPolicy: "manual",
    })),
  }, terminalHost);

  await treeTYEngine.start();

  const changedNodeIds: string[] = [];

  treeTYEngine.subscribe((terminalSessionState) => {
    changedNodeIds.push(terminalSessionState.nodeId);
  });

  for (const nodeId of ["shell", "worker"]) {
    terminalHost.emitHostEvent({
      type: "recovered",
      sessionId: `restored-${nodeId}`,
      nodeId,
    });

    await treeTYEngine.openTerminal(nodeId);
  }

  assert.deepEqual(changedNodeIds, ["shell", "worker"]);
  assert.deepEqual(terminalHost.terminalLaunchRequests, []);
  assert.deepEqual(terminalHost.revealedSessionIds, ["restored-shell", "restored-worker"]);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "idle");
  assert.equal(treeTYEngine.getTerminalSessionState("worker").status, "running");
});

test.test("recovery does not replace an existing session or reset its activity", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();
  await treeTYEngine.openTerminal("shell");

  terminalHost.emitHostEvent({
    type: "started",
    sessionId: "session-2",
    nodeId: "shell",
  });

  const terminalSessionState = treeTYEngine.getTerminalSessionState("shell");
  const changedNodeIds: string[] = [];

  treeTYEngine.subscribe((nextTerminalSessionState) => {
    changedNodeIds.push(nextTerminalSessionState.nodeId);
  });

  for (const sessionId of ["another-shell", "session-2"]) {
    terminalHost.emitHostEvent({
      type: "recovered",
      sessionId,
      nodeId: "shell",
    });
  }

  assert.deepEqual(treeTYEngine.getTerminalSessionState("shell"), terminalSessionState);
  assert.deepEqual(changedNodeIds, []);
  assert.deepEqual(terminalHost.closedSessionIds, []);
});

test.test("recovery does not overwrite a pending terminal launch", async () => {
  let finishCreation: (() => void) | undefined;
  const creationReady = new Promise<void>((resolve) => {
    finishCreation = resolve;
  });

  class DeferredTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      await creationReady;

      return await super.createSession(terminalLaunchRequest);
    }
  }

  const terminalHost = new DeferredTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  const terminalOpen = treeTYEngine.openTerminal("shell");

  await Promise.resolve();

  terminalHost.emitHostEvent({
    type: "recovered",
    sessionId: "restored-shell",
    nodeId: "shell",
  });

  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "starting");
  assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, undefined);

  finishCreation?.();
  await terminalOpen;

  assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, "session-1");
  assert.deepEqual(terminalHost.revealedSessionIds, ["session-1"]);
  assert.deepEqual(terminalHost.closedSessionIds, []);
});

test.test("ignores recovered sessions for unknown nodes", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();

  const changedNodeIds: string[] = [];

  treeTYEngine.subscribe((terminalSessionState) => {
    changedNodeIds.push(terminalSessionState.nodeId);
  });

  terminalHost.emitHostEvent({
    type: "recovered",
    sessionId: "restored-unknown",
    nodeId: "unknown",
  });

  assert.deepEqual(changedNodeIds, []);
  assert.deepEqual(terminalHost.closedSessionIds, []);
  assert.throws(() => treeTYEngine.getTerminalSessionState("unknown"), /does not exist/);
});

test.test("marks non-zero terminal exits as failed", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();
  await treeTYEngine.openTerminal("shell");

  terminalHost.emitHostEvent({
    type: "closed",
    sessionId: "session-2",
    nodeId: "shell",
    exitCode: 1,
  });

  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "failed");
  assert.equal(treeTYEngine.getTerminalSessionState("shell").exitCode, 1);
});

test.test("ignores a late close event from a replaced session", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();
  await treeTYEngine.openTerminal("shell");
  await treeTYEngine.restartTerminal("shell");

  terminalHost.emitHostEvent({
    type: "closed",
    sessionId: "session-2",
    nodeId: "shell",
  });

  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "idle");
  assert.equal(
    treeTYEngine.getTerminalSessionState("shell").hostSessionId,
    "session-3",
  );
});

test.test("reconciles node changes without replacing live sessions", async () => {
  const terminalHost = new FakeTerminalHost();
  const initialResolvedTreeConfig: ResolvedTreeConfig = {
    version: 1,
    workspaceDirPath: "/workspace",
    tree: [
      {
        kind: "terminal",
        id: "shell",
        name: "Shell",
        cwd: "/workspace",
        env: {},
        needsAttention: false,
        restartPolicy: "manual",
      },
    ],
  };
  const treeTYEngine = new TreeTYEngine(
    initialResolvedTreeConfig,
    terminalHost,
  );

  await treeTYEngine.start();
  await treeTYEngine.openTerminal("shell");

  const shellSessionId =
    treeTYEngine.getTerminalSessionState("shell").hostSessionId;
  const reconciledTreeConfig: ResolvedTreeConfig = {
    ...initialResolvedTreeConfig,
    tree: [
      {
        ...initialResolvedTreeConfig.tree[0]!,
        name: "Renamed shell",
      },
      {
        kind: "terminal",
        id: "worker",
        name: "Worker",
        cwd: "/workspace/worker",
        env: {},
        needsAttention: false,
        restartPolicy: "onOpen",
      },
    ],
  };

  await treeTYEngine.reconcile(reconciledTreeConfig);

  assert.equal(
    treeTYEngine.getTerminalSessionState("shell").hostSessionId,
    shellSessionId,
  );
  assert.equal(terminalHost.closedSessionIds.length, 0);
  assert.equal(terminalHost.terminalLaunchRequests.at(-1)?.nodeId, "worker");
  assert.equal(terminalHost.terminalLaunchRequests.at(-1)?.background, undefined);

  const workerSessionId =
    treeTYEngine.getTerminalSessionState("worker").hostSessionId;

  await treeTYEngine.reconcile({
    ...reconciledTreeConfig,
    tree: [reconciledTreeConfig.tree[0]!],
  });

  assert.deepEqual(terminalHost.closedSessionIds, [workerSessionId]);
  assert.equal(
    treeTYEngine.getTerminalSessionState("shell").hostSessionId,
    shellSessionId,
  );
});

for (const terminalStatus of ["stopped", "failed", "running"] as const) {
  test.test(`removing a sibling preserves an unchanged ${terminalStatus} onOpen terminal`, async () => {
    const terminalHost = new FakeTerminalHost();
    const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

    await treeTYEngine.start();
    await treeTYEngine.openTerminal("shell");

    const workerSessionId =
      treeTYEngine.getTerminalSessionState("worker").hostSessionId;
    const shellSessionId =
      treeTYEngine.getTerminalSessionState("shell").hostSessionId;

    assert.ok(workerSessionId);
    assert.ok(shellSessionId);

    if (terminalStatus !== "running") {
      terminalHost.emitHostEvent({
        type: "closed",
        nodeId: "worker",
        sessionId: workerSessionId,
        exitCode: terminalStatus === "failed" ? 1 : 0,
      });
    }

    const terminalSessionState = treeTYEngine.getTerminalSessionState("worker");
    const terminalLaunchRequests = [...terminalHost.terminalLaunchRequests];
    const reconciledTreeConfig: ResolvedTreeConfig = {
      ...resolvedTreeConfig,
      tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "worker"),
    };

    assert.equal(terminalSessionState.status, terminalStatus);

    await treeTYEngine.reconcile(reconciledTreeConfig);
    await treeTYEngine.reconcile(reconciledTreeConfig);

    assert.deepEqual(terminalHost.terminalLaunchRequests, terminalLaunchRequests);
    assert.deepEqual(terminalHost.closedSessionIds, [shellSessionId]);
    assert.deepEqual(terminalHost.revealedSessionIds, [shellSessionId]);
    assert.deepEqual(
      treeTYEngine.getTerminalSessionState("worker"),
      terminalSessionState,
    );
    assert.throws(
      () => treeTYEngine.getTerminalSessionState("shell"),
      /does not exist/,
    );
  });
}

test.test("definition edits preserve a stopped onOpen terminal until explicitly opened", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

  await treeTYEngine.start();

  const workerSessionId =
    treeTYEngine.getTerminalSessionState("worker").hostSessionId;

  assert.ok(workerSessionId);

  terminalHost.emitHostEvent({
    type: "closed",
    nodeId: "worker",
    sessionId: workerSessionId,
    exitCode: 0,
  });

  const terminalSessionState = treeTYEngine.getTerminalSessionState("worker");
  const terminalLaunchRequests = [...terminalHost.terminalLaunchRequests];
  const reconciledTreeConfig: ResolvedTreeConfig = {
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.map((treeNode) => {
      if (treeNode.id !== "worker") return treeNode;

      return {
        ...treeNode,
        name: "Renamed worker",
        cwd: "/workspace/updated",
        env: { MODE: "preview" },
        metadata: { owner: "preview" },
        command: { executable: "node", args: ["preview.js"] },
      };
    }),
  };

  await treeTYEngine.reconcile(reconciledTreeConfig);
  await treeTYEngine.reconcile(reconciledTreeConfig);

  assert.deepEqual(terminalHost.terminalLaunchRequests, terminalLaunchRequests);
  assert.deepEqual(terminalHost.closedSessionIds, []);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
  assert.deepEqual(
    treeTYEngine.getTerminalSessionState("worker"),
    terminalSessionState,
  );

  assert.equal(await treeTYEngine.openTerminal("worker"), true);
  assert.equal(terminalHost.terminalLaunchRequests.length, 2);
  assert.equal(terminalHost.terminalLaunchRequests.at(-1)?.name, "Renamed worker");
  assert.equal(terminalHost.terminalLaunchRequests.at(-1)?.cwd, "/workspace/updated");
  assert.deepEqual(terminalHost.terminalLaunchRequests.at(-1)?.env, { MODE: "preview" });
  assert.deepEqual(terminalHost.terminalLaunchRequests.at(-1)?.metadata, { owner: "preview" });
  assert.deepEqual(terminalHost.terminalLaunchRequests.at(-1)?.command, {
    executable: "node",
    args: ["preview.js"],
  });
});

for (const hasSession of [false, true]) {
  test.test(`changing a manual policy to onOpen ${hasSession ? "preserves its session" : "starts the terminal once"}`, async () => {
    const terminalHost = new FakeTerminalHost();
    const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

    await treeTYEngine.start();

    if (hasSession) await treeTYEngine.openTerminal("shell");

    const shellSessionId =
      treeTYEngine.getTerminalSessionState("shell").hostSessionId;
    const reconciledTreeConfig: ResolvedTreeConfig = {
      ...resolvedTreeConfig,
      tree: resolvedTreeConfig.tree.map((treeNode) => ({
        ...treeNode,
        restartPolicy: "onOpen",
      })),
    };

    await treeTYEngine.reconcile(reconciledTreeConfig);
    await treeTYEngine.reconcile(reconciledTreeConfig);

    assert.deepEqual(
      terminalHost.terminalLaunchRequests.map((terminalLaunchRequest) => terminalLaunchRequest.nodeId),
      ["worker", "shell"],
    );
    assert.deepEqual(terminalHost.closedSessionIds, []);
    assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "idle");

    if (hasSession) {
      assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, shellSessionId);
    }
  });
}

test.test("concurrent opens share one pending native terminal launch", async () => {
  let finishCreation: (() => void) | undefined;
  const creationReady = new Promise<void>((resolve) => {
    finishCreation = resolve;
  });
  let creationCount = 0;

  class DeferredTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      creationCount += 1;
      await creationReady;

      return await super.createSession(terminalLaunchRequest);
    }
  }

  const terminalHost = new DeferredTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  const firstOpen = treeTYEngine.openTerminal("shell");
  const secondOpen = treeTYEngine.openTerminal("shell");

  await Promise.resolve();

  assert.equal(creationCount, 1);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "starting");
  finishCreation?.();
  assert.deepEqual(await Promise.all([firstOpen, secondOpen]), [true, true]);

  assert.equal(terminalHost.terminalLaunchRequests.length, 1);
  assert.deepEqual(terminalHost.revealedSessionIds, ["session-1", "session-1"]);
});

test.test("failed concurrent creation releases the pending launch for retry", async () => {
  let creationCount = 0;

  class FailingTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      creationCount += 1;

      if (creationCount === 1) throw new Error("launch failed");

      return await super.createSession(terminalLaunchRequest);
    }
  }

  const terminalHost = new FailingTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();
  await assert.rejects(Promise.all([
    treeTYEngine.openTerminal("shell"),
    treeTYEngine.openTerminal("shell"),
  ]), /launch failed/);
  assert.equal(creationCount, 1);

  await treeTYEngine.openTerminal("shell");

  assert.equal(creationCount, 2);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, "session-1");
});

test.test("stop, removal, and disposal cancel terminal commands and close late sessions", async () => {
  for (const [commandName, cancellationAction] of [
    ["openTerminal", "stop"],
    ["openTerminal", "remove"],
    ["openTerminal", "dispose"],
    ["restartTerminal", "stop"],
    ["restartTerminal", "remove"],
    ["restartTerminal", "dispose"],
    ["ensureTerminalSession", "stop"],
    ["ensureTerminalSession", "remove"],
    ["ensureTerminalSession", "dispose"],
  ] as const) {
    let finishCreation: (() => void) | undefined;
    const creationReady = new Promise<void>((resolve) => {
      finishCreation = resolve;
    });
    let launchSignal: AbortSignal | undefined;

    class DeferredTerminalHost extends FakeTerminalHost {
      public override async createSession(
        terminalLaunchRequest: TerminalLaunchRequest,
      ): Promise<HostedTerminalSession> {
        launchSignal = terminalLaunchRequest.signal;
        await creationReady;

        // A host may not support cancellation. The engine must close its late session.
        return await super.createSession(terminalLaunchRequest);
      }
    }

    const terminalHost = new DeferredTerminalHost();
    const treeTYEngine = new TreeTYEngine({
      ...resolvedTreeConfig,
      tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
    }, terminalHost);

    await treeTYEngine.start();

    const terminalCommand = treeTYEngine[commandName]("shell");

    await Promise.resolve();

    if (cancellationAction === "stop") treeTYEngine.stopTerminal("shell");
    if (cancellationAction === "remove") {
      await treeTYEngine.reconcile({ ...resolvedTreeConfig, tree: [] });
    }
    if (cancellationAction === "dispose") treeTYEngine.dispose();

    assert.equal(launchSignal?.aborted, true);
    finishCreation?.();
    assert.equal(
      await terminalCommand,
      commandName === "ensureTerminalSession" ? undefined : false,
    );

    assert.deepEqual(terminalHost.closedSessionIds, ["session-1"]);
    assert.deepEqual(terminalHost.revealedSessionIds, []);

    if (cancellationAction === "stop") {
      assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "stopped");
    }
    if (cancellationAction === "remove") {
      assert.throws(() => treeTYEngine.getTerminalSessionState("shell"), /does not exist/);
    }
  }
});

test.test("cancelling a pending open never closes a pre-existing session recovered by the host", async () => {
  let finishRecovery: (() => void) | undefined;
  const recoveryReady = new Promise<void>((resolve) => { finishRecovery = resolve; });

  class RecoveringTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      await recoveryReady;

      return { id: "existing-session", nodeId: terminalLaunchRequest.nodeId, recovered: true };
    }
  }

  const terminalHost = new RecoveringTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  const terminalOpen = treeTYEngine.openTerminal("shell");
  const terminalSessionId = treeTYEngine.ensureTerminalSession("shell");

  await Promise.resolve();
  treeTYEngine.stopTerminal("shell");
  finishRecovery?.();
  assert.equal(await terminalOpen, false);
  assert.equal(await terminalSessionId, undefined);

  assert.deepEqual(terminalHost.closedSessionIds, []);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
  treeTYEngine.dispose();
});

test.test("restart replaces a pending generation without reattaching its late session", async () => {
  let finishFirstCreation: (() => void) | undefined;
  const firstCreationReady = new Promise<void>((resolve) => {
    finishFirstCreation = resolve;
  });
  let creationCount = 0;

  class DeferredTerminalHost extends FakeTerminalHost {
    public override async createSession(
      terminalLaunchRequest: TerminalLaunchRequest,
    ): Promise<HostedTerminalSession> {
      creationCount += 1;

      if (creationCount === 1) await firstCreationReady;

      return await super.createSession(terminalLaunchRequest);
    }
  }

  const terminalHost = new DeferredTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  const terminalOpen = treeTYEngine.openTerminal("shell");
  const terminalSessionId = treeTYEngine.ensureTerminalSession("shell");

  await Promise.resolve();
  assert.equal(await treeTYEngine.restartTerminal("shell"), true);
  finishFirstCreation?.();
  assert.equal(await terminalOpen, false);
  assert.equal(await terminalSessionId, undefined);

  assert.equal(creationCount, 2);
  assert.deepEqual(terminalHost.revealedSessionIds, ["session-1"]);
  assert.deepEqual(terminalHost.closedSessionIds, ["session-2"]);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, "session-1");
});

test.test("stop after native creation closes the session before pending launch reveals it", async () => {
  const terminalHost = new FakeTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  treeTYEngine.subscribe((terminalSessionState) => {
    if (terminalSessionState.status !== "idle") return;

    treeTYEngine.stopTerminal(terminalSessionState.nodeId);
  });

  assert.equal(await treeTYEngine.openTerminal("shell"), false);

  assert.deepEqual(terminalHost.closedSessionIds, ["session-1"]);
  assert.deepEqual(terminalHost.revealedSessionIds, []);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "stopped");
});


test.test("disposed engines report cancellation without revealing or replacing an existing session", async () => {
  for (const hasExistingSession of [false, true]) {
    const terminalHost = new FakeTerminalHost();
    const treeTYEngine = new TreeTYEngine({
      ...resolvedTreeConfig,
      tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
    }, terminalHost);

    await treeTYEngine.start();

    if (hasExistingSession) {
      assert.equal(await treeTYEngine.openTerminal("shell"), true);
    }

    treeTYEngine.dispose();

    assert.equal(await treeTYEngine.openTerminal("shell"), false);
    assert.equal(await treeTYEngine.restartTerminal("shell"), false);
    assert.equal(await treeTYEngine.ensureTerminalSession("shell"), undefined);
    assert.equal(terminalHost.terminalLaunchRequests.length, hasExistingSession ? 1 : 0);
    assert.deepEqual(terminalHost.revealedSessionIds, hasExistingSession ? ["session-1"] : []);
    assert.deepEqual(terminalHost.closedSessionIds, []);
  }
});

test.test("a completed open remains successful when its session exits while being revealed", async () => {
  class ExitingTerminalHost extends FakeTerminalHost {
    public override revealSession(hostSessionId: string): void {
      super.revealSession(hostSessionId);
      this.emitHostEvent({ type: "closed", nodeId: "shell", sessionId: hostSessionId, exitCode: 0 });
    }
  }

  const terminalHost = new ExitingTerminalHost();
  const treeTYEngine = new TreeTYEngine({
    ...resolvedTreeConfig,
    tree: resolvedTreeConfig.tree.filter((treeNode) => treeNode.id === "shell"),
  }, terminalHost);

  await treeTYEngine.start();

  assert.equal(await treeTYEngine.openTerminal("shell"), true);
  assert.deepEqual(terminalHost.revealedSessionIds, ["session-1"]);
  assert.equal(treeTYEngine.getTerminalSessionState("shell").status, "stopped");
  assert.equal(treeTYEngine.getTerminalSessionState("shell").hostSessionId, undefined);
});
