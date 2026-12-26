import * as childProcess from "node:child_process";
import * as url from "node:url";

import { runTerminalEvent } from "./terminal.js";

/**
 * @typedef {{
 *   cwd: string,
 *   hook_event_name: string,
 *   session_id: string,
 *   agent_id?: string,
 *   prompt?: string,
 *   source?: string,
 *   tool_name?: string,
 *   trigger?: string,
 * }} CodexHookInput
 */

const setupPrompts = new Set(["$treety-codex:treety-setup", "$treety-setup", "/treety-setup"]);

/**
 * @param {CodexHookInput} input
 * @param {{
 *   environment?: NodeJS.ProcessEnv,
 *   runCommand?: (commandArguments: string[]) => string,
 * }} [options]
 */
export async function runCodexHook(input, options = {}) {
  const action = getIntegrationAction(input);
  const environment = options.environment ?? process.env;
  const response = input.hook_event_name === "Stop" ? {} : undefined;

  if (!action || input.agent_id) return response;

  if (!environment.TREETY_CONFIG_FILE || !environment.TREETY_NODE_ID || !environment.TREETY_SESSION_ID) {
    if (action !== "link") return response;

    return { decision: "block", reason: "$treety-setup must run inside a TreeTY terminal." };
  }

  try {
    if (!input.session_id) throw new Error("Missing Codex session ID.");

    const message = await runTerminalEvent({
      key: "codex",
      action,
      sessionId: input.session_id,
      hostSessionId: environment.TREETY_SESSION_ID,
      // The POSIX hook uses exec so the parent survives each invocation.
      processId: String(process.ppid),
      cwd: input.cwd,
      command: ["codex", "resume", input.session_id],
      runCommand: options.runCommand ?? runTreeTY,
    });

    if (action === "link") return { decision: "block", reason: message };
  } catch (error) {
    // Passive hooks must never block a prompt or ask Codex to continue a finished turn.
    if (action === "link") {
      return { decision: "block", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  return response;
}

/** @param {CodexHookInput} input */
function getIntegrationAction(input) {
  switch (input.hook_event_name) {
    case "SessionStart":
      return input.source === "compact" ? undefined : "start";
    case "UserPromptSubmit":
      return setupPrompts.has(input.prompt ?? "") ? "link" : "busy";
    case "PostToolUse":
      return input.tool_name === "request_user_input_async" ? "request-attention" : undefined;
    case "PreCompact":
      return input.trigger === "manual" ? "busy" : undefined;
    case "PostCompact":
      return input.trigger === "manual" ? "complete" : undefined;
    case "Stop":
      return "complete";
    case "Interrupt":
      return "idle";
    case "SessionEnd":
      return "end";
  }
}

/** @param {string[]} commandArguments */
export function runTreeTY(commandArguments) {
  const commandResult = childProcess.spawnSync("treety", commandArguments, {
    encoding: "utf8",
    timeout: 2500,
  });

  if (commandResult.error) throw commandResult.error;
  if (commandResult.status !== 0) throw new Error(commandResult.stderr.trim() || "TreeTY command failed.");

  return commandResult.stdout.trim();
}

async function main() {
  let inputContent = "";

  process.stdin.setEncoding("utf8");

  for await (const chunk of process.stdin) inputContent += chunk;

  const input = JSON.parse(inputContent);

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Codex hook input must be a JSON object.");
  }

  const output = await runCodexHook(input);

  if (output !== undefined) process.stdout.write(`${JSON.stringify(output)}\n`);
}

const entryPointFilePath = process.argv[1];

if (entryPointFilePath && import.meta.url === url.pathToFileURL(entryPointFilePath).href) {
  await main();
}
