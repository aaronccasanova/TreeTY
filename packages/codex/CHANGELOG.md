# @treety/codex

## 0.2.0

### Minor Changes

- 1799e58: Link Codex CLI and Claude Code sessions through terminal metadata. Choose resume, activity, and attention independently. Claude Code also provides local `/treety-link` and `/treety-unlink` commands.
  
  Codex CLI requests attention for asynchronous questions while work continues. Claude Code 2.1.333 and later tracks compaction, input prompts, and background work without marking ordinary local commands as completed work. Pi requests attention for blocking dialogs during a run and skips the completion mark when you interrupt it.
  
  The integrations manage session links and use `treety report` for activity and attention. Update them together with the host and CLI.

## 0.1.1

### Patch Changes

- feece2c: Register `$treety-codex:treety-setup` as an explicit Codex skill and intercept it before model processing.

## 0.1.0

### Minor Changes

- 5fe182f: Add a Codex plugin that resumes linked sessions and synchronizes TreeTY attention state.
