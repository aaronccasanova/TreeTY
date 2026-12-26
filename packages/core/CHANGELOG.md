# @treety/core

## 0.1.0

### Minor Changes

- 1799e58: Report activity, attention, or both with one guarded write. Omitted signals stay unchanged. Migrate `treety activity` and `treety attention report` to `treety report --activity` and `treety report --attention`. In core, replace `setTreeNodeActivity` and `reportTreeNodeAttention` with `reportTreeNodeState`. Register both signals and send `--activity busy --attention clear` to clear attention when work starts.
  
  Use `treety show --revision` and `treety configure --if-revision` for conditional edits. Scope metadata changes with `--metadata-path` and require a live terminal with `--session`. Update the host, CLI, and reporters together.
- b18bf5c: Add scoped CLI help, reject empty or malformed command targets, and provide opt-in JSON mutation receipts. Preserve startup-command passthrough and explicit option values.
  
  Accept explicit node targets in VS Code commands and return their asynchronous results and failures. Return explicit launch completion or cancellation from the core engine. Export a versioned API for verified live terminal identity, including restored sessions. Keep stop confirmation unless a caller explicitly overrides it.
  
  Persist tree expansion state and refresh only affected rows, parents, and attention decorations when configuration changes. Preserve the two-step Collapse All behavior.
- c3f9f79: Add a host-neutral quiet session operation that returns the exact reused or created session ID while preserving shared creation and cancellation behavior.
  
  Expose additive VS Code API v1 methods for quiet startup and exact live session links. Quiet startup bypasses interactive Open's reveal, attention clearing, Explorer synchronization, and recovery prompt. Fresh quiet sessions use VS Code's native background creation to avoid activating editor terminals. Still-hidden native terminals follow VS Code's no-restore behavior on workspace reopening, while ordinary Open and automatic startup retain their native creation behavior. Link generation verifies the same run before and after asynchronous routing without touching the clipboard.
- 714f5bf: Mark or clear attention for every terminal under a group in VS Code or with `treety attention set` and `treety attention clear`. Groups with both marked and unmarked terminals offer both actions. The VS Code actions are now labeled **Mark attention** and **Clear attention**. Opening a terminal clears its mark even if the window hasn't picked up a recent CLI change.
- a6db0ac: Rename `treety link` to `treety uri` and `TREETY_TERMINAL_LINK` to `TREETY_SESSION_URI`. In the core API, rename `TreeTYTerminalContext.terminalLink` to `sessionUri` and `treeTYTerminalLinkEnvironmentName` to `treeTYSessionUriEnvironmentName`. These are breaking API renames without legacy aliases. Recreate hosted terminals after updating so they receive the new environment variable, and update integrations to use the new command or variable.
  
  Preserve the opaque host-provided URI for the current live session. Keep VS Code's Copy terminal link action and URI handling unchanged, and use sentence case consistently for extension command labels. The skill routes terminal-link work to the VS Code reference for migration and session lifetime details.

### Patch Changes

- ced247d: Add window-routed links for live local VS Code terminal sessions. Copy links from TreeTY or read the current terminal's injected `TREETY_SESSION_URI` environment value. Links focus only the matching loaded configuration, node, and live session, and remain valid when VS Code recovers that session after an extension reload. Stopped or stale targets never launch a replacement process.
  
  Expose optional terminal links in the shared host environment and coalesce concurrent pending terminal launches while VS Code resolves the link. Cancel pending launches on stop, removal, restart, and disposal so a delayed URL cannot create an orphan terminal.
- ff5d2bb: Keep stopped and failed `onOpen` terminals stopped when unrelated terminals are removed or definitions are edited. Config reconciliation starts only newly added `onOpen` terminals or terminals whose resolved policy changes to `onOpen`, preserving running sessions and normal tree-opening behavior.
- 778d6d6: Recover new VS Code terminal sessions through random native-title tokens and scoped files in extension global storage while keeping TreeTY labels plain. Coordinate launches for each leaf across windows and retry discovery on terminal events, opening a leaf, or Refresh. Active window owners and matching local terminals block replacement. Treat saved PIDs as advisory and allow explicit forgetting of unresolved sessions without an active owner. Retired identities keep their tokens while clearing owner and PID fields.
  
  Verify new window owners through a local socket handshake so reused extension-host PIDs don't block replacement. If endpoint startup fails, keep launches and recovery available through conservative PID checks and retry startup on later ownership writes. Bound concurrent recovery-file reads and reuse unchanged record contents. Honor an exit status already exposed during disposal when its close event hasn't arrived, while preserving live handles without inferring shutdown.
  
  Preserve identity after native User closes, which can also mean transfer, until explicit forgetting or recovery. TreeTY Stop and confirmed process exits clear it. Use the originating window's recorded shutdown settings to retire unowned sessions automatically when persistence was disabled, or when revival was set to never and the recorded process has exited. Await outstanding session operations and cleanup during extension deactivation. Retired tokens have no time-based expiry and remain recognizable if a native tab returns late. Use the shared filesystem storage path supplied by the Node extension host for both `file` and `vscode-userdata` URIs. Keep the tree available if that path is unavailable, while disabling new launches. Adopt sessions discovered after engine startup without replacing an existing session or a pending launch. Historical unmarked terminals with missing creation identity remain untouched.
- 6f9a484: Use consistent theme-aware status dots and a delayed native activity spinner. Track shell commands and explicit activity reports separately from terminal lifetime, preserve session-scoped activity across reloads, and mark long-command completion for attention. Add global and per-terminal animation preferences without changing execution or attention. Provide generic reporter registration and busy/idle work reports, guarded by terminal runtime, reporter identity, process ID, and optional metadata.
