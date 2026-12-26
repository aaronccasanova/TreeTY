import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as test from "node:test";

import { resolveTreeConfig } from "./config";
import type { TreeState } from "./model";
import {
  clearTreeNodeSession,
  formatTreeStateContent,
  getTreeNodeActivity,
  getAffectedTreeNodeAttentionIds,
  getTreeNodeNeedsAttention,
  getTreeStateFilePath,
  loadTreeStateFile,
  parseTreeStateContent,
  registerTreeNodeSession,
  reportTreeNodeState,
  setTreeNodeAttention,
} from "./state";
import {
  addTreeGroup,
  addTreeTerminal,
  createEmptyTreeConfig,
  updateTreeNode,
} from "./tree-editor";
import { configureTreeNodeFile, getTreeNodeRevision, mutateTreeConfigFile, writeTreeConfigFile } from "./tree-storage";

test.test("parses and formats only non-default attention state", () => {
  const treeState = parseTreeStateContent(`{
    "version": 1,
    "nodes": {
      "ready": { "needsAttention": true },
      "idle": { "needsAttention": false }
    }
  }`);

  assert.deepEqual(treeState, {
    version: 1,
    nodes: {
      ready: { needsAttention: true },
    },
  });
  assert.equal(
    formatTreeStateContent(treeState),
    '{\n  "version": 1,\n  "nodes": {\n    "ready": {\n      "needsAttention": true\n    }\n  }\n}\n',
  );
});

test.test("derives collision-free default and custom state paths", () => {
  assert.equal(
    getTreeStateFilePath("/workspace/.treety/tree.json"),
    "/workspace/.treety/state.json",
  );
  assert.equal(
    getTreeStateFilePath("/workspace/config/review.json"),
    "/workspace/config/review.state.json",
  );
});

test.test("propagates terminal attention through ancestor groups", () => {
  assert.equal(
    getTreeNodeNeedsAttention({
      kind: "group",
      id: "group",
      name: "Group",
      cwd: "/workspace",
      env: {},
      restartPolicy: "manual",
      children: [
        {
          kind: "terminal",
          id: "shell",
          name: "Shell",
          cwd: "/workspace",
          env: {},
          needsAttention: true,
          restartPolicy: "manual",
          parentId: "group",
        },
      ],
    }),
    true,
  );
});

test.test("targets attention changes at terminals and ancestor groups", () => {
  const treeConfigWithOuterGroup = addTreeGroup(createEmptyTreeConfig(), {
    id: "outer",
    name: "Outer",
  });
  const treeConfigWithInnerGroup = addTreeGroup(treeConfigWithOuterGroup, {
    id: "inner",
    name: "Inner",
    parentId: "outer",
  });
  const treeConfig = addTreeTerminal(treeConfigWithInnerGroup, {
    id: "shell",
    name: "Shell",
    parentId: "inner",
  });
  const previousTreeState: TreeState = { version: 1, nodes: {} };
  const treeState: TreeState = {
    version: 1,
    nodes: {
      shell: { needsAttention: true },
      missing: { needsAttention: true },
    },
  };
  const resolvedTreeConfig = resolveTreeConfig(
    treeConfig,
    "/workspace",
    treeState,
  );

  assert.deepEqual(
    getAffectedTreeNodeAttentionIds(
      resolvedTreeConfig.tree,
      previousTreeState,
      treeState,
    ),
    ["shell", "inner", "outer"],
  );
  assert.deepEqual(
    getAffectedTreeNodeAttentionIds(
      resolvedTreeConfig.tree,
      treeState,
      treeState,
    ),
    [],
  );
});

test.test("mutates attention idempotently and prunes stale nodes", async () => {
  const temporaryDirPath = await fs.mkdtemp(
    path.join(os.tmpdir(), "treety-state-"),
  );
  const treeConfigFilePath = path.join(
    temporaryDirPath,
    ".treety",
    "tree.json",
  );
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell",
    name: "Shell",
  });

  try {
    await writeTreeConfigFile(treeConfigFilePath, treeConfig);
    await fs.writeFile(
      getTreeStateFilePath(treeConfigFilePath),
      '{"version":1,"nodes":{"stale":{"needsAttention":true}}}\n',
      "utf8",
    );

    await setTreeNodeAttention(
      treeConfigFilePath,
      "shell",
      true,
    );
    const stateFileStat = await fs.stat(
      getTreeStateFilePath(treeConfigFilePath),
    );

    await setTreeNodeAttention(
      treeConfigFilePath,
      "shell",
      true,
    );

    const unchangedStateFileStat = await fs.stat(
      getTreeStateFilePath(treeConfigFilePath),
    );

    assert.deepEqual(await loadTreeStateFile(treeConfigFilePath), {
      version: 1,
      nodes: {
        shell: { needsAttention: true },
      },
    });
    assert.equal(unchangedStateFileStat.ino, stateFileStat.ino);

    await setTreeNodeAttention(
      treeConfigFilePath,
      "shell",
      false,
    );

    assert.deepEqual(await loadTreeStateFile(treeConfigFilePath), {
      version: 1,
      nodes: {},
    });
    assert.match(
      await fs.readFile(
        path.join(temporaryDirPath, ".treety", ".gitignore"),
        "utf8",
      ),
      /state\.json/,
    );
  } finally {
    await fs.rm(temporaryDirPath, { recursive: true, force: true });
  }
});

test.test("group attention updates only current descendant terminals and preserves their activity", async (testContext) => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-group-attention-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  await writeTreeConfigFile(treeConfigFilePath, {
    version: 1,
    tree: [
      {
        kind: "group", id: "group", name: "Group",
        children: [
          { kind: "terminal", id: "build", name: "Build" },
          {
            kind: "group", id: "nested", name: "Nested",
            children: [{ kind: "terminal", id: "__proto__", name: "Preview" }],
          },
          { kind: "group", id: "empty", name: "Empty", children: [] },
        ],
      },
      { kind: "terminal", id: "other", name: "Other" },
    ],
  });

  const reporter = { sessionId: "host", reporterId: "reporter", processId: 123 };

  await registerTreeNodeSession(treeConfigFilePath, "build", reporter.sessionId);
  await reportTreeNodeState(treeConfigFilePath, "build", { ...reporter, activity: "register" });
  await reportTreeNodeState(treeConfigFilePath, "build", { ...reporter, activity: "busy" });
  await setTreeNodeAttention(treeConfigFilePath, "other", true);

  const initialTreeState = await loadTreeStateFile(treeConfigFilePath);

  await setTreeNodeAttention(treeConfigFilePath, "build", true);

  const markedTreeState = await setTreeNodeAttention(treeConfigFilePath, "group", true);

  assert.deepEqual(markedTreeState.nodes, {
    build: { ...initialTreeState.nodes.build, needsAttention: true },
    ["__proto__"]: { needsAttention: true },
    other: { needsAttention: true },
  });

  const treeStateFilePath = getTreeStateFilePath(treeConfigFilePath);
  const markedFileStat = await fs.stat(treeStateFilePath);

  await setTreeNodeAttention(treeConfigFilePath, "group", true);
  await setTreeNodeAttention(treeConfigFilePath, "empty", false);

  assert.equal((await fs.stat(treeStateFilePath)).ino, markedFileStat.ino);

  await setTreeNodeAttention(treeConfigFilePath, "group", false);

  assert.deepEqual(await loadTreeStateFile(treeConfigFilePath), initialTreeState);
});

test.test("stale terminal and session targets cannot change group attention", async (testContext) => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-attention-target-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  const treeConfigWithGroup = addTreeGroup(createEmptyTreeConfig(), { id: "group", name: "Group" });
  const treeConfig = addTreeTerminal(treeConfigWithGroup, { id: "shell", name: "Shell", parentId: "group" });

  await writeTreeConfigFile(treeConfigFilePath, treeConfig);
  await registerTreeNodeSession(treeConfigFilePath, "shell", "session");

  const initialTreeState = await loadTreeStateFile(treeConfigFilePath);

  await assert.rejects(setTreeNodeAttention(treeConfigFilePath, { id: "group", kind: "terminal" }, true), /no longer a terminal/);
  await assert.rejects(setTreeNodeAttention(treeConfigFilePath, { id: "shell", kind: "group" }, true), /no longer a group/);
  await assert.rejects(setTreeNodeAttention(treeConfigFilePath, "group", true, "session"), /requires a terminal/);
  await assert.rejects(setTreeNodeAttention(treeConfigFilePath, "missing", true), /does not exist/);

  assert.deepEqual(await loadTreeStateFile(treeConfigFilePath), initialTreeState);
});

test.test("preserves attention through activity registration and host session changes", async () => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-activity-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell",
    name: "Shell",
    metadata: { job: { id: "reporter" } },
  });
  const reporter = {
    sessionId: "host-session",
    reporterId: "reporter",
    processId: 123,
    metadataPath: "/job/id",
  };

  try {
    await writeTreeConfigFile(treeConfigFilePath, treeConfig);
    await setTreeNodeAttention(treeConfigFilePath, "shell", true);
    await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register", attention: "register" });

    const registeredTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(registeredTreeState.nodes.shell?.needsAttention, true);
    assert.equal(registeredTreeState.nodes.shell?.sessions?.[reporter.sessionId]?.activity?.state, "idle");
    assert.deepEqual(
      await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId),
      registeredTreeState,
    );
    assert.deepEqual(
      getAffectedTreeNodeAttentionIds(
        resolveTreeConfig(treeConfig, temporaryDirPath).tree,
        { version: 1, nodes: { shell: { needsAttention: true } } },
        registeredTreeState,
      ),
      [],
    );

    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "busy", attention: "clear" });

    const busyTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(busyTreeState.nodes.shell?.needsAttention, undefined);
    assert.equal(busyTreeState.nodes.shell?.sessions?.[reporter.sessionId]?.activity?.state, "busy");

    await reportTreeNodeState(treeConfigFilePath, "shell", {
      ...reporter,
      activity: "idle",
      attention: "set",
    });
    await setTreeNodeAttention(treeConfigFilePath, "shell", false, "stale-session");
    await reportTreeNodeState(treeConfigFilePath, "shell", {
      ...reporter,
      reporterId: "old-reporter",
      activity: "unregister",
    });

    const completedTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(completedTreeState.nodes.shell?.needsAttention, true);
    assert.equal(completedTreeState.nodes.shell?.sessions?.[reporter.sessionId]?.activity?.state, "idle");
    assert.equal(
      getTreeNodeActivity(treeConfig.tree[0]!, completedTreeState.nodes.shell, "stale-session"),
      undefined,
    );

    await registerTreeNodeSession(treeConfigFilePath, "shell", "replacement-session");

    const concurrentTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(concurrentTreeState.nodes.shell?.sessions?.[reporter.sessionId]?.activity?.state, "idle");
    assert.deepEqual(concurrentTreeState.nodes.shell?.sessions?.["replacement-session"], {});
    assert.equal(getTreeNodeActivity(treeConfig.tree[0]!, concurrentTreeState.nodes.shell), undefined);

    await clearTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
    await assert.rejects(
      reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "busy", attention: "clear" }),
      /no longer current/,
    );

    assert.deepEqual((await loadTreeStateFile(treeConfigFilePath)).nodes.shell, {
      needsAttention: true,
      sessions: { "replacement-session": {} },
    });

    await clearTreeNodeSession(treeConfigFilePath, "shell", "replacement-session");

    assert.deepEqual((await loadTreeStateFile(treeConfigFilePath)).nodes.shell, {
      needsAttention: true,
    });
  } finally {
    await fs.rm(temporaryDirPath, { recursive: true, force: true });
  }
});

test.test("activity and attention can change independently in any combination", async (testContext) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "treety-signals-"));
  const configPath = path.join(directory, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), { id: "shell", name: "Shell" });
  const reporter = { sessionId: "host", reporterId: "build", processId: 123 };

  testContext.after(() => fs.rm(directory, { recursive: true, force: true }));

  await writeTreeConfigFile(configPath, treeConfig);
  await registerTreeNodeSession(configPath, "shell", reporter.sessionId);
  await reportTreeNodeState(configPath, "shell", { ...reporter, activity: "register", attention: "register" });

  for (const activity of ["busy", "idle", undefined] as const) {
    for (const attention of ["set", "clear", undefined] as const) {
      if (!activity && !attention) continue;

      await reportTreeNodeState(configPath, "shell", { ...reporter, activity: "busy", attention: "set" });
      const state = await reportTreeNodeState(configPath, "shell", { ...reporter, activity, attention });

      assert.equal(state.nodes.shell?.sessions?.host?.activity?.state, activity ?? "busy");
      assert.equal(Boolean(state.nodes.shell?.needsAttention), attention !== "clear");
    }
  }
});

test.test("both metadata guards must pass before a combined report changes either signal", async (testContext) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "treety-guards-"));
  const configPath = path.join(directory, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell", name: "Shell", metadata: { job: "build", watch: "build" },
  });
  const reporter = { sessionId: "host", reporterId: "build", processId: 123 };

  testContext.after(() => fs.rm(directory, { recursive: true, force: true }));

  await writeTreeConfigFile(configPath, treeConfig);
  await registerTreeNodeSession(configPath, "shell", "host");
  await reportTreeNodeState(configPath, "shell", { ...reporter, activity: "register", metadataPath: "/job" });
  await reportTreeNodeState(configPath, "shell", { ...reporter, attention: "register", metadataPath: "/watch" });
  const busy = await reportTreeNodeState(configPath, "shell", { ...reporter, activity: "busy", attention: "clear" });

  assert.equal(busy.nodes.shell?.sessions?.host?.activity?.metadataPath, "/job");
  assert.equal(busy.nodes.shell?.sessions?.host?.attentionReporter?.metadataPath, "/watch");

  const revision = getTreeNodeRevision(treeConfig.tree[0]!);
  const edit = {
    nodeId: "shell", sessionId: "host", metadataPath: "/watch", metadataAction: "replace" as const, metadata: "other",
  };

  await configureTreeNodeFile(configPath, { ...edit, expectedRevision: revision });
  await assert.rejects(reportTreeNodeState(configPath, "shell", {
    ...reporter, activity: "idle", attention: "set",
  }), /does not match/);
  assert.deepEqual(await loadTreeStateFile(configPath), busy);
  await assert.rejects(configureTreeNodeFile(configPath, { ...edit, expectedRevision: revision }), /changed since/);

  await clearTreeNodeSession(configPath, "shell", "host");
  await assert.rejects(configureTreeNodeFile(configPath, edit), /no longer current/);
});

test.test("omitting attention preserves a manual mark even when activity changes", async (testContext) => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-busy-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), { id: "shell", name: "Shell" });
  const reporter = { sessionId: "host", reporterId: "build", processId: 123 };

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  await writeTreeConfigFile(treeConfigFilePath, treeConfig);
  await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
  await setTreeNodeAttention(treeConfigFilePath, "shell", true);
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" });
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "busy" });

  const busyTreeState = await loadTreeStateFile(treeConfigFilePath);

  assert.equal(busyTreeState.nodes.shell?.needsAttention, true);
  assert.deepEqual(busyTreeState.nodes.shell?.sessions?.host, { activity: { ...reporter, state: "busy" } });

  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, attention: "register" });
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "busy", attention: "clear" });
  assert.equal((await loadTreeStateFile(treeConfigFilePath)).nodes.shell?.needsAttention, undefined);
});

test.test("independent attention reports preserve an unrelated activity reporter and its guard", async (testContext) => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-report-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell", name: "Shell", metadata: { build: "build", test: "test" },
  });
  const activityReporter = { sessionId: "host", reporterId: "build", processId: 123, metadataPath: "/build" };
  const attentionReporter = { sessionId: "host", reporterId: "test", processId: 456, metadataPath: "/test" };
  const activity = { ...activityReporter, state: "busy" };

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  await writeTreeConfigFile(treeConfigFilePath, treeConfig);
  await registerTreeNodeSession(treeConfigFilePath, "shell", "host");
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...activityReporter, activity: "register" });
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...activityReporter, activity: "busy" });

  for (const action of ["register", "set", "clear", "set", "unregister"] as const) {
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...attentionReporter, attention: action });

    const treeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(Boolean(treeState.nodes.shell?.needsAttention), action === "set" || action === "unregister");
    assert.deepEqual(treeState.nodes.shell?.sessions?.host, action === "unregister"
      ? { activity }
      : { activity, attentionReporter });
  }

  await reportTreeNodeState(treeConfigFilePath, "shell", { ...attentionReporter, attention: "register" });
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...activityReporter, activity: "unregister" });

  const attentionOnlyState = await loadTreeStateFile(treeConfigFilePath);

  assert.deepEqual(attentionOnlyState.nodes.shell?.sessions?.host, { attentionReporter });
  assert.equal(getTreeNodeActivity(treeConfig.tree[0]!, attentionOnlyState.nodes.shell), undefined);
});

test.test("attention reports require their own current process, terminal session, and metadata", async (testContext) => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-guarded-attention-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell", name: "Shell", metadata: { reporter: "build", alias: "build" },
  });
  const reporter = { sessionId: "host", reporterId: "build", processId: 123 };
  const replacement = { ...reporter, processId: 456 };

  testContext.after(() => fs.rm(temporaryDirPath, { recursive: true, force: true }));

  await writeTreeConfigFile(treeConfigFilePath, treeConfig);
  await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" });
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...reporter, attention: "set",
  }), /no longer registered/);

  for (const owner of [reporter, replacement]) {
    await reportTreeNodeState(treeConfigFilePath, "shell", {
      ...owner, attention: "register", metadataPath: "/reporter",
    });
  }

  await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, attention: "unregister" });
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...reporter, attention: "set",
  }), /no longer registered/);
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...replacement, reporterId: "other", attention: "set",
  }), /no longer registered/);
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...replacement, attention: "set", metadataPath: "/alias",
  }), /cannot change/);
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...replacement, attention: "set" });

  await writeTreeConfigFile(treeConfigFilePath, updateTreeNode(treeConfig, {
    nodeId: "shell", metadataAction: "replace", metadata: { reporter: "other" },
  }));
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...replacement, attention: "clear",
  }), /does not match/);
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...replacement, attention: "register", metadataPath: "/reporter",
  }), /does not match/);
  await reportTreeNodeState(treeConfigFilePath, "shell", { ...replacement, attention: "unregister" });
  const treeState = await loadTreeStateFile(treeConfigFilePath);

  assert.equal(treeState.nodes.shell?.needsAttention, true);
  assert.equal(treeState.nodes.shell?.sessions?.host?.attentionReporter, undefined);

  await clearTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
  await assert.rejects(reportTreeNodeState(treeConfigFilePath, "shell", {
    ...replacement, attention: "register",
  }), /no longer current/);
});

test.test("rejects stale reporter writes and hides changed metadata guards", async () => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-activity-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell",
    name: "Shell",
    metadata: { reporter: "first" },
  });
  const reporter = {
    sessionId: "host-session",
    reporterId: "first",
    processId: 123,
    metadataPath: "/reporter",
  };

  try {
    await writeTreeConfigFile(treeConfigFilePath, treeConfig);
    await assert.rejects(
      reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" }),
      /no longer current/,
    );
    await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" });
    await assert.rejects(
      reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, processId: 456, activity: "idle" }),
      /no longer registered/,
    );

    const updatedTreeConfig = updateTreeNode(treeConfig, {
      nodeId: "shell",
      metadata: { reporter: "second" },
      metadataAction: "replace",
    });

    await writeTreeConfigFile(treeConfigFilePath, updatedTreeConfig);

    const staleTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(getTreeNodeActivity(updatedTreeConfig.tree[0]!, staleTreeState.nodes.shell), undefined);
    await assert.rejects(
      reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "idle", attention: "set" }),
      /does not match/,
    );
    await assert.rejects(
      reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" }),
      /does not match/,
    );

    assert.equal((await loadTreeStateFile(treeConfigFilePath)).nodes.shell?.needsAttention, undefined);

    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "unregister" });
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "unregister" });
    await reportTreeNodeState(treeConfigFilePath, "shell", {
      ...reporter,
      reporterId: "second",
      processId: 456,
      activity: "register",
      attention: "register",
    });
    await reportTreeNodeState(treeConfigFilePath, "shell", {
      ...reporter, reporterId: "second", processId: 456, attention: "set",
    });
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "unregister" });

    const replacementTreeState = await loadTreeStateFile(treeConfigFilePath);

    assert.equal(replacementTreeState.nodes.shell?.sessions?.[reporter.sessionId]?.activity?.reporterId, "second");
    assert.equal(replacementTreeState.nodes.shell?.needsAttention, true);
    await setTreeNodeAttention(treeConfigFilePath, "shell", false);
    assert.equal((await loadTreeStateFile(treeConfigFilePath)).nodes.shell?.sessions?.[reporter.sessionId]?.activity?.reporterId, "second");
  } finally {
    await fs.rm(temporaryDirPath, { recursive: true, force: true });
  }
});

test.test("rejects malformed activity state and runtime identities", () => {
  const activity = { sessionId: "session", reporterId: "reporter", processId: 123, state: "idle" };

  for (const invalidActivity of [
    { ...activity, sessionId: "" },
    { ...activity, sessionId: "other" },
    { ...activity, reporterId: "white space" },
    { ...activity, processId: -1 },
    { ...activity, processId: 1.5 },
    { ...activity, processId: Number.MAX_SAFE_INTEGER + 1 },
    { ...activity, state: "running" },
    { ...activity, state: "unknown" },
    { ...activity, metadataPath: "reporter" },
    { ...activity, metadataPath: "/~2" },
  ]) {
    assert.throws(() => parseTreeStateContent(JSON.stringify({
      version: 1,
      nodes: { shell: { sessions: { session: { activity: invalidActivity } } } },
    })));
  }

  for (const attentionReporter of [
    { ...activity, sessionId: "other" },
    { ...activity, processId: 0 },
    { ...activity, reporterId: "" },
    { ...activity, metadataPath: "/~2" },
  ]) {
    assert.throws(() => parseTreeStateContent(JSON.stringify({
      version: 1,
      nodes: { shell: { sessions: { session: { attentionReporter } } } },
    })));
  }

  assert.deepEqual(parseTreeStateContent(JSON.stringify({
    version: 1,
    nodes: { shell: { sessions: { session: { activity } } } },
  })).nodes.shell, { sessions: { session: { activity } } });
});

test.test("serializes guarded attention with metadata configuration changes", async () => {
  const temporaryDirPath = await fs.mkdtemp(path.join(os.tmpdir(), "treety-activity-lock-"));
  const treeConfigFilePath = path.join(temporaryDirPath, "tree.json");
  const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
    id: "shell",
    name: "Shell",
    metadata: { reporter: "first" },
  });
  const reporter = {
    sessionId: "host-session",
    reporterId: "first",
    processId: 123,
    metadataPath: "/reporter",
  };
  let releaseConfiguration: () => void = () => undefined;
  let markConfigurationStarted: () => void = () => undefined;
  const configurationReleased = new Promise<void>((resolve) => { releaseConfiguration = resolve; });
  const configurationStarted = new Promise<void>((resolve) => { markConfigurationStarted = resolve; });

  try {
    await writeTreeConfigFile(treeConfigFilePath, treeConfig);
    await registerTreeNodeSession(treeConfigFilePath, "shell", reporter.sessionId);
    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, activity: "register" });

    await reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, attention: "register" });

    const configurationTransaction = mutateTreeConfigFile(treeConfigFilePath, async (currentTreeConfig) => {
      markConfigurationStarted();
      await configurationReleased;

      return updateTreeNode(currentTreeConfig, {
        nodeId: "shell",
        metadataAction: "replace",
        metadata: { reporter: "second" },
      });
    });

    await configurationStarted;

    const activityTransaction = reportTreeNodeState(treeConfigFilePath, "shell", {
      ...reporter,
      activity: "idle",
      attention: "set",
    });
    const attentionTransaction = reportTreeNodeState(treeConfigFilePath, "shell", { ...reporter, attention: "set" });
    const rejectedAttentionTransaction = assert.rejects(attentionTransaction, /does not match/);
    const rejectedActivityTransaction = assert.rejects(activityTransaction, /does not match/);
    const earlyActivityResult = await Promise.race([
      activityTransaction.then(() => "completed", () => "rejected"),
      attentionTransaction.then(() => "completed", () => "rejected"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 40)),
    ]);

    releaseConfiguration();
    await Promise.all([configurationTransaction, rejectedActivityTransaction, rejectedAttentionTransaction]);

    assert.equal(earlyActivityResult, "waiting");
    assert.equal((await loadTreeStateFile(treeConfigFilePath)).nodes.shell?.needsAttention, undefined);
  } finally {
    releaseConfiguration();
    await fs.rm(temporaryDirPath, { recursive: true, force: true });
  }
});
