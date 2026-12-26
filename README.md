# TreeTY

TreeTY turns terminal sessions into a persistent, hierarchical workspace. Its first adapters are a VS Code extension and the `@treety/cli` package, while its core engine has no host dependencies.

## Install a local build

Local builds are the primary development workflow. You can run the latest checkout without waiting for a Marketplace release. npm and Marketplace publishing remain available for occasional releases.

The one-command packaging and installation helpers support macOS and Linux. Requirements: Node.js 22 or newer, the pnpm version declared in `package.json`, and VS Code's `code` command on your `PATH`. On macOS, run "Shell Command: Install 'code' command in PATH" from VS Code's Command Palette if needed.

Clone the repository, then run one command to install dependencies, build, package, and install TreeTY:

```sh
git clone https://github.com/aaronccasanova/TreeTY.git
cd TreeTY
pnpm install:snapshot
```

The installer checks for `code`, runs `pnpm install --frozen-lockfile`, builds the core and extension, packages a timestamped VSIX under `artifacts/`, and runs `code --install-extension <artifact> --force`. The CLI is bundled from the same checkout as the extension. No separate CLI installation or npm publication is needed.

Run "Developer: Reload Window" after installation. TreeTY provides its bundled CLI in new and restored integrated terminals, including ordinary VS Code terminals. Its persistent `PATH` entry points to a stable copy in extension storage, refreshed when TreeTY activates. Reloads, full restarts, and later updates keep that path working. Recreate terminals opened before this persistent CLI was installed once to pick up the stable path. The CLI still requires Node.js 22 or newer on `PATH`.

After pulling changes or editing a feature locally, rerun `pnpm install:snapshot`. Snapshot timestamps distinguish artifact filenames without changing source package versions. To keep using local snapshots, disable auto-update for TreeTY in VS Code's Extensions view so a later Marketplace release does not replace your local build.

If you previously installed `@treety/cli` globally, you can remove that installation with the package manager you used, such as `pnpm remove --global @treety/cli` or `npm uninstall --global @treety/cli`. First verify `treety help` in a new VS Code terminal. Outside VS Code, you can still use the standalone CLI described below.

### Windows local builds

The Node packaging helper does not currently support Windows command launchers. From PowerShell, use the equivalent individual commands below. This Windows sequence has not been tested by this change.

```powershell
pnpm install --frozen-lockfile
pnpm --filter @treety/core run build
pnpm --filter treety run build
New-Item -ItemType Directory -Force artifacts | Out-Null
pnpm --filter treety exec vsce package --no-dependencies --out ../../artifacts/treety-local.vsix
code --install-extension artifacts/treety-local.vsix --force
```

Reload VS Code and create new terminals afterward. This fallback reuses `artifacts/treety-local.vsix` rather than creating timestamped snapshots.

## MVP behavior

- Render nested groups and terminal leaves in a dedicated Activity Bar view.
- Inherit working directories, project directories, environment variables, shell settings, and restart policies through the tree.
- Keep opaque stable node IDs independent from human-readable names.
- Store optional freeform JSON metadata on any group or terminal.
- Create native VS Code terminals lazily and reveal an existing terminal when its leaf is selected.
- Reattach identifiable terminals restored by VS Code and pause replacement when a saved session remains unresolved.
- Track stopped, starting, idle, running, and failed states.
- Support interactive shells and direct startup commands.
- Load workspace trees from `.treety/tree.json` alongside a separately manageable global tree.
- Manage tree structure from either the VS Code tree or the `treety` command.
- Serialize tree and local-state mutations with cooperative locks and atomic replacement.
- Show theme-aware status dots, delayed native activity, and independent attention.
- Track shell command completion and explicit activity reports with per-terminal animation controls.
- Resume linked Pi, Codex CLI, and Claude Code sessions through optional integrations.
- Optionally add explicitly configured project directories to VS Code Explorer and Source Control.

## Architecture

```text
packages/core
  configuration parser and validation
  transactional tree and local-state storage
  immutable tree creation, mutation, and validation
  inheritance and path resolution
  session lifecycle state machine
  host-neutral TerminalHost interface

packages/cli
  local and global configuration discovery
  group and terminal creation
  list, inspect, configure, rename, order, metadata, attention, and remove commands

packages/pi
  Publishable TypeScript Pi extension
  session resume setup and lifecycle attention signaling
  minimal local Pi API types with no Pi runtime dependency

packages/codex
  Codex CLI plugin with lifecycle hooks and session linking

packages/claude
  Claude Code mod with lifecycle hooks and local link commands

packages/vscode
  TreeDataProvider adapter
  vscode.Terminal host implementation
  local and global configuration discovery
  tree management commands and native workspace integration
```

The core package controls behavior. A host adapter controls rendering, process creation, persistence discovery, and user interaction. This boundary leaves room for another IDE, an external-terminal bridge, or a standalone application without changing the tree model.

## Agent skill

TreeTY includes an agent skill for managing terminal trees through the CLI, understanding how CLI changes synchronize with VS Code, and building integrations with the core package.

Install it from this repository with the open `skills` CLI:

```sh
npx skills add aaronccasanova/TreeTY --skill treety
```

Add `--global` to make the skill available across projects. The installer can target Codex, Claude Code, Cursor, and other compatible agents.

## Terminal links

Use **Copy terminal link** on a running TreeTY terminal to get a URL for notifications and other clickable messages. Run `treety uri` inside that terminal, or read `TREETY_SESSION_URI`, to get its host-provided session URI. VS Code routes the link to its originating window. TreeTY validates the configuration, node, and live session before focusing the native terminal and clearing attention. A stale link never launches a replacement process.

Local desktop VS Code and Insiders are supported. Links survive extension reloads when the same native session is recovered. Closing or restarting the terminal requires a new link. Keep the returned URL unchanged. See [notification examples and lifecycle details](packages/vscode/README.md#link-to-a-live-terminal).

## CLI

The VS Code extension includes the `treety` executable and exposes it in new integrated terminals. Prefer this copy when working in VS Code, as it comes from the same source revision as the extension. The packages keep independent release versions.

Outside VS Code, the publishable `@treety/cli` package remains available. Run a command without installing it globally:

```sh
pnpm dlx @treety/cli init
```

For a pinned project version, install it as a development dependency:

```sh
pnpm add --save-dev @treety/cli
pnpm exec treety init
```

Once the executable is available, the management workflow is:

```sh
treety init
treety add group "Services" --id services --cwd services --project-dir ..
treety add terminal "API server" --id api-server --parent services --cwd api -- pnpm dev
treety add terminal "API shell" --id api-shell --parent services --cwd api
treety list
treety rename api-server "Development API"
treety configure api-server --project-dir ../.. --env PORT=3000
treety metadata set api-server '{"owner":"platform","tags":["api"]}'
treety metadata set-path api-server /integrations/example/id '"example-123"'
treety configure api-server -- pnpm dev
treety move api-server --before api-shell
treety attention set api-server
treety attention clear services
treety remove api-server --yes
```

Commands use `.treety/tree.json` in the current workspace. If there is no local tree, TreeTY falls back to `$XDG_CONFIG_HOME/treety/tree.json` or `~/.config/treety/tree.json`. Pass `--global` to target the global tree explicitly, or `--config <path>` to target any configuration file.

Node IDs are unique within one configuration. A persistent node is identified by its configuration file path and node ID together, so local, global, and custom trees may reuse the same ID without conflict.

## Configuration

TreeTY reads `.treety/tree.json` from the workspace root. The CLI falls back to `$XDG_CONFIG_HOME/treety/tree.json` or `~/.config/treety/tree.json` when a workspace does not have a local tree. The VS Code extension shows explicit local and global roots together by default, so either scope can be managed without changing windows. A VS Code window with no open folder loads the global tree directly, with relative directories resolved from the user's home directory.

You can create the global file with `TreeTY: Initialize global tree` or `treety init --global`.

`tree.json` remains the declarative source of truth. TreeTY stores mutable local state beside it:

```text
.treety/
  .gitignore
  tree.json
  state.json
```

`state.json` records `needsAttention` values and registered runtime sessions by terminal node ID. Activity is scoped to each runtime session, while attention belongs to the persistent node. Default values are omitted, deleted node IDs are pruned during later mutations, and the scoped `.treety/.gitignore` excludes state, lock, and temporary files. A custom config such as `review.json` uses `review.state.json` in the same directory.

```json
{
  "version": 1,
  "nodes": {
    "api-server": {
      "needsAttention": true
    }
  }
}
```

TreeTY serializes every owned `tree.json` and `state.json` mutation with a bounded cooperative lock. It rereads the latest document after locking, validates the complete semantic result, and atomically replaces the destination. Concurrent CLI and VS Code mutations therefore preserve one another.

Example configuration:

```json
{
  "version": 1,
  "defaults": {
    "restartPolicy": "manual"
  },
  "tree": [
    {
      "kind": "group",
      "id": "services",
      "name": "Services",
      "cwd": "services",
      "projectDir": "..",
      "metadata": {
        "owner": "platform"
      },
      "children": [
        {
          "kind": "terminal",
          "id": "api",
          "name": "API server",
          "cwd": "api",
          "command": {
            "executable": "pnpm",
            "args": ["dev"]
          }
        },
        {
          "kind": "terminal",
          "id": "api-shell",
          "name": "API shell",
          "cwd": "api"
        }
      ]
    }
  ]
}
```

Relative `cwd` values resolve from the nearest ancestor. Terminal leaves without `command` use the host's default interactive shell. Command leaves launch the configured executable directly with its argument array.

`projectDir` is an optional project root that inherits independently from `cwd`. An absolute value remains unchanged. A relative value resolves from the node's resolved working directory. Host adapters can use this value for project-level integrations without assuming that a terminal starts at the project root.

Node IDs are stable machine identities. TreeTY generates opaque UUIDs for new nodes unless `--id` supplies an explicit value. Renaming a node changes only its human-readable name. Existing name-based IDs remain valid.

`metadata` accepts any JSON value and does not inherit. TreeTY treats it as an opaque value and replaces it atomically rather than applying ambiguous deep-merge rules.

Use `metadata set-path` and `metadata clear-path` for targeted JSON Pointer updates. Missing object parents are created, unrelated metadata is preserved, and incompatible traversal fails without changing the file.

`restartPolicy` supports:

- `manual` (default): Recover a hosted session when available. Otherwise, wait for an explicit open or restart request.
- `onOpen`: Recover the session or launch it when the host opens the tree.

Environment values inherit and merge. A `null` value removes the variable from the launched terminal environment.

Host adapters inject a standard terminal context built by `@treety/core`: `TREETY_CONFIG_FILE`, `TREETY_CONFIG_SOURCE`, `TREETY_NODE_ID`, `TREETY_NODE_METADATA`, `TREETY_SESSION_ID`, and optional `TREETY_SESSION_URI`. The CLI uses this context to target the active config and leaf without positional arguments. Explicit `--global`, `--config`, positional IDs, and `--node` selectors take precedence. `TREETY_SESSION_ID` identifies one runtime terminal instance and can change when that terminal is recreated; `TREETY_NODE_ID` remains stable. Metadata in the environment is a launch-time snapshot, while `treety metadata get` reads the current configuration.

## VS Code workflow

Use the search button in the TreeTY title bar or **TreeTY: Search nodes** in the Command Palette to find groups and terminals across current local and global trees, including collapsed groups. Results show their ancestry and directories so identical names remain distinguishable. Enter reveals and expands a group, or opens and focuses a terminal. Escape closes search without changing the tree.

Search accepts abbreviations (`pst` for "Payments service tests"), small typos (`paymnets`), and terms spread across fields (`payments tests`, `platform nightly`). Matching ignores case and accents. Names take priority over ancestry, directories, and descriptive metadata. VS Code applies its native ordering to name matches, with TreeTY ranking the remaining results. Filtering is immediate, and results update when configuration changes.

Searchable metadata is limited to string values or arrays of strings in `title`, `description`, `summary`, `tags`, `labels`, `owner`, `project`, `service`, `category`, and `aliases`. Group descriptions and tags also help find descendants. Environment values, commands, nested metadata objects, and integration session data are not indexed. Metadata text is bounded to keep large configurations responsive.

Select a local root, global root, or group, then use the view title controls to create a terminal or group at that location. `+` always means terminal, and `new folder` always means group. The selected destination is repeated in the create prompt. The same create actions are available inline and from root and group context menus.

Terminal rows open or reveal their native terminal when selected. Hover controls expose delete followed by an actions gear, which stays at the far right. Group hover controls expose create terminal, create group, delete, and actions. The gear provides every action for the node, including delete, group creation shortcuts, and applicable terminal session actions; the context menu remains available. Context menus use concise action names, while the Command Palette groups the same commands under TreeTY. Configure edits working directory, project directory, environment, metadata, and restart policy without opening JSON. Stop closes the native terminal while preserving its entry for a later restart. Deleting a group confirms the descendant count and closes running terminals in that subtree. A valid CLI or file edit that removes a leaf also closes its matching live terminal.

Move uses a searchable, collapsible representation of the tree with inline controls on each destination. The tree starts fully expanded. As in the TreeTY sidebar, its top-right collapse control first collapses groups while keeping the root open, then collapses the root on the next click. When no top-level groups are expanded, it closes the root immediately. The collapse and expand controls clear any active search. The expand control opens every group. Insert above or below any node, or move inside a root or group. The editor stays to one row per node and supports terminals, whole groups, and cross-group moves. Watched configuration changes reconcile only the affected tree. Existing sessions survive moves, renames, metadata changes, and launch-setting changes. Removed leaves close their matching sessions.

Attention is independent from stopped, starting, idle, running, and failed status. Known activity displays a native spinner after one second. Ordinary shell commands lasting at least five seconds mark completion attention, and explicit reporters can supply their own activity and completion signal. Configure animation globally with `treety.activityAnimation` or per terminal through **Configure > Activity animation**. See [status, activity, and attention](packages/vscode/README.md#status-activity-and-attention) for shell integration requirements and accessibility settings.

Use **Mark attention** or **Clear attention** from the actions gear or right-click menu on a terminal or group. The CLI equivalents are `treety attention set <node-id>` and `treety attention clear <node-id>`. A group action applies to all terminals in the group and its subgroups. The `!` stays on each ancestor while any descendant needs attention. Opening or revealing one terminal clears only its mark.

### Recover native terminals

New TreeTY terminals carry a random recovery token in their native VS Code title, while the TreeTY view keeps the plain configured name. A scoped record in the extension's global storage directory lets TreeTY recognize that terminal after VS Code reconnects without its original creation environment. Each token has its own exclusively created file, and a lock for each leaf coordinates launches across windows sharing the same host and tree scope. Renaming a TreeTY entry updates its tree label. The existing native title retains its token, and the next launch uses the new name.

New owner records use a local socket handshake to identify the running extension activation, so a reused extension-host PID can't impersonate it. If the endpoint can't start, launches and recovery use conservative PID checks and retry the endpoint on later ownership writes. This fallback can retain a block after PID reuse. Recovery scans bound concurrent reads and reuse unchanged record contents. Retained token files still accumulate, preserving recognition of late native handles.

If a saved session cannot be identified, TreeTY pauses automatic replacement. Open the leaf or run **TreeTY: Refresh** to retry discovery. A known active window owner or matching local terminal blocks replacement. A saved PID alone is advisory. Without an active owner, opening the leaf offers **Forget previous session and start**, even if that PID is still alive. Use this only after closing the old terminal in every window. Forgetting clears the saved owner and PID while retaining the token to recognize a late restored tab. It doesn't close any terminal, and VS Code may still restore an old tab later.

VS Code reports the same close reason for its trash action and a terminal transfer, so reopening after a native close may need this confirmation even when the old PID has exited. TreeTY's **Stop** action and confirmed process exits clear the saved session. Shutdown cleanup uses the originating window's recorded settings: an unowned session is retired automatically when terminal persistence was disabled, or when process revival was set to `never` and its recorded PID has exited. Reopening then needs no confirmation. Retired tokens have no time-based expiry, so TreeTY can recognize a late restored tab.

Historical terminals with neither creation identity nor a recovery token cannot be recovered automatically. Missing or corrupt records limit duplicate prevention. TreeTY uses the shared filesystem path supplied by the Node extension host, including storage with `file` or `vscode-userdata` URIs. If that path is unavailable, the tree remains usable and new launches are blocked. See [terminal recovery](packages/vscode/README.md#recover-terminals-after-reload) for storage scope, asynchronous title recovery, and unavailable-storage behavior.

## Agent integrations

An agent can ask a question and keep working. See [activity and attention](docs/integrations/activity-and-attention.md) for the expected states and what each integration reports today.

### Pi integration

Install the Pi extension from a stable local TreeTY checkout using its absolute path:

```sh
pi install /path/to/TreeTY
```

Pi loads the extension directly from that checkout. After pulling source changes, run `/reload` in each existing Pi session, or start a new session. No Pi package reinstall or build is needed for source-only updates. See the [Pi installation guide](packages/pi/README.md#install-from-a-local-checkout) for migration from npm, alternate sources, and the separate CLI/VS Code refresh requirements.

Run `/treety-link` inside a TreeTY terminal to resume the current Pi session, show activity, and mark completion. Pass `/treety-link --features resume,activity` to skip attention, or `/treety-link --features activity` to keep a custom launcher as well. Each call replaces the selection. The `treety_link` tool accepts an optional array such as `{"features":["activity"]}`. `/treety-setup` remains an alias.

Use `/treety-unlink` or `treety_unlink` to remove the link while keeping the terminal, custom startup settings, and conversation. Update the Pi extension, CLI, and host together before selecting features. See the [Pi guide](packages/pi/README.md#link-and-unlink-sessions) for feature behavior and [custom launcher metadata](packages/pi/README.md#use-a-custom-launcher).

### Codex integration

Load the [TreeTY Codex plugin](packages/codex/README.md) and trust its hooks. Put the current session ID and selected features under `metadata.integrations.codex` to enable reporting without submitting a prompt. The plugin tracks work from prompt submission through completion or interruption. It also tracks manual compaction.

### Claude Code integration

Load the [TreeTY Claude Code mod](packages/claude/README.md) with `claude --plugin-dir /path/to/TreeTY/packages/claude`. Use `metadata.integrations.claude` or run `/treety-link`, `/treety-link --features activity,attention`, or `/treety-unlink` locally. Keep the mod available on resume by configuring its path in the terminal environment.

### Configure an integration from a launcher

For either plugin, use the actual session ID and the complete set of features you want. For example, an activity-only terminal keeps its launch command, working directory, and manual attention marks.

```json
{
  "metadata": {
    "integrations": {
      "codex": { "sessionId": "<session-id>", "features": ["activity"] }
    }
  }
}
```

Replace `codex` with `claude` for Claude Code. Add `attention` to clear marks on work and set them on completion. Add `resume` to let the matching session fill an empty startup command for future launches. To resume on the first launch, supply the command in the terminal definition. Update the host, bundled CLI, and plugin together. See [integration events](packages/cli/README.md#link-a-terminal-integration) for feature selection, link ownership, and session guards.

## Workspace directories

Opening a terminal can also add its explicitly configured project directory to the VS Code workspace. This makes the directory visible in Explorer and lets VS Code's native Source Control integration discover its repository. `TreeTY: Explorer Directory Sync` defaults to `never` and also supports `prompt` or `always`. Every group and terminal exposes an explicit Add directory to VS Code workspace action. Terminal actions prefer a configured project directory, then the live current working directory, then a configured working directory. Groups without their own directory offer a filterable list of resolved descendant directories. Directory configuration uses the same filterable path field and collects every live descendant CWD for groups. The confirmation shows the exact absolute path before changing the workspace.

`TreeTY: Global Tree Visibility` shows the global root first, followed by local roots, by default. It can instead use the global tree only as a fallback or hide it when folders are open. Empty VS Code windows always show the global root.

Adding the first folder to an empty VS Code window can restart the extension host. TreeTY can reattach an identifiable persisted terminal afterward, using its saved recovery token when creation metadata is unavailable.

## Development

Use `pnpm install:snapshot` for the complete local installation workflow above. To install dependencies and run checks without changing your VS Code installation:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
```

Open the repository in VS Code, select "Run Extension" from the Run and Debug view, then open the TreeTY Activity Bar container in the Extension Development Host.

Recovery regression tests exercise production host and engine code with restored terminals that expose an empty creation environment, including delayed title restoration. Isolated desktop checks passed on macOS with VS Code 1.146.0. Window reload preserved the same token, session, and process. Full quit and reopen with default revival preserved the token and session with a new process. With persistence disabled, quit and reopen created one replacement with a new token, session, and process. All three recovered before Refresh and ended with one native terminal and one state entry. Deactivation waits for session operations and cleanup before the extension host exits. Earlier window reload checks with persistence enabled and disabled also passed on VS Code 1.109.5.

Separate-window closure was checked with both persistence settings. Disabled persistence allowed one replacement. Default `onExit` retained an unresolved record without an active owner, preserving the explicit Forget choice. Native detach/attach preserved the token and process across windows. Quitting afterward and reopening the destination revived that token with a new process while the saved record still held the original `User` close and dead PID, confirming why automatic replacement remains guarded.

To verify recovery in a disposable Extension Development Host with terminal persistence enabled:

1. Create an `onOpen` terminal, show its terminal panel, record its native title suffix, and confirm that its TreeTY label contains only the configured name.
2. Reload that window. Confirm that the leaf reveals the original terminal without increasing the terminal count, then check shell activity and close handling.
3. Create another terminal and rename its TreeTY entry. Confirm that the tree label changes, the existing native suffix survives, and a later restart uses the new name.
4. Open the same tree in another window and confirm that opening a leaf with a live session elsewhere does not launch a duplicate.
5. Remove a suffix using VS Code's native rename action, then reload. If VS Code also drops the creation metadata, confirm that automatic replacement pauses. Close the old terminal before using **Forget previous session and start** for an unresolved session.
6. Quit and reopen VS Code with terminal revival enabled. Confirm that a new shell PID does not discard the saved token, and use Refresh if a restored title arrives late.

After dependencies are installed, package a snapshot without installing it:

```sh
pnpm package:snapshot
```

This builds the required core package and extension, then writes an artifact such as `artifacts/treety-0.1.8-snapshot.20261113T221530123Z.vsix`. The command prints its exact installation command. The timestamp identifies the artifact only. The version embedded in the VSIX remains the version in `packages/vscode/package.json`.

Use `pnpm package` for `artifacts/treety-<version>.vsix`, or `pnpm package:pre-release` for a Marketplace pre-release artifact. Neither command installs the extension or publishes anything.

Keep adding Changesets for shipped changes. Local builds do not require merging the generated `Version Packages` PR. Merge that PR when a published release is wanted. The core library, CLI, optional integrations, and VS Code extension remain independently versioned.

VS Code pre-releases use odd minor versions (`0.1.x`, `0.3.x`, etc). Stable releases use even minor versions (`0.2.x`, `0.4.x`, etc). Pre-release status is stored in the VSIX manifest rather than a SemVer suffix.

See [RELEASING.md](RELEASING.md) for the optional npm and VS Code Marketplace release workflow.
