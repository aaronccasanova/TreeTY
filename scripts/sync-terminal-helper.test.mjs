import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as test from "node:test";

test.test("the standalone plugins include the same terminal helper", async () => {
  const source = new URL("../packages/claude/hooks/terminal.js", import.meta.url);
  const copy = new URL("../packages/codex/src/terminal.js", import.meta.url);

  assert.equal(
    await fs.readFile(copy, "utf8"),
    await fs.readFile(source, "utf8"),
    "Run node scripts/sync-terminal-helper.mjs to update the standalone copy.",
  );
});
