import * as fs from "node:fs/promises";

const source = new URL("../packages/claude/hooks/terminal.js", import.meta.url);
const destination = new URL("../packages/codex/src/terminal.js", import.meta.url);

await fs.copyFile(source, destination);
