# @treety/pi

## 0.2.0

### Minor Changes

- 1799e58: Link Codex CLI and Claude Code sessions through terminal metadata. Choose resume, activity, and attention independently. Claude Code also provides local `/treety-link` and `/treety-unlink` commands.
  
  Codex CLI requests attention for asynchronous questions while work continues. Claude Code 2.1.333 and later tracks compaction, input prompts, and background work without marking ordinary local commands as completed work. Pi requests attention for blocking dialogs during a run and skips the completion mark when you interrupt it.
  
  The integrations manage session links and use `treety report` for activity and attention. Update them together with the host and CLI.
- ec7c925: Expose `treety_link` and `treety_unlink` as Pi tools alongside the existing slash commands. Both use the current Pi session and share resume setup, guarded unlinking, and activity and attention signaling. Unlinking preserves the open terminal and saved session history.
- 24e49f4: Choose resume, activity, and attention independently with `/treety-link --features` or the `treety_link` tool. Use `--features resume,activity` to keep the spinner without changing attention, or `--features activity` to keep a custom launcher as well. Bare links still enable all three.

### Patch Changes

- 8ae72d6: Make `/treety-link` the canonical Pi linking command, keeping `/treety-setup` as a compatibility alias. Add `/treety-unlink` to remove the current Pi session association and its matching resume command without removing the terminal or saved session. Recover lifecycle signaling from current configuration and check for concurrent edits before unlinking.
- 6f9a484: Use consistent theme-aware status dots and a delayed native activity spinner. Track shell commands and explicit activity reports separately from terminal lifetime, preserve session-scoped activity across reloads, and mark long-command completion for attention. Add global and per-terminal animation preferences without changing execution or attention. Provide generic reporter registration and busy/idle work reports, guarded by terminal runtime, reporter identity, process ID, and optional metadata.

## 0.1.0

### Minor Changes

- 5a196a9: Publish the Pi extension to npm so it can be installed with `pi install npm:@treety/pi`.
