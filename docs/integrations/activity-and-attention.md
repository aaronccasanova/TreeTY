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
| You interrupted the last running task | Idle | No |
| At rest | Idle | No |

Suppose an agent asks permission to run a command while a background task continues. The terminal stays **busy** and requests **attention**. If the last task finishes before you answer, activity changes to **idle**. The question still needs your attention.

Once you answer, the mark clears unless something else still needs attention. The terminal shows **busy** if work continues or resumes. When the agent finishes, the terminal goes **idle** and requests attention so you can review the result. Acknowledging the result clears the mark and leaves the terminal at rest.

If you interrupt a run, TreeTY shouldn't ask you to acknowledge that you stopped it. Unrelated marks stay in place. If other work continues, the terminal stays busy. Opening or closing a local menu at rest shouldn't request attention either.

## Currently supported behavior

Each integration follows the lifecycle events its harness exposes. A question alone doesn't establish that work has stopped.

- [Pi](../../packages/pi/README.md#what-each-feature-controls) follows the run through retries and queued follow-ups. It requests attention on completion and skips that mark for an aborted run. On versions that report blocking dialogs, a dialog during a run shows idle and requests attention until work resumes.
- [Codex CLI](../../packages/codex/README.md#use-a-launcher) stays busy and requests attention for an asynchronous question. Submitting an answer clears the mark. Approval prompts keep the terminal busy without adding a mark because the hooks can't reliably pair a visible approval prompt with your answer.
- [Claude Code](../../packages/claude/README.md#activity-and-attention) uses session-wide status on version 2.1.333 and later. A question requests attention. The terminal stays busy if TreeTY can confirm a background agent is still running when the question opens. Otherwise, it shows idle. Resuming work or a reported interruption clears the question's mark. If Claude Code reports Esc as a normal answer, the result stays marked for review.

You can enable activity and attention independently. Activity alone preserves manual attention marks. Attention alone leaves existing activity tracking in place.
