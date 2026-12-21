---
"@treety/pi": minor
"@treety/core": minor
"@treety/cli": minor
"treety": minor
---

Choose resume, activity, and attention independently with `/treety-link --features` or the `treety_link` tool. Use `--features resume,activity` to keep the spinner without changing attention, or `--features activity` to keep a custom launcher as well. Bare links still enable all three.

Preserve existing marks with `treety activity busy --attention preserve`. Use `treety attention report` to send guarded attention changes without replacing another process's activity. Update the host, CLI, and integrations together before selecting individual features.
