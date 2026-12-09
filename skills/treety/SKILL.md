---
name: treety
description: Manage and extend TreeTY hierarchical terminal workspaces. Use to inspect, create, configure, order, annotate, signal activity or attention for, or remove TreeTY groups and terminal leaves; coordinate independent terminal sessions through @treety/cli; link or unlink Pi sessions with /treety-link and /treety-unlink; work with tree.json and local state.json; operate the TreeTY VS Code integration; or build a custom host adapter with @treety/core.
---

# TreeTY

Use TreeTY as a persistent control plane for terminal definitions. Keep the tree model independent from its host: the CLI mutates configuration, the VS Code adapter turns terminal leaves into native terminal sessions, and the core package supports new adapters.

## Route the task

- Read [references/cli.md](references/cli.md) before inspecting or changing a tree from the command line, or installing, linking, or unlinking the Pi integration. Prefer this surface for scripted management.
- Read [references/vscode.md](references/vscode.md) when creating or using terminal links, when the result must appear or run in VS Code, or when diagnosing configuration refresh, terminal persistence, Explorer sync, or session state.
- Read [references/core.md](references/core.md) before importing `@treety/core`, changing the shared model, or implementing another host adapter.

Read only the references needed for the current task.

## Follow the management workflow

1. Select a stable CLI runner using the guidance in `references/cli.md`.
2. Resolve the exact configuration path before making changes. Inside a TreeTY terminal, inspect `treety current` first.
3. Inspect the current tree and use opaque node IDs for parent, order, rename, configure, metadata, attention, and remove operations.
4. Apply the smallest requested mutation through the CLI. Do not edit JSON manually when the CLI supports the operation.
5. Check the mutation receipt when supported, or inspect the resulting tree, to confirm the intended scope and settings. Use `list` when you need the surrounding hierarchy.
6. Explain whether the result creates only a persistent terminal definition or also starts a VS Code terminal.

Treat `remove --yes` and `init --force` as destructive. Confirm the resolved configuration path and exact target before running either command. Obtain user authorization when the requested work does not already clearly include removal or replacement.

## Preserve host boundaries

- Use the CLI to manage local, global, or explicitly selected configuration files.
- Use VS Code to create, reveal, restart, stop, and track native terminal sessions.
- Use the core package for parsing, inheritance, transactional storage, immutable tree operations, local attention state, lifecycle orchestration, and host contracts.
- Do not claim that the current CLI can attach to, reveal, stop, or restart a live terminal. It manages definitions and reports session-scoped activity and attention.
- Do not invent an external terminal emulator integration. The current adapter launches native VS Code integrated terminals.

For a scripted launch in a particular VS Code window, use the [manual leaf and JSON receipt workflow](references/cli.md#create-a-leaf-for-an-explicit-window), then [open that leaf in the intended window](references/vscode.md#open-a-leaf-in-the-intended-window). Check installed CLI and extension support as those references describe. For background startup, use [quiet startup and exact session links](references/vscode.md#start-without-reveal-and-return-a-session-link) after checking the installed methods. Use [API v1 lookup](references/vscode.md#look-up-an-exact-live-session) when you need an existing session without launching one.

Keep `--restart-policy onOpen` for terminals that should start automatically when the host loads the tree. Do not temporarily toggle it to route a launch to one window. With `manual`, a new leaf waits for an explicit open or restart through the UI or supported extension commands.
