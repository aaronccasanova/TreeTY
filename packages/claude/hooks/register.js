export function register(on) {
  on("session.start", async ($, event, next) => {
    await runTreeTY($, "start");

    await $.command.register({
      name: "treety-link",
      description: "Link this Claude Code session to TreeTY",
      argumentHint: "[--features resume,activity,attention]",
    });

    await $.command.register({
      name: "treety-unlink",
      description: "Unlink this Claude Code session from TreeTY",
    });

    return next(event);
  });

  on("turn.start", async ($, event, next) => {
    if (!event.agentId) await runTreeTY($, "busy");

    return next(event);
  });

  on("turn.complete", async ($, event, next) => {
    if (!event.agentId) {
      const interrupted = event.isAborted || event.reason === "aborted";

      await runTreeTY($, interrupted ? "idle" : "complete");
    }

    return next(event);
  });

  on("session.end", async ($, event, next) => {
    await runTreeTY($, "end", event.sessionId);

    return next(event);
  });

  on("command.run", { command: "treety-link" }, async ($, event) => {
    const commandArguments = event.args.trim();
    const features = /^--features(?:=|\s+)([a-z]+(?:,[a-z]+)*)$/.exec(commandArguments);

    if (commandArguments && !features) {
      return { text: "Usage: /treety-link [--features resume,activity,attention]", isTextDisplayOnly: true };
    }

    const text = await runTreeTY($, "link", undefined, features?.[1]);

    return { text, isTextDisplayOnly: true };
  });

  on("command.run", { command: "treety-unlink" }, async ($, event) => {
    if (event.args.trim()) return { text: "Usage: /treety-unlink", isTextDisplayOnly: true };

    const text = await runTreeTY($, "unlink");

    return { text, isTextDisplayOnly: true };
  });
}

async function runTreeTY($, action, endingSessionId, features) {
  try {
    if (
      !(await $.env.get("TREETY_CONFIG_FILE")) ||
      !(await $.env.get("TREETY_NODE_ID")) ||
      !(await $.env.get("TREETY_SESSION_ID"))
    ) {
      return "Run this command in a TreeTY terminal.";
    }

    const sessionId = endingSessionId ?? await $.session.id();
    const command = ["treety", "integration", "claude", action, "--reporter", sessionId];

    let hookEnvironment;

    try {
      hookEnvironment = await $.process.hookEnv();
    } catch {
      // Older Claude Code versions lack hookEnv. The CLI uses its parent PID.
    }

    if (hookEnvironment?.CLAUDE_PID) command.push("--pid", hookEnvironment.CLAUDE_PID);

    if (action === "start" || action === "link") command.push("--cwd", await $.session.cwd());
    if (features) command.push("--features", features);

    if (action === "start" || action === "link" || action === "unlink") {
      command.push("--", "claude", "--resume", sessionId);
    }

    const commandResult = await $.process.run(command, { timeoutMs: 3000 });

    if (commandResult.exitCode !== 0) {
      return commandResult.stderr.trim() || "TreeTY command failed.";
    }

    return commandResult.stdout.trim();
  } catch {
    return "Couldn't reach TreeTY. Check that the current treety CLI is on PATH.";
  }
}
