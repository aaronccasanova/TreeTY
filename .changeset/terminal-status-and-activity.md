---
"@treety/core": patch
"@treety/cli": patch
"@treety/pi": patch
"treety": patch
---

Use consistent theme-aware status dots and a delayed native activity spinner. Track shell commands and explicit activity reports separately from terminal lifetime, preserve session-scoped activity across reloads, and mark long-command completion for attention. Add global and per-terminal animation preferences without changing execution or attention. Provide generic reporter registration and busy/idle work reports, guarded by terminal runtime, reporter identity, process ID, and optional metadata.
