# Agent integrations

TreeTY provides terminal state and configuration. Each integration translates its harness's events into [activity and attention](activity-and-attention.md) and decides how to link a session, resume it, and recognize its own startup command.

Use the [Pi extension](../../packages/pi/README.md), [Codex CLI plugin](../../packages/codex/README.md), or [Claude Code mod](../../packages/claude/README.md). A launcher can supply the session ID and selected features in metadata. This requires no model turn. Update the host, bundled CLI, and integrations together.

## How the boundary works

Suppose a harness asks a question while work continues. The integration requests attention and leaves activity alone. If the last task then stops to wait for the answer, the integration changes activity to idle and leaves the mark in place. The [situation table](activity-and-attention.md#desired-behavior) describes the intended result for each case.

The [CLI](../../packages/cli/README.md#report-activity-and-attention) accepts explicit values. A single report can set both signals so a reader never sees half an update. An integration that only tracks activity can report busy without changing a manual mark.

| Layer | Responsibility |
| --- | --- |
| Core | Store the terminal tree. Validate the live session, reporter, and optional metadata checks. Apply the requested state changes together. |
| CLI | Expose configuration, manual marks, and guarded reports to any process. |
| Integration | Interpret lifecycle events, choose which signals to change, and manage the session link and resume command. |

The link under `metadata.integrations.<key>` is a convention the integrations share. TreeTY treats metadata as ordinary JSON. Each integration reads only its own settings when deciding what to report. An explicit feature list replaces the previous selection. Omitting resume keeps an existing command and working directory. Unlinking preserves unrelated metadata, custom launchers, and existing attention.

Link and unlink use [guarded configuration changes](../../packages/cli/README.md#guard-configuration-changes) to update the link and any managed startup settings together. Reporter registration is a separate operation. A stale snapshot or a retired session cannot overwrite newer configuration.

## Pi integration

Install the Pi extension from a stable local TreeTY checkout using its absolute path.

```sh
pi install /path/to/TreeTY
```

Pi loads the extension directly from that checkout. After pulling source changes, run `/reload` in each existing Pi session, or start a new session. No Pi package reinstall or build is needed for source-only updates. See the [Pi installation guide](../../packages/pi/README.md#install-from-a-local-checkout) for migration from npm, alternate sources, and the separate CLI/VS Code refresh requirements.

Run `/treety-link` inside a TreeTY terminal to resume the current Pi session, show activity, and mark completion. Pass `/treety-link --features resume,activity` to skip attention, or `/treety-link --features activity` to keep a custom launcher as well. Each call replaces the selection. The `treety_link` tool accepts an optional array such as `{"features":["activity"]}`. `/treety-setup` remains an alias.

Use `/treety-unlink` or `treety_unlink` to remove the link while keeping the terminal, custom startup settings, and conversation. Update the Pi extension, CLI, and host together before selecting features. See the [Pi guide](../../packages/pi/README.md#link-and-unlink-sessions) for feature behavior and [custom launcher metadata](../../packages/pi/README.md#use-a-custom-launcher).

## Codex integration

Load the [TreeTY Codex plugin](../../packages/codex/README.md) and trust its hooks. Put the current session ID and selected features under `metadata.integrations.codex` to enable reporting without submitting a prompt. The plugin tracks work from prompt submission through completion or interruption. It also tracks manual compaction. For explicit setup without a prompt, use the [local link and unlink script](../../packages/codex/README.md#link-or-unlink-from-the-terminal).

## Claude Code integration

Load the [TreeTY Claude Code mod](../../packages/claude/README.md) with `claude --plugin-dir /path/to/TreeTY/packages/claude`. Use `metadata.integrations.claude` or run `/treety-link`, `/treety-link --features activity,attention`, or `/treety-unlink` locally. Keep the mod available on resume by configuring its path in the terminal environment.

## Configure an integration from a launcher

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

Replace `codex` with `claude` for Claude Code. Add `attention` to clear marks on work and set them on completion. Add `resume` to let the matching session fill an empty startup command for future launches. To resume on the first launch, supply the command in the terminal definition. Update the host, bundled CLI, and plugin together.

## Agent skill

TreeTY includes an agent skill for managing terminal trees through the CLI, understanding how CLI changes synchronize with VS Code, and building integrations with the core package.

Install it from this repository with the open `skills` CLI.

```sh
npx skills add aaronccasanova/TreeTY --skill treety
```

Add `--global` to make the skill available across projects. The installer can target Codex, Claude Code, Cursor, and other compatible agents.

## Maintain the standalone plugins

The Codex plugin and Claude Code mod share the link and reporting helper. Each plugin must work when installed from its own directory. Edit [the source](../../packages/claude/hooks/terminal.js) and run `node scripts/sync-terminal-helper.mjs` from the repository root. The test suite checks that both copies match. Pi uses its own in-process event handlers and can load directly from source.
