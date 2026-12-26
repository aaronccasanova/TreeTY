# TreeTY core

`@treety/core` is the host-neutral model and engine behind TreeTY. It provides configuration and local-state parsing, inherited working and project directories, opaque stable node IDs, freeform JSON metadata, immutable tree management, transactional file storage, terminal lifecycle state, and host interfaces without depending on VS Code or a specific terminal emulator.

Tree editing includes before/after ordering, startup-command updates, and targeted JSON Pointer metadata updates. `state.json` stores durable boolean attention separately from `tree.json`. Shared storage helpers use cooperative locks and atomic replacement, while `TreeTYEngine.reconcile()` updates a running tree without replacing matching live sessions. Reconciliation starts newly added `onOpen` terminals and terminals whose resolved policy changes to `onOpen`. Unrelated removals and other definition edits leave existing stopped or failed `onOpen` terminals stopped.

Host adapters can use `buildTreeTYTerminalEnvironment` to inject TreeTY's standard config, node, metadata, and runtime session context into every terminal they create. Optional `TreeTYTerminalContext.sessionUri` supplies `TREETY_SESSION_URI`, an opaque URI that returns to that exact live session. Omit it when unsupported. Core copies the value unchanged and does not assume an application scheme. `treeTYSessionUriEnvironmentName` exports its environment name. These replace the former `terminalLink` field and `treeTYTerminalLinkEnvironmentName` export.

```ts
import {
  addTreeTerminal,
  createEmptyTreeConfig,
  formatTreeConfigContent,
} from "@treety/core";

const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
  name: "Workspace shell",
});

console.log(formatTreeConfigContent(treeConfig));
```

## Terminal operation results

`TreeTYEngine.openTerminal(nodeId)` and `restartTerminal(nodeId)` return `Promise<boolean>`. `true` means the requested reveal or launch completed, including a short-lived session that exits immediately afterward. `false` means the pending operation was cancelled or the engine was disposed. Launch errors reject. Stop, removal, restart, and disposal can cancel an in-flight launch, so callers should use the returned outcome rather than infer success from a later status read.

`TreeTYEngine.ensureTerminalSession(nodeId)` returns `Promise<string | undefined>` containing the exact existing or newly created host session ID, without calling `revealSession`. It shares in-flight creation and cancellation with Open, returns `undefined` on cancellation or disposal, and propagates host ownership and launch errors. Core doesn't select windows or verify native handles. Host adapters should verify that exact ID before exposing a live-session receipt to callers. For fresh quiet launches, the host receives `TerminalLaunchRequest.background: true` and must avoid native presentation or activation during creation itself. Open, restart, and automatic `onOpen` launches omit this optional flag and retain the host's normal creation behavior. The first caller determines the creation mode of a shared launch, and a separate concurrent Open can reveal the shared session.

## Runtime activity

Each local node state can hold `needsAttention: true` and a `sessions` registry keyed by host session ID. Each registered session can hold an `activity` record and a separate `attentionReporter` record. Both identify their owner with `sessionId`, `reporterId`, `processId`, and an optional `metadataPath` JSON Pointer. Only `activity` has a `state` of `"busy"` or `"idle"`. Attention belongs to the persistent node and survives close, restart, and reporter cleanup.

Host adapters register live sessions with `registerTreeNodeSession(configFilePath, nodeId, sessionId)` and remove closed sessions with `clearTreeNodeSession(...)`. Registering the same session preserves both reporters after recovery. Different windows can register independent sessions for the same node. Hosts must unregister each retired session, including the previous session on restart. No host may clear another window's registry entries merely because it cannot see those terminals.

Use `reportTreeNodeState(configFilePath, nodeId, report)` for a live terminal. Activity accepts `register`, `busy`, `idle`, or `unregister`. Attention accepts `register`, `set`, `clear`, or `unregister`. Omit either field to preserve that signal and its reporter. Supplying both checks both owners before writing either change.

```ts
const reporter = { sessionId, reporterId: "build", processId: process.pid };

await reportTreeNodeState(configFilePath, nodeId, { ...reporter, activity: "register", attention: "register" });
await reportTreeNodeState(configFilePath, nodeId, { ...reporter, activity: "busy" });
await reportTreeNodeState(configFilePath, nodeId, { ...reporter, activity: "idle", attention: "set" });
```

Registration claims the selected signal. Activity starts idle. Registering or unregistering attention preserves the mark. Updates require the current reporter ID, PID, and any registered metadata guard. Set `registerIfMissing` to claim an unregistered signal on the first value update. A normal unregister releases only a matching reporter, even after its metadata has gone away.

An optional `metadataPath` JSON Pointer requires its value to equal the reporter ID. To retire a previous process at that same verified path, pass `unregisterByPath: true` with an unregister operation. For a one-time comparison, set `expectedMetadata` and optionally `expectedMetadataPath`. A missing value compares as `null`.

Reports acquire the config lock before the state lock. `getTreeNodeActivity(node, nodeState, sessionId)` rechecks the metadata guard on read. Omitting `sessionId` selects activity only when exactly one session is registered. Hosts can check process liveness as supporting evidence.

`configureTreeNodeFile(configFilePath, options)` accepts the usual `updateTreeNode` options plus optional `sessionId`, `expectedNode`, and `expectedRevision` guards. Use `getTreeNodeRevision(node)` to compare the stored node without passing its full contents. A `metadataPath` scopes a replacement or removal to one subtree.

`setTreeNodeAttention(configFilePath, target, needsAttention, expectedSessionId?)` accepts a terminal or group ID. A group updates all current descendant terminals in one state transaction and preserves their session and activity records. Group indicators derive from those terminals. Pass `{ id, kind }` to reject a target whose kind changed, or supply `expectedSessionId` for terminal-only shell completion. A retired session cannot update attention.

`setTreeNodeAttentionWithResult` takes the same arguments and returns `treeState` plus `groupTerminalNodeIds` for group targets. That list comes from the same operation, including an empty list for a group with no terminals.

Terminal configuration also accepts `activityAnimation?: boolean` as a per-terminal visual preference.

Migrate `setTreeNodeActivity` and `reportTreeNodeAttention` to `reportTreeNodeState`. To clear attention when work starts, register both signals and explicitly send `activity: "busy", attention: "clear"`. Upgrade the core, CLI, host adapter, and reporting integrations together. Older readers can discard the independent attention reporter during a state write. The bundled VS Code CLI stays aligned with its extension.
