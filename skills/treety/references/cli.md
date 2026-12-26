# TreeTY CLI reference

Use `@treety/cli` to inspect and mutate TreeTY configuration. It exposes the `treety` executable and requires Node.js 22 or newer.

## Choose a runner

Inside VS Code, prefer the `treety` executable provided by the TreeTY extension:

```sh
treety help
```

The extension prepends its bundled CLI directory to new integrated terminals' `PATH`, keeping the CLI on the same source revision as the extension. Node.js 22 or newer is still required. After updating the extension, reload the window and recreate terminals to receive its current environment. Do not replace this copy with a published npm version merely because the CLI and extension have different package version numbers.

Outside VS Code, prefer an installed, project-pinned executable when available:

```sh
pnpm exec treety help
```

Otherwise run the published package without installing it globally:

```sh
pnpm dlx @treety/cli@latest help
```

With npm tooling, use:

```sh
npx --yes @treety/cli@latest help
```

Use the same runner consistently for the remaining examples, replacing `treety` when necessary.

Use `treety <command> --help` or `treety help <command>` for scoped options on versions that support them. Before using mutation receipts below, check that `treety add terminal --help` shows add-specific usage and lists `--json` among that command's options. Older versions may print global help, where `list --json` does not establish mutation support. If the installed CLI lacks it, use the existing text/list workflow or an authorized upgrade.

## Resolve configuration scope

Run both path and list commands before a mutation:

```sh
treety config path
treety list
```

The scope precedence behaves as follows:

1. Use an explicit `--config <path>`.
2. Otherwise use `--global` when supplied.
3. Otherwise use `TREETY_CONFIG_FILE` when running inside a hosted TreeTY terminal.
4. Otherwise use `<current-directory>/.treety/tree.json` when it exists.
5. Otherwise use `$XDG_CONFIG_HOME/treety/tree.json` or `~/.config/treety/tree.json` when it exists.
6. If neither exists, resolve the local path and require `treety init` before other operations.

Override discovery with exactly one of:

```sh
treety config path --global
treety config path --config /absolute/path/to/tree.json
```

Use `--global` on every command intended for the global tree. Use `--config <path>` on every command intended for a custom file. Do not combine the two flags.

Node IDs are unique within one configuration. Treat the config file path and node ID together as the persistent identity. Different local, global, or custom configs may contain the same node ID.

Initialize a local or global tree:

```sh
treety init
treety init --global
```

Do not use `--force` unless replacing an existing tree is explicitly authorized.

## Inspect the tree

Render names and stable node IDs:

```sh
treety list
```

Read the full configuration as JSON when inherited settings or startup commands matter:

```sh
treety list --json
```

Use IDs shown in square brackets by the text view for later mutations.

Inside a TreeTY terminal, inspect its exact config and node definition:

```sh
treety current
treety show
```

`TREETY_NODE_ID` supplies the default node target. A positional node ID or `--node <node-id>` takes precedence. Outside a TreeTY terminal, pass a node ID explicitly. Quote shell variables, for example `treety show --node "$node_id"`. Updated CLIs reject explicitly empty IDs, but an unquoted empty variable disappears before the CLI sees it and can still select the environment default.
`treety current` also reports the config source and `TREETY_SESSION_ID` when the host provides them. The session ID identifies the runtime terminal instance and can change when the terminal is recreated. The node ID remains stable.

## Link to a VS Code terminal

`treety uri` prints the current host-provided `TREETY_SESSION_URI` unchanged without opening it. It accepts no node or configuration selectors. Read [Use terminal links](vscode.md#use-terminal-links) for the current VS Code producer, environment access, migration, and live-session requirements.

## Add groups and terminals

Add a root group:

```sh
treety add group "Services" --cwd services
```

Add a nested group:

```sh
treety add group "Experiments" --parent <services-id> --cwd experiments
```

Add an interactive terminal leaf:

```sh
treety add terminal "API shell" --parent <services-id> --cwd api
```

Add a terminal leaf with a startup command. Everything after `--` becomes the executable and its argument array; it does not run during the CLI mutation:

```sh
treety add terminal "API server" --parent <services-id> --cwd api -- pnpm dev
```

Add a terminal that a host should launch when it opens the changed tree:

```sh
treety add terminal "Background worker" \
  --parent <services-id> \
  --cwd worker \
  --restart-policy onOpen \
  -- pnpm run worker
```

Without `--id`, TreeTY generates an opaque UUID that remains stable across renames and moves. Prefer `--json` receipts for scripts when supported, as shown below. Otherwise capture the ID printed by `add` or read it from `list`. Use `--id` only when the workflow genuinely needs an externally chosen identifier.

Node options inherit through the tree:

- `--cwd <path>` sets a working directory relative to the nearest inherited directory unless absolute.
- `--project-dir <path>` sets an optional project root. An absolute value remains unchanged; a relative value resolves from that node's resolved working directory. It inherits independently from `cwd` so project integrations do not need to assume that the terminal starts at the project root.
- `--env <NAME=value>` adds or overrides an environment value and can repeat.
- `--unset-env <NAME>` removes an inherited value and can repeat.
- `--shell <path>` selects a shell executable for interactive terminals.
- `--shell-arg <value>` adds a shell argument, can repeat, and requires `--shell`.
- `--restart-policy <manual|onOpen>` controls lazy or automatic launch behavior.
- `--metadata <json>` stores an optional freeform JSON value on the node without inheritance.

Group nodes accept the same options and pass their resolved defaults to descendants. A terminal startup command takes precedence over its inherited shell configuration.

For option values beginning with a dash, use `=`, for example `--shell-arg=-l` or `--node=-example`. Keep startup arguments after `--` so they are not parsed as TreeTY options.

## Create a leaf for an explicit window

With mutation receipt support, create the definition with an explicit `manual` policy, even if its parent uses `onOpen`. Use a configuration already loaded in the intended VS Code window. Replace the example paths with the resolved config and working directory:

```sh
config_file_path="/absolute/path/to/tree.json"

receipt="$(treety add terminal "API server" \
  --config "$config_file_path" \
  --cwd /absolute/path/to/service \
  --restart-policy manual \
  --json \
  -- pnpm dev)" || exit 1

node_id="$(printf '%s\n' "$receipt" | node --input-type=module -e '
  import * as fs from "node:fs";

  const receipt = JSON.parse(fs.readFileSync(0, "utf8"));

  process.stdout.write(receipt.node.id);
')" || exit 1

printf 'configFile=%s\nnodeId=%s\n' "$config_file_path" "$node_id"
```

The receipt contains `configFilePath` and the stored `node`, including its generated `id`. Carry that config path and ID into [the explicit-window open command](vscode.md#open-a-leaf-in-the-intended-window). This mutation does not launch the process. If VS Code control is unavailable, leave the manual leaf for an explicit UI open rather than toggling `onOpen`.

All mutation commands support `--json` in this CLI generation. Use the returned snapshot to verify that mutation without parsing prose or rereading solely to recover a generated ID. A receipt does not promise that another writer has not changed the tree afterward. Failures still exit nonzero with errors on stderr, so check success before consuming stdout. See the [CLI receipt shapes](https://github.com/aaronccasanova/TreeTY/blob/main/packages/cli/README.md#use-the-cli-from-scripts) when using other mutations. Confirmation requirements remain unchanged.

## Rename, move, and remove nodes

```sh
treety rename <node-id> "Development API"
treety move <node-id> --parent <experiments-id>
treety move <node-id> --root
treety move <node-id> --before <sibling-id>
treety move <node-id> --after <sibling-id>
```

Removing a group also removes all descendants:

```sh
treety remove <node-id> --yes
```

Inside the target leaf, omit the ID or use `--node`:

```sh
treety rename "PR review"
treety move --parent <reviews-id>
treety remove --yes
```

## Configure nodes and metadata

Change node-owned settings without replacing inherited defaults:

```sh
treety configure <node-id> \
  --cwd packages/cli \
  --project-dir ../.. \
  --env MODE=review \
  --unset-env DEBUG \
  --restart-policy manual
```

Use `--clear-cwd`, `--clear-project-dir`, `--clear-shell`, or `--clear-restart-policy` to restore inheritance. Use `--delete-env <NAME>` to remove a node override; `--unset-env <NAME>` stores `null` and removes an inherited or host environment value when the terminal launches.

Set or clear an existing terminal's startup command:

```sh
treety configure <node-id> -- pnpm build
treety configure <node-id> --clear-command
```

Use `treety show --revision` to read a JSON object containing `node` and `revision`. Pass the opaque revision to `configure --if-revision <revision>` to reject intervening edits without passing the full node on the command line. The alternative `--if-node <json>` takes the entire JSON from plain `treety show`. Choose one snapshot guard. Use `--session <host-session-id>` alone or with either guard to require a live terminal session.

Metadata accepts any JSON value. To update one value alongside other settings, use `configure --metadata-path <pointer>` with `--metadata <json>` or `--clear-metadata`. Omit the path to replace or clear all metadata on the node.

```sh
treety metadata get <node-id>
treety metadata set <node-id> '{"owner":"platform","tags":["review"]}'
treety metadata clear <node-id>
treety metadata set-path <node-id> /build/target '"release"'
treety metadata clear-path <node-id> /build/target
```

Target the same operations in another config explicitly:

```sh
treety metadata set <node-id> '{"owner":"platform"}' --global
treety metadata set <node-id> '{"owner":"platform"}' --config /absolute/path/to/tree.json
```

Whole-value `metadata set` still replaces metadata. Use JSON Pointer path operations for targeted object changes. They preserve unrelated properties, create missing object parents, and reject incompatible traversal. Inside the target leaf, omit `<node-id>`.

Use a terminal ID to update one mark or a group ID to update every terminal in its subtree.

```sh
treety attention set <node-id>
treety attention clear <node-id>
```

Inside the target terminal, both commands infer the config and node from `TREETY_CONFIG_FILE` and `TREETY_NODE_ID`. Attention is idempotent and stored in local `state.json`, not declarative `tree.json`.

Before removal, resolve the scope, inspect the tree, verify the exact ID, and obtain any required authorization. After a mutation, check its receipt or inspect the resulting tree. List again when you need the surrounding hierarchy.

## Understand current limits

The CLI serializes tree and state changes with shared cooperative locks and atomic replacement. It does not host terminal processes or reveal, stop, or restart existing sessions. Host adapters decide how to watch configuration and reconcile live terminals. Read `vscode.md` for the current VS Code adapter's session behavior and refresh fallbacks.

## Link or unlink a Pi session

Install from a stable local checkout with `pi install /path/to/TreeTY`, using its absolute path. The repository root and `packages/pi` both expose the same extension, so register only one. When switching from npm, remove `npm:@treety/pi` first. Check `pi list` for any other old source and preserve its global/project scope when replacing it. After updating the registered checkout, run `/reload` in each existing Pi session. Source-only updates need no Pi reinstall or build. CLI and VS Code changes still require their own build/install workflow. See the [Pi installation guide](https://github.com/aaronccasanova/TreeTY/blob/main/packages/pi/README.md#install-from-a-local-checkout) for migration and refresh details.

Run `/treety-link` in a managed terminal for resume, activity, and attention. `/treety-setup` is an alias. Select a complete set with `/treety-link --features resume,activity` to skip attention or `/treety-link --features activity` to keep a custom launcher too. The `treety_link` tool accepts an optional array such as `{"features":["activity"]}`. Only resume sets the working directory and startup command. With attention enabled, Pi clears marks when work starts or resumes and sets them for blocking prompts during work, completed runs, and successful manual compaction. Interrupting a run returns it to idle without marking completion.

A custom launcher can set `metadata.integrations.pi` to `{"sessionId":"<pi-session-id>","features":["activity"]}` before starting the matching Pi session. The extension reads live metadata on startup and reload. The terminal environment alone is insufficient. Omitting the feature list enables all features. Recovery leaves startup settings alone.

Use `/treety-unlink` or `treety_unlink` to clear the current link and stop reporting. Omitting resume preserves the command and working directory, even on relink. To remove a managed resume command, unlink while resume is still selected. Unlink refuses another session's link and preserves the terminal, working directory, unrelated settings, attention, and saved conversation. Both link and unlink check the stored node and live terminal session before changing configuration. Update the Pi extension, CLI, and host together before selecting features.

## Report activity and attention

Use `treety report` for updates from a process inside a live TreeTY terminal. Supply `--activity register|busy|idle|unregister`, `--attention register|set|clear|unregister`, or both. Both changes apply in one write. Omitted signals stay unchanged. For manual terminal or group marks, use `treety attention set` or `treety attention clear`.

```sh
treety report --reporter build --pid "$$" --activity register --attention register
treety report --reporter build --pid "$$" --activity busy --attention set
treety report --reporter build --pid "$$" --attention clear
treety report --reporter build --pid "$$" --activity idle
treety report --reporter build --pid "$$" --activity unregister --attention unregister
```

The host session defaults to `TREETY_SESSION_ID`. Override it with `--session <host-session-id>`. Activity belongs to the session. Attention belongs to the terminal across sessions. Each session has separate registrations for the two signals. Registration replaces the corresponding reporter. Activity starts idle. Registering and unregistering attention preserve the mark.

Keep `--reporter` and `--pid` stable across calls. Use `--pid parent` when the reporting process launches the CLI directly. Pass `--register-if-missing` with state updates to claim an unregistered signal without replacing another reporter. The same report can unregister the other signal.

Use `--metadata-path /build/id` at registration to require the reporter ID at that JSON Pointer on later updates. Unregistering normally requires the original reporter ID and PID. To retire a previous process's registration, use `--unregister-by-path` with an `unregister` action and the same `--metadata-path`. The current value must match the calling reporter's ID.

Use `--if-metadata <json>` to compare the full metadata snapshot for a single report. Add `--if-metadata-at <pointer>` to compare only the value at that path. A missing value compares as `null`. If a guard fails, read the current value and reconsider the update.

`treety configure <node-id> --activity-animation off` disables the terminal's spinner while preserving activity and attention. Use `on` to enable it or `--clear-activity-animation` to use the global preference. Keep the CLI and host on matching versions to preserve runtime state fields.
