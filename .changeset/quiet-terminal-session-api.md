---
"@treety/core": minor
"treety": minor
---

Add a host-neutral quiet session operation that returns the exact reused or created session ID while preserving shared creation and cancellation behavior.

Expose additive VS Code API v1 methods for quiet startup and exact live session links. Quiet startup bypasses interactive Open's reveal, attention clearing, Explorer synchronization, and recovery prompt. Link generation verifies the same run before and after asynchronous routing without touching the clipboard.
