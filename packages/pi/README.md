# TreeTY Pi extension

This package links a Pi session to the TreeTY terminal that launched it. It does not add Pi as a local dependency.

## Install from a local checkout

Local checkout installs are the primary workflow. Use the absolute path to a stable TreeTY checkout or worktree:

```sh
pi install /path/to/TreeTY
```

The repository root and its `packages/pi` directory both expose the same extension. Register only one of them. Pi records the local path without copying the package, so keep that checkout available at the same path.

If switching from the npm package, first run `pi remove npm:@treety/pi`, then install the local path above. Use `pi list` to check for an earlier Git or local entry and remove the old source before switching to avoid loading the extension twice. If the old entry is project-local, use `--local` for both removal and installation.

npm releases (`pi install npm:@treety/pi`) and a Pi-managed Git clone (`pi install git:github.com/aaronccasanova/TreeTY`) remain alternatives. A Git-source install uses Pi's separate clone, not your existing checkout. See [Pi's package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) for source and settings scopes.

### Refresh after changes

Pull updates into the checkout registered with Pi:

```sh
git -C /path/to/TreeTY pull --ff-only
```

Then run `/reload` in each existing Pi session, or start a new session. Pi reloads the TypeScript source and runs the extension's shutdown/startup hooks. Source-only changes need no `pi install`, `pi update`, or Pi package build. Updating another worktree does not update the registered path, and reloading one session does not reload the others.

The Pi extension currently has no runtime package dependencies and does not import built workspace packages. If dependency requirements change, install those dependencies in the checkout before reloading. Pi's local-path installation does not install dependencies for you. The CLI and VS Code extension have a separate build and installation workflow, described below.

## Link and unlink sessions

Run `/treety-link` in Pi inside a TreeTY terminal. By default, TreeTY resumes the session, shows its activity, and requests attention for blocking prompts during work and for completed runs. Use `--features` to choose exactly what to enable.

| Command | Behavior |
| --- | --- |
| `/treety-link --features resume,activity` | Resume this session and show work without changing attention. |
| `/treety-link --features activity` | Show work and keep your own startup command and directory. |
| `/treety-link --features attention` | Update attention and leave existing activity tracking alone. |
| `/treety-link --features resume` | Configure startup without sending Pi activity or attention reports. |
| `/treety-link` | Enable all three, including after an earlier selection. |

Each call replaces the selection. Combine any of the three names in a single comma-separated list. Empty lists, duplicate names, and unknown features fail before the terminal changes. Use `/treety-unlink` to remove the link entirely. `/treety-setup` remains an alias for `/treety-link`.

The `treety_link` tool takes the same selection as an optional array, for example `{"features":["resume","activity"]}`. Pass `{}` for all three features. The `treety_unlink` tool takes no arguments. Both tools use Pi's current session ID and work without an interactive UI.

### What each feature controls

- **Resume** sets the terminal's working directory to Pi's current directory and replaces its startup command with `pi --session <session-id>`. It leaves `restartPolicy` alone. Omitting resume leaves the working directory and startup command untouched, even if a previous link set them. To remove a managed resume command, unlink before switching features.
- **Activity** shows busy during a run, including tools, retries, queued follow-ups, and automatic compaction. Pi reports idle on final `agent_settled` and while waiting for input. On Pi versions with UI prompt events, a blocking dialog temporarily shows idle. Manual `/compact` stays busy until it finishes, fails, or is cancelled.
- **Attention** clears the mark when work starts or resumes. A blocking extension dialog during work requests attention until it closes. Opening a dialog while Pi is at rest leaves attention alone. Pi marks completed runs and successful manual compaction. An interrupted run (`agent_settled` with `aborted: true`) returns to idle without a completion mark. Intermediate `agent_end` events leave attention unchanged. When you omit attention, Pi preserves manual marks throughout the run.

Pi maps its events to the signals you select. With both enabled, Pi sends `--activity busy --attention clear` in one `treety report` call when work starts. With attention alone, Pi sends only `--attention clear`, so another process or the shell can still report activity. With resume alone, Pi sends no work or attention reports. Changing features releases Pi's registrations for any signals you drop.

Compare [activity and attention across integrations](../../docs/integrations/activity-and-attention.md).

### Use a custom launcher

A launcher can opt in without invoking a slash command or tool. Before starting Pi, put the real Pi session ID and desired features in the terminal's metadata. For a worker whose startup you manage, use a fragment like this in the terminal definition.

```json
{
  "metadata": {
    "integrations": {
      "pi": {
        "sessionId": "<pi-session-id>",
        "features": ["activity"]
      }
    }
  }
}
```

Start that session with this extension loaded in a managed terminal. The host provides `TREETY_CONFIG_FILE`, `TREETY_NODE_ID`, and `TREETY_SESSION_ID`. The last value identifies the terminal runtime. Pi gets its own session ID from its session manager. The extension reads the current node metadata on startup, session changes, and `/reload`. A matching ID enables the selected reports. The startup command and environment alone do not opt a session in.

Recovery never rewrites the launch command or directory. If a launcher wants resume, it must configure startup itself or run the link command with resume enabled. Existing links with a session ID and no `features` field keep all three behaviors. An invalid feature list disables reporting.

### Unlink and update

Run `/treety-unlink` to remove this session's ID and features and stop its reporter. TreeTY only removes an exact `pi --session <session-id>` command when matching link metadata includes resume. A matching command without that ownership stays in place. Unlink preserves the open terminal, working directory, unrelated settings and metadata, saved conversation, and existing attention. It refuses another session's link and is safe to repeat.

Link and unlink read the node with `treety show --revision`. A single `treety configure` call checks the revision and terminal session before updating `/integrations/pi` and any launch settings. This keeps the terminal environment and unrelated metadata out of command arguments. If the node changes concurrently, check the new settings before retrying.

Each report carries the process ID, session ID, and `/integrations/pi/sessionId` guard. Unlink, exit, reload, and session changes retire the matching reporter.

Update the Pi extension, CLI, and host together. This version requires `treety report`. Older Pi extensions use different reporting commands and may ignore feature selections. For VS Code, follow the [local build workflow](../../README.md#install-a-local-build), reload the window, and recreate terminals to pick up the new bundled CLI and environment. Pi's `/reload` only refreshes its own extensions.

The extension uses small local interfaces for the Pi APIs it calls. Pi executes `src/extension.ts` directly, while the package's build and test scripts compile it only for static validation and isolated tests.

The lifecycle handling follows [Pi's extension events](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#extension-events) and was checked against the [Pi 1.10.0 event types](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/extensions/types.ts#L999-L1021). Older Pi releases without UI prompt events retain turn and compaction signaling. Forced process termination cannot run shutdown hooks, so TreeTY also validates the reporting process and terminal session before using an activity record.
