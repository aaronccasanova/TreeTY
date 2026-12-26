import { runTerminalEvent } from "./terminal.js";

const idleDelayMs = 1000;

export function register(on) {
  let hasSessionState = false;
  let interrupted = false;
  let reportedStatus;
  let pendingIdle;
  const reports = { pending: Promise.resolve() };
  const backgroundAgentIds = new Set();
  const runningDuringWait = new Set();

  function cancelIdle() {
    pendingIdle?.cancel();
    pendingIdle = undefined;
  }

  function resetReporting() {
    cancelIdle();
    backgroundAgentIds.clear();
    runningDuringWait.clear();
    interrupted = false;
    reportedStatus = undefined;
  }

  function beginWork() {
    cancelIdle();
    interrupted = false;

    if (reportedStatus === "busy") return false;

    runningDuringWait.clear();
    reportedStatus = "busy";

    return true;
  }

  on("session.start", async ($, event, next) => {
    resetReporting();
    hasSessionState = Boolean(await getSessionStatus($));
    await report($, reports, "start");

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

  // An unknown literal event prevents older builds from loading the whole mod.
  on("session.*", async ($, event, next) => {
    if (next.event === "session.stop" && event.isTurnRunning) interrupted = true;
    if (next.event !== "session.state") return next(event);

    hasSessionState = true;

    // Local dialogs and commands also change session state. Only a turn or
    // manual compaction starts work that can request attention.
    if (!reportedStatus) return next(event);

    cancelIdle();

    const sessionId = await $.session.id();

    if (event.status === "idle") {
      // A background result can start another turn just after idle. The abort
      // flag can also arrive after idle, in the main turn's completion event.
      const timer = $.clock.after(idleDelayMs, async () => {
        await reports.pending;

        const status = await getSessionStatus($);
        const currentSessionId = await $.session.id();

        if (pendingIdle !== timer || sessionId !== currentSessionId || (status && status !== "idle")) return;

        let action = "complete";

        if (interrupted) action = reportedStatus === "waiting" ? "cancel" : "idle";

        resetReporting();
        await report($, reports, action, sessionId);
      });

      pendingIdle = timer;
    } else if (event.status === "busy" && reportedStatus !== "busy") {
      runningDuringWait.clear();
      reportedStatus = "busy";
      await report($, reports, "busy", sessionId);
    } else if (event.status === "waiting" && reportedStatus !== "waiting") {
      reportedStatus = "waiting";

      // Session-wide waiting can overlap work in a background agent.
      if (backgroundAgentIds.size) {
        const agents = await getAgents($);

        if (reportedStatus !== "waiting" || pendingIdle) return next(event);

        for (const agent of agents) {
          if (agent.status === "running" && backgroundAgentIds.has(agent.id)) runningDuringWait.add(agent.id);
        }
      }

      await report($, reports, runningDuringWait.size ? "request-attention" : "complete", sessionId);
    }

    return next(event);
  });

  on("command.run", { command: "compact" }, async ($, event, next) => {
    if (hasSessionState && beginWork()) await report($, reports, "busy");

    return next(event);
  });

  on("agent.spawn", async ($, event, next) => {
    const result = await next(event);

    if (hasSessionState && event.background && result.agentId) backgroundAgentIds.add(result.agentId);

    return result;
  });

  on("turn.start", async ($, event, next) => {
    if (event.agentId && (!hasSessionState || reportedStatus === "waiting")) return next(event);

    if (beginWork()) await report($, reports, "busy");

    return next(event);
  });

  // A denied permission can end a turn as an answer without a session.stop.
  on("classic.*", { hook_event_name: "Interrupt" }, ($, event, next) => {
    if (next.event === "classic.Interrupt") interrupted = true;

    return next(event);
  });

  on("turn.complete", async ($, event, next) => {
    if (event.agentId) {
      backgroundAgentIds.delete(event.agentId);

      if (runningDuringWait.delete(event.agentId) && !runningDuringWait.size) await report($, reports, "idle");

      return next(event);
    }

    if (event.isAborted || event.reason === "aborted") interrupted = true;

    if (!hasSessionState) {
      reportedStatus = undefined;
      await report($, reports, interrupted ? "idle" : "complete");
    }

    return next(event);
  });

  on("session.end", async ($, event, next) => {
    resetReporting();
    await report($, reports, "end", event.sessionId);

    return next(event);
  });

  on("command.run", { command: "treety-link" }, async ($, event) => {
    const commandArguments = event.args.trim();
    const features = /^--features(?:=|\s+)([a-z]+(?:,[a-z]+)*)$/.exec(commandArguments);

    if (commandArguments && !features) {
      return { text: "Usage: /treety-link [--features resume,activity,attention]", isTextDisplayOnly: true };
    }

    const result = await report($, reports, "link", undefined, features?.[1]);

    if (result.success) resetReporting();

    return { text: result.text, isTextDisplayOnly: true };
  });

  on("command.run", { command: "treety-unlink" }, async ($, event) => {
    if (event.args.trim()) return { text: "Usage: /treety-unlink", isTextDisplayOnly: true };

    const result = await report($, reports, "unlink");

    if (result.success) resetReporting();

    return { text: result.text, isTextDisplayOnly: true };
  });
}

// Timer callbacks and lifecycle hooks can overlap. Keep their CLI writes in order.
function report($, reports, action, sessionId, features) {
  reports.pending = reports.pending.then(() => runTreeTY($, action, sessionId, features));

  return reports.pending;
}

async function getAgents($) {
  try {
    return (await $.agent.list()) ?? [];
  } catch {
    // Without separate evidence of work, follow the session status.
    return [];
  }
}

async function getSessionStatus($) {
  try {
    return (await $.session.info()).state?.status;
  } catch {
    return undefined;
  }
}

async function runTreeTY($, action, eventSessionId, features) {
  try {
    const hostSessionId = await $.env.get("TREETY_SESSION_ID");

    if (!hostSessionId || !(await $.env.get("TREETY_CONFIG_FILE")) || !(await $.env.get("TREETY_NODE_ID"))) {
      return { success: false, text: "Run this command in a TreeTY terminal." };
    }

    const sessionId = eventSessionId ?? await $.session.id();

    let hookEnvironment;

    try {
      hookEnvironment = await $.process.hookEnv();
    } catch {
      // Older Claude Code versions lack hookEnv. The CLI uses its parent PID.
    }

    const text = await runTerminalEvent({
      key: "claude",
      sessionId,
      hostSessionId,
      processId: hookEnvironment?.CLAUDE_PID || "parent",
      action,
      command: ["claude", "--resume", sessionId],
      cwd: action === "start" || action === "link" ? await $.session.cwd() : "",
      features,
      async runCommand(commandArguments) {
        let commandResult;

        try {
          commandResult = await $.process.run(["treety", ...commandArguments], { timeoutMs: 3000 });
        } catch {
          throw new Error("Couldn't reach TreeTY. Check that the current treety CLI is on PATH.");
        }

        if (commandResult.exitCode !== 0) throw new Error(commandResult.stderr.trim() || "TreeTY command failed.");

        return commandResult.stdout;
      },
    });

    return { success: true, text };
  } catch (error) {
    return { success: false, text: error?.message || "TreeTY command failed." };
  }
}
