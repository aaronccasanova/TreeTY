# TreeTY CLI

The `@treety/cli` package exposes the `treety` command. It manages the same tree configuration consumed by TreeTY's host adapters.

## Use the bundled CLI in VS Code

The TreeTY VS Code extension includes this CLI from the same source revision and adds it to new integrated terminals' `PATH`. Run `treety help` directly there. No global or project CLI installation is needed, and updating the extension updates its bundled CLI. Package release versions remain independent.

After installing or rebuilding the extension, run "Developer: Reload Window" and create new terminals. Existing terminals retain their old environment. The CLI requires Node.js 22 or newer on `PATH`.

You can remove a previous global installation with the package manager that installed it (`pnpm remove --global @treety/cli` or `npm uninstall --global @treety/cli`) after checking `treety help` in a new VS Code terminal.

## Use the standalone CLI outside VS Code

Run it without a global installation:

```sh
pnpm dlx @treety/cli init
```

For a version pinned to your project:

```sh
pnpm add --save-dev @treety/cli
pnpm exec treety init
```

Global installation remains available, but is not required:

```sh
pnpm add --global @treety/cli
treety init
```

The package name is scoped, while the executable remains `treety`.

## Link to the current terminal

Run `treety uri` inside a TreeTY terminal to print its host-provided `TREETY_SESSION_URI` unchanged. The command does not open the URI and accepts no target selectors. This optional value identifies the current live session, not the persistent terminal definition. The VS Code adapter currently supplies it for local desktop windows. See the [VS Code terminal-link guide](../vscode/README.md#link-to-a-live-terminal) for availability and session lifetime.

Migrate `treety link` to `treety uri` and `TREETY_TERMINAL_LINK` to `TREETY_SESSION_URI`. The old command and variable are no longer supplied. Recreate hosted terminals after updating the extension so their environment uses the new name.

Remote windows are not supported. Ordinary VS Code terminals do not receive a TreeTY session link. For an older TreeTY terminal in a local window, recreate it once to receive the environment value or use **Copy terminal link** in the UI. See the [VS Code link guide](../vscode/README.md#link-to-a-live-terminal) for notification integration and lifecycle limits.

## Commands

```sh
treety init
treety add group "Services" --id services --cwd services --project-dir ..
treety add terminal "API server" --id api-server --parent services --cwd api -- pnpm dev
treety list
treety configure <node-id> --project-dir ../.. --env PORT=3000
treety metadata set <node-id> '{"owner":"platform","tags":["api"]}'
treety metadata set-path <node-id> /build/target '"release"'
treety configure <node-id> -- pnpm dev
treety move <node-id> --before <sibling-id>
treety attention set api-server
treety attention clear services
```

TreeTY uses `.treety/tree.json` in the current workspace. If that file does not exist, commands fall back to the global tree at `$XDG_CONFIG_HOME/treety/tree.json` or `~/.config/treety/tree.json`.

Use `--global` to select the global tree explicitly, or `--config <path>` to select any other config. These selectors override terminal-injected config context:

```sh
treety metadata set <node-id> '{"owner":"platform"}' --global
treety metadata set <node-id> '{"owner":"platform"}' --config ../shared/tree.json
```

Run `treety help` for the command list, or `treety <command> --help` for its accepted options.

New nodes receive opaque UUIDs unless `--id` supplies an explicit stable ID. Names remain freely renameable display values. IDs are unique within one config, so the complete persistent identity is the config file path plus node ID.

Inside a terminal created by a TreeTY host adapter, `treety current`, `treety configure`, `treety rename`, and `treety metadata` can infer the current configuration and node from the standard injected environment. `TREETY_SESSION_ID` identifies the runtime terminal instance, while `TREETY_NODE_ID` identifies its persistent leaf.

Tree and attention mutations use bounded cooperative locks and atomic replacement, so concurrent TreeTY commands preserve one another. Local attention lives in `.treety/state.json`; a custom config such as `review.json` uses `review.state.json`.

Use `move --before <sibling-id>` or `move --after <sibling-id>` for explicit ordering. Use a command after `configure ... --` to set a terminal startup command, or `--clear-command` to remove it. `metadata set-path` and `metadata clear-path` apply targeted JSON Pointer changes.

Use `treety attention set <node-id>` or `treety attention clear <node-id>` on a terminal or group. An explicit group ID, positional or supplied with `--node`, targets every current terminal in that group and its subgroups in one state update. Empty groups are a no-op. Omitting the ID inside a TreeTY terminal targets only the current terminal.

## Guard configuration changes

When a script reads a node before deciding what to change, use `treety show --revision`. It returns a JSON object with the stored `node` and an opaque `revision` string. Pass that string to `configure --if-revision` to check the snapshot without putting the node's environment or other settings on the command line.

```sh
revision="$(treety show --revision | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).revision')" || exit 1
treety configure --if-revision "$revision" --metadata-path /build/target --metadata '"release"' -- make release
```

This changes the startup command and one metadata value together. Use `--metadata-path <pointer>` with `--metadata <json>` or `--clear-metadata` to preserve sibling values. Without a path, either operation affects all metadata on that node.

You can also pass the complete JSON from plain `treety show` as `configure --if-node <json>`. That comparison ignores object property order. Choose one snapshot guard per command. TreeTY checks it while holding the configuration lock. If the stored node has changed, the entire update fails without writing. Read the node again and reconsider the update before retrying.

Use `configure --session <host-session-id>` to require a live session for that terminal. This check works alone or with either snapshot guard.

## Use the CLI from scripts

Run `treety <command> --help` or `treety help <command>` for that command's usage and accepted options. `treety help` lists all commands.

Quote node IDs supplied by shell variables. An explicitly empty ID fails instead of targeting the current terminal. Omitting the ID still selects `TREETY_NODE_ID` where the command supports terminal context. The shell removes an unquoted empty variable before TreeTY receives it, so quoting remains necessary.

A value beginning with a dash requires the `=` form, for example `--shell-arg=-l` or `--node=-example`. Repeated `--env`, `--unset-env`, `--delete-env`, and `--shell-arg` options retain all values. Arguments after `--` belong to the terminal startup command and aren't interpreted as CLI options. Existing tree configuration validation still applies to the command.

Every mutation command accepts `--json`. Without it, the existing human-readable messages remain unchanged. JSON receipts have these shapes:

| Commands | Receipt |
| --- | --- |
| `init` | `{ "configFilePath": "...", "config": { ... } }` |
| `add`, `rename`, `configure`, `move`, and `metadata` mutations | `{ "configFilePath": "...", "node": { ... } }` |
| `remove` | `{ "configFilePath": "...", "removedNodeIds": ["..."] }` |
| Terminal `attention` and `report` | `{ "configFilePath": "...", "nodeId": "...", "state": { ... } }` |
| Group `attention` | `{ "configFilePath": "...", "nodeId": "...", "terminalNodeIds": ["..."], "needsAttention": true }` |

For group attention, `nodeId` identifies the group. `terminalNodeIds` lists all targeted terminals, including those already in the requested state. `needsAttention` is the requested value. Groups have no stored attention of their own.

`node` is the stored node from that mutation, including a generated ID for `add`. `removedNodeIds` includes descendants. `state` is the node's returned local state, including any runtime sessions and activity. An empty state is `{}`. Receipts use the mutation's result rather than a second read, so a later writer cannot change the reported snapshot. They do not combine configuration and runtime state into a single transaction.

```sh
treety add terminal "Build" --json -- pnpm build
treety configure --node "$NODE_ID" --json --cwd build
treety remove --node "$NODE_ID" --yes --json
```

A successful mutation prints one JSON object to stdout. Errors still print `TreeTY: <message>` to stderr and exit with status 1. `--json` does not bypass `remove --yes` or `init --force` confirmation requirements.

## Report activity and attention

Use `treety report` in a live terminal to change activity, attention, or both. Omit a flag to leave that signal and its reporter unchanged. When you supply both flags, TreeTY checks both reporters and writes the changes together. For example, a build can ask for attention while it keeps running.

```sh
treety report --reporter build --pid "$$" --activity register --attention register
treety report --reporter build --pid "$$" --activity busy --attention clear
treety report --reporter build --pid "$$" --attention set
treety report --reporter build --pid "$$" --activity idle
treety report --reporter build --pid "$$" --activity unregister --attention unregister
```

| Flag | Actions | Scope |
| --- | --- | --- |
| `--activity` | `register`, `busy`, `idle`, `unregister` | One live terminal session |
| `--attention` | `register`, `set`, `clear`, `unregister` | The terminal node across sessions |

The config, node, and session default to the terminal environment. Use `--node` and `--session` to select a terminal and its live TreeTY session explicitly. A missing or retired session fails the report. Choose a stable reporter ID and the PID of the process that owns the work. In the example, `$$` identifies the shell. Use `--pid parent` when that process runs the CLI directly.

Each session tracks the two reporters independently. Registering replaces the previous reporter for that signal. Activity starts idle. Registering or unregistering attention preserves the mark. For manual changes to a terminal or group, use `treety attention set` or `treety attention clear`.

After registration, the reporter ID and PID must match to update a signal. Use `--register-if-missing` with `busy`, `idle`, `set`, or `clear` to claim an unregistered signal on the first update. It cannot replace an existing reporter. You can unregister the other signal in the same report.

Two optional guards protect reports based on metadata.

- Pass `--metadata-path /build/id` during registration to require the JSON Pointer value to match `--reporter`. TreeTY remembers the path and checks it on subsequent updates. A matching reporter can unregister after the metadata is removed.
- Pass `--if-metadata "$snapshot"` to compare the full JSON value from `treety metadata get` for one report. To compare only part of the metadata, use `--if-metadata-at /build/target --if-metadata '"release"'`. Changes outside that path do not block the report. A missing value compares as `null`.

By default, unregistering releases only the matching reporter ID and PID. For a process handoff, `--unregister-by-path` allows cleanup across PIDs. Supply an `unregister` action and the original `--metadata-path`. Its current value must match the caller's `--reporter`. Registrations at other paths stay intact.

Migrate `treety activity <action>` to `treety report --activity <action>` and `treety attention report <action>` to `treety report --attention <action>`. To clear a mark when work starts, register both signals and pass `--activity busy --attention clear`. To preserve the mark, omit `--attention`. Update the CLI and host together so older state writers cannot discard reporter fields.

Use the following commands to override activity animation for one terminal.

```sh
treety configure <node-id> --activity-animation off
treety configure <node-id> --activity-animation on
treety configure <node-id> --clear-activity-animation
```
