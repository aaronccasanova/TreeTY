interface PiSessionManager {
  getSessionId(): string;
}

interface PiExtensionContext {
  cwd: string;
  isIdle(): boolean;
  sessionManager: PiSessionManager;
}

interface PiCommandContext extends PiExtensionContext {
  ui: {
    notify(message: string, level: "info"): void;
  };
}

interface PiCommand {
  description: string;
  handler(commandArguments: string, commandContext: PiCommandContext): Promise<void>;
}

interface PiCommandResult {
  code: number;
  stderr: string;
  stdout: string;
}

interface PiToolResult {
  content: { type: "text"; text: string }[];
  details: undefined;
}

type PiLinkFeature = typeof piLinkFeatures[number];

interface PiSessionLink {
  sessionId: string;
  features: PiLinkFeature[];
}

interface PiTool {
  name: string;
  label: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    additionalProperties: false;
  };
  prepareArguments?(parameters: unknown): Record<string, unknown>;
  executionMode: "sequential";
  execute(
    toolCallId: string,
    parameters: { features?: unknown },
    signal: AbortSignal | undefined,
    onUpdate: ((toolResult: PiToolResult) => void) | undefined,
    extensionContext: PiExtensionContext,
  ): Promise<PiToolResult>;
}

interface PiReporter {
  sessionId: string;
  activity: boolean;
  attention: boolean;
}

type PiReport = "register" | "unregister" | "busy" | "idle";

interface PiLinkUpdate {
  changed: boolean;
  preservedCommand: boolean;
}

type PiEventName =
  | "agent_settled"
  | "agent_start"
  | "before_agent_start"
  | "session_before_compact"
  | "session_compact"
  | "session_compact_failed"
  | "session_shutdown"
  | "session_start"
  | "ui_prompt_end"
  | "ui_prompt_start";

interface PiExtensionAPI {
  exec(command: string, commandArguments: string[]): Promise<PiCommandResult>;
  on(
    eventName: PiEventName,
    eventHandler: (
      event: unknown,
      extensionContext: PiExtensionContext,
    ) => Promise<void>,
  ): void;
  registerCommand(commandName: string, command: PiCommand): void;
  registerTool(tool: PiTool): void;
}

const treeTYConfigFileEnvironmentName = "TREETY_CONFIG_FILE";
const treeTYNodeIdEnvironmentName = "TREETY_NODE_ID";
const treeTYSessionIdEnvironmentName = "TREETY_SESSION_ID";
const piLinkFeatures = ["resume", "activity", "attention"] as const;
const piMetadataPath = "/integrations/pi";
const piSessionMetadataPath = `${piMetadataPath}/sessionId`;

export default function registerTreeTYExtension(
  extensionAPI: PiExtensionAPI,
): void {
  let registeredReporter: PiReporter | undefined;
  let reportingEnabled = false;
  let uiPromptActive = false;
  let pendingOperation = Promise.resolve();

  const runSerializedOperation = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const nextOperation = pendingOperation.then(operation);

    pendingOperation = nextOperation.then(() => {}, () => {});

    return nextOperation;
  };

  const runLinkedOperation = (
    extensionContext: PiExtensionContext,
    operation: (reporter: PiReporter) => Promise<void>,
  ): Promise<void> => {
    // Capture before queueing: Pi can replace its session while an operation waits.
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(async () => {
      if (!reportingEnabled || registeredReporter?.sessionId !== piSessionId) return;

      await operation(registeredReporter);
    });
  };

  const reportPiEvent = async (
    reporter: PiReporter,
    event: PiReport,
    idleAttention?: "set" | "clear",
  ): Promise<void> => {
    const reportArguments = ["report"];
    const attention = event === "busy" ? "clear" : event === "idle" ? idleAttention : event;

    // A feature change releases the old signal in the same write that claims the new one.
    if (reporter.activity) reportArguments.push("--activity", event);
    else if (event === "register" && registeredReporter?.activity) reportArguments.push("--activity", "unregister");

    if (reporter.attention && attention) reportArguments.push("--attention", attention);
    else if (event === "register" && registeredReporter?.attention) reportArguments.push("--attention", "unregister");

    if (reportArguments.length === 1) return;

    await runTreeTYCommand(extensionAPI, [
      ...reportArguments,
      "--reporter", reporter.sessionId,
      "--pid", String(process.pid),
      "--metadata-path", piSessionMetadataPath,
    ]);
  };

  const reportSettlement = (reporter: PiReporter, completed: boolean): Promise<void> => {
    // Prompt callbacks can arrive after settlement. Only clear attention we requested for a prompt.
    const interruptedAttention = uiPromptActive ? "clear" : undefined;

    uiPromptActive = false;

    return reportPiEvent(reporter, "idle", completed ? "set" : interruptedAttention);
  };

  const unregisterReporter = async (piSessionId: string): Promise<void> => {
    if (registeredReporter?.sessionId !== piSessionId) return;

    // Stop callbacks immediately, but retain ownership for a retry if cleanup fails.
    reportingEnabled = false;
    uiPromptActive = false;
    await reportPiEvent(registeredReporter, "unregister");
    registeredReporter = undefined;
  };

  const updateReporter = async (
    link: PiSessionLink | undefined,
    extensionContext: PiExtensionContext,
  ): Promise<void> => {
    const reporter = getPiReporter(link);

    reportingEnabled = false;

    if (registeredReporter && registeredReporter.sessionId !== reporter?.sessionId) {
      await unregisterReporter(registeredReporter.sessionId);
    }

    if (!reporter) return;

    try {
      await reportPiEvent(reporter, "register");
    } catch (registrationError) {
      // A failed relink can leave the previous registration busy with callbacks disabled.
      try {
        await unregisterReporter(reporter.sessionId);
      } catch {
        // Keep the original error and retain ownership for a cleanup retry.
      }

      throw registrationError;
    }

    const promptNeedsAttention = uiPromptActive && reporter.attention && !registeredReporter?.attention;

    registeredReporter = reporter;
    reportingEnabled = true;

    if (extensionContext.isIdle()) return;
    if (promptNeedsAttention) return reportPiEvent(reporter, "idle", "set");
    if (!uiPromptActive) await reportPiEvent(reporter, "busy");
  };

  const linkSession = (
    extensionContext: PiExtensionContext,
    actionName: string,
    features: PiLinkFeature[],
  ): Promise<string> => {
    const link = { sessionId: extensionContext.sessionManager.getSessionId(), features };
    const cwd = extensionContext.cwd;

    return runSerializedOperation(async () => {
      assertTreeTYEnvironment(process.env, actionName);

      await updatePiSessionLink(extensionAPI, link.sessionId, { features, cwd });
      await updateReporter(link, extensionContext);

      if (features.length === piLinkFeatures.length) {
        return "TreeTY will resume this Pi session and show its activity and attention state.";
      }

      return `Linked this Pi session with ${features.join(" and ")}.`;
    });
  };

  const unlinkSession = (
    extensionContext: PiExtensionContext,
    actionName: string,
  ): Promise<string> => {
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(async () => {
      assertTreeTYEnvironment(process.env, actionName);

      const piLinkUpdate = await updatePiSessionLink(extensionAPI, piSessionId);

      await unregisterReporter(piSessionId);

      const message = piLinkUpdate.changed
        ? "Unlinked this Pi session. The terminal and saved conversation are preserved."
        : "This Pi session is already unlinked from this TreeTY terminal.";

      return piLinkUpdate.preservedCommand
        ? `${message} The custom startup command was left unchanged.`
        : message;
    });
  };

  const linkCommand: PiCommand = {
    description: "Link this session to TreeTY. Optional --features resume,activity,attention (defaults to all).",
    handler: async (commandArguments, commandContext) => {
      const features = parseLinkArguments(commandArguments);
      const message = await linkSession(commandContext, "/treety-link", features);

      commandContext.ui.notify(message, "info");
    },
  };

  extensionAPI.registerCommand("treety-link", linkCommand);
  extensionAPI.registerCommand("treety-setup", {
    ...linkCommand,
    description: "Compatibility alias for /treety-link",
  });

  extensionAPI.registerCommand("treety-unlink", {
    description: "Unlink this Pi session while keeping the TreeTY terminal",
    handler: async (_commandArguments, commandContext) => {
      const message = await unlinkSession(commandContext, "/treety-unlink");

      commandContext.ui.notify(message, "info");
    },
  });

  extensionAPI.registerTool({
    name: "treety_link",
    label: "Link TreeTY session",
    description: "Link this Pi session to its TreeTY terminal. Select the complete feature set. Resume configures startup and cwd, activity reports work, and attention marks blocking prompts and completed work. Defaults to all three.",
    parameters: {
      type: "object",
      properties: {
        features: {
          type: "array",
          items: { type: "string", enum: piLinkFeatures },
          minItems: 1,
          uniqueItems: true,
        },
      },
      additionalProperties: false,
    },
    prepareArguments: (parameters) => {
      // Pi can coerce null to an omitted option, which would enable resume.
      if (!getValueIsRecord(parameters) || (parameters.features !== undefined && !Array.isArray(parameters.features))) {
        throw new Error("Supply features as an array of TreeTY feature names.");
      }

      return parameters;
    },
    executionMode: "sequential",
    execute: async (_toolCallId, parameters, _signal, _onUpdate, extensionContext) => {
      const features = parsePiLinkFeatures(parameters.features);
      const message = await linkSession(extensionContext, "treety_link", features);

      return { content: [{ type: "text", text: message }], details: undefined };
    },
  });

  extensionAPI.registerTool({
    name: "treety_unlink",
    label: "Unlink TreeTY session",
    description: "Unlink the current Pi session from its TreeTY terminal and stop activity and attention signals. Keeps the terminal open and saved session history intact. Requires a TreeTY terminal.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    executionMode: "sequential",
    execute: async (_toolCallId, _parameters, _signal, _onUpdate, extensionContext) => {
      const message = await unlinkSession(extensionContext, "treety_unlink");

      return { content: [{ type: "text", text: message }], details: undefined };
    },
  });

  extensionAPI.on("session_start", (_event, extensionContext) => {
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(async () => {
      uiPromptActive = false;

      if (!getEnvironmentIsTreeTY(process.env)) {
        reportingEnabled = false;
        registeredReporter = undefined;

        return;
      }

      // A failed or stale metadata read must not leave the previous reporter active.
      let link: PiSessionLink | undefined;

      try {
        const metadataContent = await getTreeTYNodeMetadataContent(extensionAPI);
        const piSessionLink = getPiSessionLink(JSON.parse(metadataContent));

        if (piSessionLink?.sessionId === piSessionId) link = piSessionLink;
      } finally {
        await updateReporter(link, extensionContext);
      }
    });
  });

  for (const eventName of ["before_agent_start", "agent_start", "session_before_compact"] as const) {
    extensionAPI.on(eventName, (_event, extensionContext) => runLinkedOperation(extensionContext, async (reporter) => {
      if (uiPromptActive) return;

      await reportPiEvent(reporter, "busy");
    }));
  }

  extensionAPI.on("agent_settled", (event, extensionContext) => runLinkedOperation(extensionContext, async (reporter) => {
    // Older Pi releases allow an earlier settled handler to start another run.
    if (!extensionContext.isIdle()) return;

    const aborted = getValueIsRecord(event) && event.aborted === true;

    await reportSettlement(reporter, !aborted);
  }));

  for (const eventName of ["session_compact", "session_compact_failed"] as const) {
    extensionAPI.on(eventName, (event, extensionContext) => runLinkedOperation(extensionContext, async (reporter) => {
      // Automatic compaction belongs to the run and must wait for agent_settled.
      if (!getValueIsRecord(event) || event["reason"] !== "manual") return;

      // Failed compaction clears its flag first, so another handler may have started a run.
      if (eventName === "session_compact_failed" && !extensionContext.isIdle()) return;

      // Pi emits manual success before ctx.isIdle() becomes true.
      await reportSettlement(reporter, eventName === "session_compact");
    }));
  }

  extensionAPI.on("ui_prompt_start", async (_event, extensionContext) => {
    // Pi doesn't await prompt callbacks. Check before queueing so a local dialog stays local.
    if (extensionContext.isIdle()) return;

    await runLinkedOperation(extensionContext, async (reporter) => {
      if (extensionContext.isIdle()) return;

      await reportPiEvent(reporter, "idle", "set");

      uiPromptActive = true;
    });
  });

  extensionAPI.on("ui_prompt_end", (_event, extensionContext) => runLinkedOperation(extensionContext, async (reporter) => {
    if (!uiPromptActive) return;

    uiPromptActive = false;

    if (extensionContext.isIdle()) return reportPiEvent(reporter, "idle", "clear");

    await reportPiEvent(reporter, "busy");
  }));

  extensionAPI.on("session_shutdown", (_event, extensionContext) => {
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(() => unregisterReporter(piSessionId));
  });
}

export function assertTreeTYEnvironment(
  environment: NodeJS.ProcessEnv,
  commandName = "/treety-link",
): void {
  if (getEnvironmentIsTreeTY(environment)) return;

  throw new Error(`${commandName} must run inside a TreeTY terminal.`);
}

function parseLinkArguments(commandArguments: string): PiLinkFeature[] {
  const argumentsContent = commandArguments.trim();

  if (!argumentsContent) return [...piLinkFeatures];

  const featuresMatch = /^--features(?:=|\s+)(.+)$/.exec(argumentsContent);

  if (!featuresMatch) throw new Error("Usage: /treety-link [--features resume,activity,attention]");

  return parsePiLinkFeatures(featuresMatch[1]!.split(",").map((feature) => feature.trim()));
}

function parsePiLinkFeatures(value: unknown): PiLinkFeature[] {
  if (value === undefined) return [...piLinkFeatures];

  if (Array.isArray(value) && value.length > 0) {
    const features = piLinkFeatures.filter((feature) => value.includes(feature));

    if (features.length === value.length) return features;
  }

  throw new Error("Choose one or more features from resume, activity, and attention, each at most once.");
}

function getPiSessionLink(metadata: unknown): PiSessionLink | undefined {
  const integrations = getValueIsRecord(metadata) ? metadata.integrations : undefined;
  const piIntegration = getValueIsRecord(integrations) ? integrations.pi : undefined;

  if (!getValueIsRecord(piIntegration) || typeof piIntegration.sessionId !== "string" || !piIntegration.sessionId) {
    return undefined;
  }

  try {
    return { sessionId: piIntegration.sessionId, features: parsePiLinkFeatures(piIntegration.features) };
  } catch {
    // Invalid feature lists grant neither reporting nor ownership of a startup command.
    return undefined;
  }
}

async function updatePiSessionLink(
  extensionAPI: PiExtensionAPI,
  piSessionId: string,
  setup?: { features: PiLinkFeature[]; cwd: string },
): Promise<PiLinkUpdate> {
  const hostSessionId = process.env[treeTYSessionIdEnvironmentName]!;
  const treeTYNodeResult = await runTreeTYCommand(extensionAPI, ["show", "--revision"]);
  const snapshot: unknown = JSON.parse(treeTYNodeResult.stdout);

  if (!getValueIsRecord(snapshot) || typeof snapshot.revision !== "string" || !snapshot.revision) {
    throw new Error("Linking and unlinking require a TreeTY node revision.");
  }

  const treeTYNode = snapshot.node;

  if (!getValueIsRecord(treeTYNode) || treeTYNode.kind !== "terminal") {
    throw new Error("Linking and unlinking require a TreeTY terminal leaf.");
  }

  const metadata = treeTYNode.metadata === undefined ? {} : treeTYNode.metadata;
  const integrations = getValueIsRecord(metadata) && metadata.integrations !== undefined ? metadata.integrations : {};
  const piIntegration = getValueIsRecord(integrations) && integrations.pi !== undefined ? integrations.pi : {};
  const command = treeTYNode.command;

  if (!getValueIsRecord(metadata) || !getValueIsRecord(integrations) || !getValueIsRecord(piIntegration)) {
    if (!setup) return { changed: false, preservedCommand: command !== undefined };

    throw new Error("Linking requires objects at metadata, metadata.integrations, and metadata.integrations.pi.");
  }

  if (!setup && piIntegration.sessionId === undefined) {
    return { changed: false, preservedCommand: command !== undefined };
  }

  if (!setup && piIntegration.sessionId !== piSessionId) {
    throw new Error("This terminal is linked to a different Pi session. Resume that session to unlink it.");
  }

  const previousLink = getPiSessionLink(metadata);
  const ownsResumeCommand = previousLink?.features.includes("resume") &&
    getValueIsRecord(command) && command.executable === "pi" &&
    Array.isArray(command.args) && command.args.length === 2 &&
    command.args[0] === "--session" && command.args[1] === previousLink.sessionId;

  if (setup) {
    piIntegration.sessionId = piSessionId;
    piIntegration.features = setup.features;
  } else {
    delete piIntegration.sessionId;
    delete piIntegration.features;
  }

  // Change the metadata and optional launch settings together against the same snapshot.
  const configureArguments = [
    "configure",
    "--if-revision", snapshot.revision,
    "--session", hostSessionId,
    "--metadata-path", piMetadataPath,
    "--metadata", JSON.stringify(piIntegration),
  ];

  if (setup?.features.includes("resume")) {
    configureArguments.push("--cwd", setup.cwd, "--", "pi", "--session", piSessionId);
  } else if (!setup && ownsResumeCommand) {
    configureArguments.push("--clear-command");
  }

  await runTreeTYCommand(extensionAPI, configureArguments);

  return { changed: true, preservedCommand: command !== undefined && !ownsResumeCommand };
}

function getEnvironmentIsTreeTY(environment: NodeJS.ProcessEnv): boolean {
  return Boolean(
    environment[treeTYConfigFileEnvironmentName] &&
      environment[treeTYNodeIdEnvironmentName] &&
      environment[treeTYSessionIdEnvironmentName],
  );
}

function getPiReporter(link: PiSessionLink | undefined): PiReporter | undefined {
  if (!link) return undefined;

  const activity = link.features.includes("activity");
  const attention = link.features.includes("attention");

  if (!activity && !attention) return undefined;

  return { sessionId: link.sessionId, activity, attention };
}

async function getTreeTYNodeMetadataContent(
  extensionAPI: PiExtensionAPI,
): Promise<string> {
  const treeTYCommandResult = await runTreeTYCommand(extensionAPI, [
    "metadata",
    "get",
  ]);

  return treeTYCommandResult.stdout;
}

async function runTreeTYCommand(
  extensionAPI: PiExtensionAPI,
  treeTYArguments: string[],
): Promise<PiCommandResult> {
  const treeTYCommandResult = await extensionAPI.exec(
    "treety",
    treeTYArguments,
  );

  if (treeTYCommandResult.code === 0) return treeTYCommandResult;

  const errorMessage =
    treeTYCommandResult.stderr.trim() ||
    treeTYCommandResult.stdout.trim() ||
    `treety exited with status ${treeTYCommandResult.code}`;

  throw new Error(errorMessage);
}

function getValueIsRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
