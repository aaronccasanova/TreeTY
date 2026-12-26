# Activity and attention in agent integrations

**Activity** tells you whether the agent is working. **Attention** tells you whether you have a question to answer or a result to review. An agent can keep working while it waits for your answer.

## Desired behavior

With both signals enabled, integrations aim to report these states.

| Situation | Activity | Attention |
| --- | --- | --- |
| Working normally | Busy | No |
| Working with an outstanding question | Busy | Yes |
| Waiting for an answer | Idle | Yes |
| Finished working | Idle | Yes |
| At rest | Idle | No |

Suppose an agent asks permission to run a command while a background task continues. The terminal stays **busy** and requests **attention**. If the last task finishes before you answer, activity changes to **idle**. The question still needs your attention.

Once you answer, the mark clears unless something else still needs attention. The terminal shows **busy** if work continues or resumes. When the agent finishes, the terminal goes **idle** and requests attention so you can review the result. Acknowledging the result clears the mark and leaves the terminal at rest.

## Currently supported behavior

Each integration follows the lifecycle events its harness exposes. A question alone doesn't establish that work has stopped.

- [Pi](../../packages/pi/README.md#what-each-feature-controls) follows the full run through retries and queued follow-ups. It requests attention when the run finishes. On versions that report blocking extension dialogs, a dialog temporarily shows idle without adding an attention mark.
- [Codex CLI](../../packages/codex/README.md#use-a-launcher) stays busy during approval prompts without adding an attention mark. Its hooks can't reliably pair a visible prompt with your answer. A completed turn returns to idle and requests attention.
- [Claude Code](../../packages/claude/README.md#activity-and-attention) uses session-wide status on version 2.1.333 and later. While the session waits for input, the terminal shows idle and requests attention. Resuming work or cancelling the prompt clears the mark. Background agents can keep the session busy, and that status doesn't reveal whether a question is pending.

You can enable activity and attention independently. Activity alone preserves manual attention marks. Attention alone leaves existing activity tracking in place.
