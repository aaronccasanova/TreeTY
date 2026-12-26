# TreeTY mod for Claude Code

Use Claude Code 2.1.299 or later with [mods enabled](https://code.claude.com/docs/en/plugins/mods/overview) and the matching TreeTY CLI on `PATH`. The mod calls `treety` directly. It sends no prompt or assistant text to TreeTY.

## Load the mod

For a single launch in a TreeTY terminal, run `claude --plugin-dir /path/to/TreeTY/packages/claude`. For automatic restarts, keep the mod available when `claude --resume` runs. Set [`CLAUDE_CODE_PLUGIN_DIRS`](https://code.claude.com/docs/en/env-vars) on the terminal using an absolute path to this directory. Keep any existing plugin paths.

A custom launcher can opt in without a slash command. This terminal fragment uses the ID of an existing Claude Code session in the terminal's working directory. Replace both placeholders.

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/TreeTY/packages/claude"
  },
  "metadata": {
    "integrations": {
      "claude": {
        "sessionId": "<claude-session-uuid>",
        "features": ["resume", "activity", "attention"]
      }
    }
  }
}
```

Launch that session with `claude --resume <claude-session-uuid>` once. The mod runs inside Claude Code, so it can't select the first session before Claude Code starts. TreeTY checks the live metadata against Claude Code's session ID. With resume selected, startup can fill in an empty launch command. Keep a custom launcher by selecting only the signals you want.

## Link the current session

Both commands run locally without a model turn.

- `/treety-link` selects all three features.
- `/treety-link --features activity,attention` replaces the selection and keeps your command and working directory.
- `/treety-unlink` removes the matching link. Unlink while resume is selected to remove the managed resume command.

**Resume** on an explicit link sets the working directory and startup command to reopen this session with `claude --resume <id>`. **Activity** reports busy and idle for main conversation turns. **Attention** clears on turn start and marks completion, including failures. An interrupted turn returns to idle without marking completion. Subagent turns don't change either signal.

## Check locally

Run `node --test` in this directory for simulated events and `claude plugin validate --strict .` for the installed Claude Code version's mod checks. Neither check starts a model turn.
