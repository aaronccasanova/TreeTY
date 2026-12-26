---
"@treety/core": minor
"@treety/cli": minor
"treety": minor
---

Report activity, attention, or both with one guarded write. Omitted signals stay unchanged. Migrate `treety activity` and `treety attention report` to `treety report --activity` and `treety report --attention`. In core, replace `setTreeNodeActivity` and `reportTreeNodeAttention` with `reportTreeNodeState`. Register both signals and send `--activity busy --attention clear` to clear attention when work starts.

Use `treety show --revision` and `treety configure --if-revision` for conditional edits. Scope metadata changes with `--metadata-path` and require a live terminal with `--session`. Update the host, CLI, and reporters together.
