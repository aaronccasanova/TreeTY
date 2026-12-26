# TreeTY Codex plugin

Use the TreeTY plugin with Codex CLI in a managed terminal. Update the TreeTY host and bundled CLI together, then recreate the terminal so it finds the matching `treety` executable. The plugin requires Node.js 22 or later.

## Load the plugin

For a local checkout, register the repository root as a marketplace and enable the plugin.

```sh
codex plugin marketplace add /path/to/TreeTY
codex plugin add treety-codex@treety
```

For the released version, use `codex plugin marketplace add aaronccasanova/TreeTY --ref main` instead of the first command. Review and trust the [plugin hooks](https://developers.openai.com/codex/hooks/) in `/hooks`. Review them again after updating the plugin.

## Use a launcher

Set the terminal's metadata to the actual Codex session ID before starting it. This fragment shows work and marks completion while keeping your launcher.

```json
{
  "metadata": {
    "integrations": {
      "codex": {
        "sessionId": "<codex-session-id>",
        "features": ["activity", "attention"]
      }
    }
  }
}
```

Start the matching session with `codex resume <codex-session-id>`. No setup prompt, skill, or tool call is required. Each event checks current metadata. A different session in the same terminal stays unlinked.

- **Resume** fills an empty startup command with `codex resume <id>` when the session starts with resume explicitly selected. An existing launcher stays in place. A launcher that needs to open a specific session on the first launch must supply its own command.
- **Activity** reports busy on prompt submission and idle on stop or interruption. Automatic compaction leaves the turn running. Manual compaction has its own busy and completion events.
- **Attention** clears the mark when work begins and sets it on completion or an asynchronous question. Interruptions leave the mark alone. Activity without attention preserves manual marks.

When Codex uses `request_user_input_async`, the [PostToolUse hook](https://developers.openai.com/codex/hooks/#posttooluse) requests attention while work continues. The next `UserPromptSubmit`, including an answer, clears the mark. Skipping a question without submitting anything can leave the mark in place. This hook ignores other tools and subagent calls.

Codex approval prompts currently count as busy. [PermissionRequest](https://developers.openai.com/codex/hooks/#permissionrequest) runs before a prompt may appear. Other hooks can resolve the request without showing it. Codex doesn't expose a corresponding hook when you answer, and a tool result can arrive much later. The plugin leaves the turn running until a known stop or interruption.

Compare [activity and attention across integrations](../../docs/integrations/activity-and-attention.md).

Existing links with only a session ID keep their startup settings and enable both signals. Invalid lists disable reports. An enabled hook needs the TreeTY terminal environment and a stable parent process. The POSIX hook uses `exec` to retain the Codex process as the reporter across events. Windows hook shells and shared remote servers haven't been verified.

## Link or unlink from the terminal

Run these shell commands in the managed terminal with the actual session ID. The first links an existing session, sets its working directory and startup command, and enables both signals. The second removes a matching link and clears only the matching resume command while resume is selected.

```sh
node /path/to/TreeTY/packages/codex/src/link.js link "$id"
node /path/to/TreeTY/packages/codex/src/link.js unlink "$id"
```

Append `--features activity` to the link command to leave startup and attention alone. This script ships with the plugin. It reads the node revision and updates only the Codex link and selected startup settings. Each hook reads current metadata and sends the chosen signals together with `treety report`. See [how the integrations work](../../docs/integrations/README.md#how-the-boundary-works).

The existing explicit `$treety-codex:treety-setup` skill remains available. Only a trusted, running `UserPromptSubmit` hook can intercept it before model submission. Use metadata or the shell commands above to avoid submitting any prompt.
