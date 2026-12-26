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

Use `setTreeNodeActivity(configFilePath, nodeId, options)` with an `action` of `register`, `busy`, `idle`, or `unregister`. Register installs an idle activity reporter. Busy clears attention by default. Pass `preserveAttention: true` on each busy update that should leave manual marks alone. Register and idle preserve attention unless `needsAttention` explicitly changes it.

Use `reportTreeNodeAttention(configFilePath, nodeId, options)` to manage attention independently. Its `register` action claims the session's attention reporter slot. The registered owner can `set` or `clear` the node's mark, then `unregister`. These operations leave activity untouched, even if another process reports work in the same terminal.

Both APIs require a registered terminal session. Each registration replaces only its own kind of reporter. Later reports must match that reporter's ID and PID and retain any metadata guard. The value at `metadataPath` must still equal `reporterId`. Unregister removes only the matching reporter and preserves attention, including after its metadata guard has been removed.

`register` and `unregister` are operations, not activity states. `busy` and `idle` describe reported work under TreeTY's convention, not operating-system scheduling states. `reporterId` is an opaque identifier for the reporting integration instance, not an operating-system user or process owner. `sessionId` identifies the terminal runtime created by a TreeTY host. It is distinct from a [POSIX session ID](https://pubs.opengroup.org/onlinepubs/9799919799/functions/getsid.html). `processId` is the reporting process's [PID](https://pubs.opengroup.org/onlinepubs/9799919799/functions/getpid.html).

Both reporting APIs acquire the config lock before the state lock so metadata guards and attention updates are ordered with config mutations. `getTreeNodeActivity(node, nodeState, sessionId)` validates the guard again when reading. Omitting `sessionId` only selects activity when exactly one session is registered. Hosts use native lifecycle evidence and may check the recorded reporter PID when needed. A PID is supplemental evidence, not a durable session identity.

`setTreeNodeAttention(configFilePath, target, needsAttention, expectedSessionId?)` accepts a terminal or group ID. A group updates all current descendant terminals in one state transaction and preserves their session and activity records. Group indicators derive from those terminals. Pass `{ id, kind }` to reject a target whose kind changed, or supply `expectedSessionId` for terminal-only shell completion. A retired session cannot update attention.

`setTreeNodeAttentionWithResult` takes the same arguments and returns `treeState` plus `groupTerminalNodeIds` for group targets. That list comes from the same operation, including an empty list for a group with no terminals.

Terminal configuration also accepts `activityAnimation?: boolean` as a per-terminal visual preference.

Upgrade the core, CLI, host adapter, and reporting integrations together. Older readers can discard the independent attention reporter during a state write. The bundled VS Code CLI stays aligned with its extension.

## Report integration events

Use `reportTerminalIntegrationEvent` for integrations with a saved session ID and selectable resume, activity, and attention features. Pass a stable integration key, the host session ID, the application session ID as the reporter ID, and its process ID. TreeTY checks the live terminal, metadata, and current reporter while holding the configuration and state locks. Each file is replaced atomically. The two writes can fail independently. See [the CLI examples](../cli/README.md#link-a-terminal-integration) for the lifecycle and metadata format.
