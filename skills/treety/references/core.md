# TreeTY core reference

Use `@treety/core` to build or extend host adapters. Keep host UI, filesystem discovery, and process implementation outside the package.

## Use the public surfaces

The package exports these main concerns:

- Configuration: `parseTreeConfigContent`, `formatTreeConfigContent`, `resolveTreeConfig`, and `TreeConfigError`
- Local state: `parseTreeStateContent`, `formatTreeStateContent`, `getTreeStateFilePath`, `loadTreeStateFile`, `setTreeNodeAttention`, and `TreeStateError`
- Transactional storage: `loadTreeConfigFile`, `mutateTreeConfigFile`, `writeTreeConfigFile`, and the generic document-file helpers
- Immutable tree editing: `createEmptyTreeConfig`, `addTreeGroup`, `addTreeTerminal`, `updateTreeNode`, `renameTreeNode`, `moveTreeNode`, `setTreeNodeMetadataPath`, `clearTreeNodeMetadataPath`, `removeTreeNode`, `getTreeNode`, `createTreeNodeId`, and `TreeNodeOperationError`
- Lifecycle orchestration: `TreeTYEngine` and `TerminalSessionStore`
- Host integration: `TerminalHost`, `TerminalLaunchRequest`, `HostedTerminalSession`, and `TerminalHostEvent`
- Terminal context: `buildTreeTYTerminalEnvironment`, `TreeTYTerminalContext`, and the exported environment names
- Models: unresolved and resolved tree nodes, opaque IDs, working and project directories, freeform JSON metadata, defaults, commands, shells, environment values, restart policies, and terminal session states

Import from the package root:

```ts
import {
  addTreeTerminal,
  createEmptyTreeConfig,
  formatTreeConfigContent,
} from "@treety/core";

const treeConfig = addTreeTerminal(createEmptyTreeConfig(), {
  id: "workspace-shell",
  name: "Workspace shell",
});

const treeConfigFileContent = formatTreeConfigContent(treeConfig);
```

## Resolve inheritance before hosting

Call `resolveTreeConfig(treeConfig, workspaceDirPath, treeState)` before constructing an engine. Resolution:

- Makes every working directory absolute.
- Resolves relative `cwd` values from the nearest ancestor.
- Preserves an absolute `projectDir`, or resolves a relative value from that node's working directory, then inherits the resolved project directory independently.
- Merges inherited environment values, with `null` preserved for host-level removal.
- Inherits shell and restart policy values.
- Preserves node metadata without inheritance or merge semantics.
- Exposes durable `needsAttention` on resolved terminal nodes without mixing it into lifecycle status.
- Defaults `restartPolicy` to `manual`.

Parse untrusted JSON with `parseTreeConfigContent` rather than casting it. Format writes with `formatTreeConfigContent` to validate the model and include a trailing newline.

## Implement a host adapter

Implement the `TerminalHost` contract:

```ts
interface TerminalHost {
  getSessions(): Promise<HostedTerminalSession[]>;
  createSession(request: TerminalLaunchRequest): Promise<HostedTerminalSession>;
  revealSession(hostSessionId: string): void;
  closeSession(hostSessionId: string): void;
  subscribe(listener: TerminalHostEventListener): Disposable;
  dispose(): void;
}
```

Then resolve configuration, construct `TreeTYEngine`, and call `start()`:

```ts
const resolvedTreeConfig = resolveTreeConfig(treeConfig, workspaceDirPath);
const treeTYEngine = new TreeTYEngine(resolvedTreeConfig, terminalHost);

await treeTYEngine.start();
```

Honor the optional `TerminalLaunchRequest.signal` before creating a process after asynchronous preparation. The engine aborts pending launches on stop, removal, restart, or disposal, coalesces concurrent opens, and closes a late session from a host that cannot cancel.

On versions with operation results, await the `Promise<boolean>` from `openTerminal(nodeId)` and `restartTerminal(nodeId)`. `true` means the reveal or launch completed, `false` means cancellation or disposal, and launch errors reject. Use that result rather than a later status read, as a successfully launched process may exit immediately.

`ensureTerminalSession(nodeId)` returns the exact existing or newly created host session ID without revealing it. It shares in-flight launches with Open, returns `undefined` on cancellation or disposal, and propagates launch/ownership errors. A concurrent interactive Open can reveal the shared session. Fresh quiet creation sets `TerminalLaunchRequest.background: true`, requiring the host to avoid presentation or activation during creation itself. Open, restart, and automatic `onOpen` creation omit that optional flag. A shared launch keeps its first caller's creation mode. Host adapters verify that exact ID before returning a live identity. Keep native-handle validation and window routing outside core.

Call `treeTYEngine.reconcile(nextResolvedTreeConfig)` for a valid update. Reconciliation retains matching session state and host subscriptions, closes removed terminal sessions, updates definitions used by later launches, and starts only newly added `onOpen` terminals or existing terminals whose resolved restart policy changes to `onOpen`. Other edits leave stopped and failed terminals stopped. Initial `start()` still opens every `onOpen` terminal without a recovered session.

Route every TreeTY-owned `tree.json` and `state.json` mutation through the shared storage helpers. They acquire bounded cooperative locks, recover stale locks, reread after locking, validate the complete result, and atomically replace the file. A successful tree mutation also attempts stale-state pruning without rolling back the tree when state cleanup fails.

The host must provide session IDs and associate recovered sessions with TreeTY node IDs. A session ID identifies one runtime terminal instance; a node ID identifies the persistent terminal definition. Emit `started`, `idle`, and `closed` events with both identifiers. The engine uses these events to maintain stopped, starting, idle, running, and failed states. `TerminalLaunchRequest` includes the resolved `cwd`, inherited environment, and optional node metadata.

Before creating a terminal process, use `buildTreeTYTerminalEnvironment` with the resolved config file path, config source, node ID, metadata, and host session ID. Merge the result after user-configured environment values so the reserved TreeTY context cannot be overridden. This standardizes `TREETY_CONFIG_FILE`, `TREETY_CONFIG_SOURCE`, `TREETY_NODE_ID`, `TREETY_NODE_METADATA`, and `TREETY_SESSION_ID` across adapters. If the host can provide an opaque URI to the live session, pass optional `sessionUri` to expose `TREETY_SESSION_URI`. Omit it otherwise. Core preserves the value unchanged without assuming a scheme. Consumers can read it directly or run `treety uri`.

## Keep responsibilities separate

Let the engine decide whether to recover, create, reveal, restart, or stop a session. Let the host translate those decisions into its terminal system. Let the adapter own:

- Configuration file discovery and file watching
- UI rendering and user interaction
- Process or terminal creation
- Host-native session recovery metadata
- File watching and configuration reloads

Do not add VS Code imports, terminal-emulator assumptions, or host-specific paths to `@treety/core`.

## Report activity without changing lifecycle status

Use `setTreeNodeAttention` with a terminal or group ID to mark or clear attention. A group targets all current descendant terminals in one state update. Pass `{ id, kind }` to guard against a stale selection. Session-specific attention remains terminal-only.

Use `registerTreeNodeSession` and `clearTreeNodeSession` to register and retire host runtime sessions. Use `setTreeNodeActivity` for explicit `register`, `busy`, `idle`, and `unregister` operations. The generic metadata pointer guard can require that the reporter ID still matches current integration metadata. Busy clears attention atomically, and idle can set attention atomically. Activity writes must preserve independent attention. Read through `getTreeNodeActivity` with the exact runtime session ID, rather than treating persisted activity as authoritative without its session and metadata guards.

Pass `preserveAttention: true` on each busy report to leave existing marks alone. Use `reportTreeNodeAttention` with `register`, `set`, `clear`, and `unregister` to manage attention independently of activity. Each registration has its own process and metadata guards within the host session.

Do not infer attention from the presence of a `state.nodes` entry. Check `needsAttention`. Runtime sessions can exist without attention. Multiple sessions under one node support independent native terminals across windows.
