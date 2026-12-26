import { runTreeTY } from "./hook.js";
import { runTerminalEvent } from "./terminal.js";

async function main() {
  const [action, sessionId, ...options] = process.argv.slice(2);

  if (
    (action !== "link" && action !== "unlink") || !sessionId ||
    (options.length && (action !== "link" || options.length !== 2 || options[0] !== "--features"))
  ) {
    throw new Error("Usage: node link.js link <session-id> [--features <list>] or node link.js unlink <session-id>");
  }

  if (!process.env.TREETY_CONFIG_FILE || !process.env.TREETY_NODE_ID || !process.env.TREETY_SESSION_ID) {
    throw new Error("Run this command inside a TreeTY terminal.");
  }

  const message = await runTerminalEvent({
    key: "codex",
    action,
    sessionId,
    hostSessionId: process.env.TREETY_SESSION_ID,
    processId: String(process.ppid),
    cwd: process.cwd(),
    command: ["codex", "resume", sessionId],
    features: options[1],
    runCommand: runTreeTY,
  });

  process.stdout.write(`${message}\n`);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
