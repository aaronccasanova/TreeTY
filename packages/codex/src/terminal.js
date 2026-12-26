// Edit packages/claude/hooks/terminal.js and run node scripts/sync-terminal-helper.mjs.
/**
 * @typedef {{
 *   key: string,
 *   action: string,
 *   sessionId: string,
 *   hostSessionId: string,
 *   processId: string,
 *   cwd: string,
 *   command: string[],
 *   features?: string,
 *   runCommand: (commandArguments: string[]) => string | Promise<string>,
 * }} TerminalEvent
 */

const allFeatures = ["resume", "activity", "attention"];

/** @type {Record<string, { activity?: string, attention?: string }>} */
const signals = {
  busy: { activity: "busy", attention: "clear" },
  idle: { activity: "idle" },
  "request-attention": { attention: "set" },
  complete: { activity: "idle", attention: "set" },
  cancel: { activity: "idle", attention: "clear" },
};

/** @param {TerminalEvent} event */
export async function runTerminalEvent(event) {
  if (!/^[a-zA-Z0-9_-]+$/.test(event.key) || Object.hasOwn(Object.prototype, event.key)) {
    throw new Error("Invalid integration key.");
  }

  if (![event.sessionId, event.hostSessionId].every(id =>
    typeof id === "string" && id.length && !id.startsWith("-") && !/[\s\u0000-\u001f\u007f]/.test(id)
  )) {
    throw new Error("Invalid session ID.");
  }

  if (event.processId !== "parent" &&
    (!/^[1-9][0-9]*$/.test(event.processId) || !Number.isSafeInteger(Number(event.processId)))) {
    throw new Error("Invalid reporter PID.");
  }

  const linkPath = `/integrations/${event.key}`;
  const reporter = [
    "--reporter", event.sessionId, "--pid", event.processId, "--session", event.hostSessionId,
    "--metadata-path", `${linkPath}/sessionId`,
  ];

  if (event.action === "end") {
    await event.runCommand(["report", "--activity", "unregister", "--attention", "unregister", ...reporter]);

    return "";
  }

  const setup = ["start", "link", "unlink"].includes(event.action);

  if (!setup && !Object.hasOwn(signals, event.action)) throw new Error("Unknown terminal event.");

  const link = setup
    ? await configureTerminal(event, linkPath)
    : JSON.parse(await event.runCommand(["metadata", "get"]))?.integrations?.[event.key];
  const features = link?.sessionId === event.sessionId ? getFeatures(link.features) : [];
  const activity = features.includes("activity");
  const attention = features.includes("attention");
  const changes = [];

  if (setup) {
    changes.push("--activity", activity ? "register" : "unregister");
    changes.push("--attention", attention ? "register" : "unregister");

    if (features.length && (!activity || !attention)) changes.push("--unregister-by-path");
  } else {
    if (link?.sessionId !== event.sessionId) return "";

    const update = signals[event.action];
    const workEvent = event.action !== "request-attention";

    // A changed selection can leave this process holding a previous registration.
    if (activity && update?.activity) changes.push("--activity", update.activity);
    if (!activity && workEvent) changes.push("--activity", "unregister");
    if (attention && update?.attention) changes.push("--attention", update.attention);
    if (!attention && workEvent) changes.push("--attention", "unregister");
    if (event.action === "busy" && (activity || attention)) changes.push("--register-if-missing");
  }

  if (changes.length) {
    await event.runCommand([
      "report", ...changes, ...reporter, "--if-metadata-at", linkPath, "--if-metadata", JSON.stringify(link ?? null),
    ]);
  }

  if (event.action === "link") return `Linked ${event.key} with ${features.join(", ")}.`;
  if (event.action === "unlink") return `Unlinked ${event.key}.`;

  return "";
}

/**
 * @param {TerminalEvent} event
 * @param {string} linkPath
 */
async function configureTerminal(event, linkPath) {
  const { node: terminal, revision } = JSON.parse(await event.runCommand(["show", "--revision"]));

  if (terminal?.kind !== "terminal" || typeof revision !== "string" || !revision) throw new Error("Linking requires a TreeTY terminal.");

  const metadata = terminal.metadata === undefined ? {} : terminal.metadata;
  const integrations = metadata?.integrations === undefined ? {} : metadata.integrations;
  const link = integrations?.[event.key];
  const changes = [];

  if (event.action === "link") {
    const parents = [metadata, integrations, link === undefined ? {} : link];

    if (!parents.every(value => value && typeof value === "object" && !Array.isArray(value))) {
      throw new Error("Linking requires metadata, integrations, and the link to be objects.");
    }

    const features = getFeatures(event.features?.split(","));

    if (!features.length) throw new Error("Choose resume, activity, or attention, each at most once.");

    integrations[event.key] = { ...link, sessionId: event.sessionId, features };
    changes.push("--metadata-path", linkPath, "--metadata", JSON.stringify(integrations[event.key]));

    if (features.includes("resume")) changes.push("--cwd", event.cwd, "--", ...event.command);
  } else if (event.action === "unlink") {
    if (link?.sessionId === undefined) return link;
    if (link.sessionId !== event.sessionId) throw new Error("This terminal is linked to another session.");

    const resume = getFeatures(link.features).includes("resume");
    const command = terminal.command;

    delete link.sessionId;
    delete link.features;
    changes.push("--metadata-path", linkPath, "--metadata", JSON.stringify(link));

    if (resume && command?.executable === event.command[0] &&
      JSON.stringify(command.args ?? []) === JSON.stringify(event.command.slice(1))) {
      changes.push("--clear-command");
    }
  } else if (link?.sessionId === event.sessionId && link.features !== undefined &&
    getFeatures(link.features).includes("resume") && !terminal.command) {
    if (terminal.cwd === undefined) changes.push("--cwd", event.cwd);
    changes.push("--", ...event.command);
  }

  if (changes.length) {
    await event.runCommand(["configure", "--session", event.hostSessionId, "--if-revision", revision, ...changes]);
  }

  return integrations?.[event.key];
}

/** @param {unknown} value */
function getFeatures(value) {
  if (value === undefined) return allFeatures;
  if (!Array.isArray(value) || !value.length) return [];

  const features = allFeatures.filter(feature => value.includes(feature));

  return features.length === value.length ? features : [];
}
