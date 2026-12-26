# TreeTY mod for Claude Code

Use Claude Code 2.1.333 or later for session-wide reporting, with [mods enabled](https://code.claude.com/docs/en/plugins/mods/overview) and the matching TreeTY CLI on `PATH`. The mod calls `treety` directly. It sends no prompt or assistant text to TreeTY.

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

Launch that session with `claude --resume <claude-session-uuid>` once. The mod runs inside Claude Code, so it can't select the first session before Claude Code starts. With resume selected, the mod can fill in an empty launch command for future starts. Keep a custom launcher by selecting only the signals you want.

## Link the current session

Both commands run locally without a model turn.

- `/treety-link` selects all three features.
- `/treety-link --features activity,attention` replaces the selection and keeps your command and working directory.
- `/treety-unlink` removes the matching link. Unlink while resume is selected to remove the managed resume command.

**Resume** on an explicit link sets the working directory and startup command to reopen this session with `claude --resume <id>`.

The mod reads the terminal revision with `treety show --revision` and uses it to guard link changes with `treety configure`. Before reporting work, it checks `metadata.integrations.claude` against the current Claude Code session. A single `treety report` updates the selected signals together if the link still matches. Command arguments omit terminal environment values and metadata outside the Claude Code link.

## Activity and attention

Claude Code [2.1.333](https://code.claude.com/docs/en/changelog#2-1-333) introduced `session.state`. TreeTY follows that status once a turn or manual `/compact` starts. Running `/treety-link` or opening `/model` at rest doesn't request attention.

- Work shows as busy and clears attention. When Claude Code waits for input, TreeTY requests attention. Resuming work clears the mark.
- When a question opens, TreeTY checks the status of background agents it saw start. If any are still running, the terminal stays busy. When the last one finishes, the terminal goes idle and the unanswered question stays marked. If Claude Code reports only that the session is waiting, TreeTY shows idle even if other work continues.
- After one second of continuous idle time, TreeTY marks completion. This delay keeps brief gaps before follow-up work from triggering a notification. An interrupted turn goes idle without a completion mark.

When Claude Code reports an interruption during a prompt, TreeTY clears the prompt's mark. Claude Code 2.1.335 and later can report a denied permission through the [Interrupt hook](https://code.claude.com/docs/en/hooks#interrupt). The [built-in guard](https://code.claude.com/docs/en/plugins/mods/events#handle-the-settings-hook-events) can suppress this event. If pressing Esc produces only a normal answer, TreeTY leaves the result marked for review.

Each signal respects your feature selection. Activity alone preserves manual attention marks. Versions 2.1.299 through 2.1.332 fall back to main turn events. On those versions, compaction, permission prompts, and background work can be missing from the indicator.

Compare [activity and attention across integrations](../../docs/integrations/activity-and-attention.md).

## Check locally

Run `node --test` in this directory for simulated events and `claude plugin validate --strict .` for the installed Claude Code version's mod checks. Neither check starts a model turn.
