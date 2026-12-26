---
"@treety/claude": minor
"@treety/codex": minor
"@treety/pi": minor
---

Link Codex CLI and Claude Code sessions through terminal metadata. Choose resume, activity, and attention independently. Claude Code also provides local `/treety-link` and `/treety-unlink` commands.

Codex CLI requests attention for asynchronous questions while work continues. Claude Code 2.1.333 and later tracks compaction, input prompts, and background work without marking ordinary local commands as completed work. Pi requests attention for blocking dialogs during a run and skips the completion mark when you interrupt it.

The integrations manage session links and use `treety report` for activity and attention. Update them together with the host and CLI.
