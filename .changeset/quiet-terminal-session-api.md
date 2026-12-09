---
"@treety/core": minor
"treety": minor
---

Add a host-neutral quiet session operation that returns the exact reused or created session ID while preserving shared creation and cancellation behavior.

Expose additive VS Code API v1 methods for quiet startup and exact live session links. Quiet startup bypasses interactive Open's reveal, attention clearing, Explorer synchronization, and recovery prompt. Fresh quiet sessions use VS Code's native background creation to avoid activating editor terminals. Still-hidden native terminals follow VS Code's no-restore behavior on workspace reopening, while ordinary Open and automatic startup retain their native creation behavior. Link generation verifies the same run before and after asynchronous routing without touching the clipboard.
