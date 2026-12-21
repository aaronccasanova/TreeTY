---
"@treety/pi": minor
"@treety/core": minor
"@treety/cli": minor
"treety": minor
---

Choose resume, activity, and attention independently with `/treety-link --features` or the `treety_link` tool. Use `--features resume,activity` to keep the spinner without changing attention, or `--features activity` to keep a custom launcher as well. Bare links still enable all three.

Allow reporters to select activity or attention independently with `treety activity register --signals`. Update the host, CLI, and integrations together before using individual signals. Older readers can discard the selection or reject an attention-only reporter's unknown activity state.
