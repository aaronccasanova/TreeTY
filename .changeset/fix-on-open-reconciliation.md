---
"@treety/core": patch
"treety": patch
---

Keep stopped and failed `onOpen` terminals stopped when unrelated terminals are removed or definitions are edited. Config reconciliation starts only newly added `onOpen` terminals or terminals whose resolved policy changes to `onOpen`, preserving running sessions and normal tree-opening behavior.
