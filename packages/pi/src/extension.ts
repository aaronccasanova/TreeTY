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

type ActivityReport =
  | { action: "register"; signals?: "activity" | "attention" }
  | { action: "busy" | "unregister" }
  | { action: "idle"; markAttention?: boolean };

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
const piSessionMetadataPath = "/integrations/pi/sessionId";

export default function registerTreeTYExtension(
  extensionAPI: PiExtensionAPI,
): void {
  let reporter: PiSessionLink | undefined;
  let registeredSessionId: string | undefined;
  let uiPromptActive = false;
  let pendingOperation = Promise.resolve();

  const runSerializedOperation = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const nextOperation = pendingOperation.then(operation);

    pendingOperation = nextOperation.then(() => {}, () => {});

    return nextOperation;
  };

  const runLinkedOperation = (
    extensionContext: PiExtensionContext,
    operation: (link: PiSessionLink) => Promise<void>,
  ): Promise<void> => {
    // Capture before queueing: Pi can replace its session while an operation waits.
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(async () => {
      if (reporter?.sessionId !== piSessionId) return;

      await operation(reporter);
    });
  };

  const unregisterReporter = async (piSessionId: string): Promise<void> => {
    // Stop callbacks immediately, but remember which registration to retry if cleanup fails.
    reporter = undefined;
    uiPromptActive = false;
    await signalTreeTYActivity(extensionAPI, piSessionId, { action: "unregister" });
    registeredSessionId = undefined;
  };

  const updateReporter = async (
    link: PiSessionLink | undefined,
    extensionContext: PiExtensionContext,
  ): Promise<void> => {
    const signals = link?.features.filter((feature) => feature !== "resume");

    reporter = undefined;

    if (registeredSessionId && (!signals?.length || registeredSessionId !== link?.sessionId)) {
      await unregisterReporter(registeredSessionId);
    }

    if (!link || !signals?.length) return;

    await signalTreeTYActivity(extensionAPI, link.sessionId, {
      action: "register",
      signals: signals.length === 1 ? signals[0] : undefined,
    });

    registeredSessionId = link.sessionId;
    reporter = link;

    if (!extensionContext.isIdle() && !uiPromptActive) {
      await signalTreeTYActivity(extensionAPI, link.sessionId, { action: "busy" });
    }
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
    description: "Link this Pi session to its TreeTY terminal. Select the complete feature set. Resume configures startup and cwd, activity reports work, and attention clears on work and marks completion. Defaults to all three.",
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
        reporter = undefined;
        registeredSessionId = undefined;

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
    extensionAPI.on(eventName, (_event, extensionContext) => runLinkedOperation(extensionContext, async (link) => {
      if (uiPromptActive) return;

      await signalTreeTYActivity(extensionAPI, link.sessionId, { action: "busy" });
    }));
  }

  extensionAPI.on("agent_settled", (_event, extensionContext) => runLinkedOperation(extensionContext, async (link) => {
    // Older Pi releases allow an earlier settled handler to start another run.
    if (!extensionContext.isIdle()) return;

    await signalTreeTYActivity(extensionAPI, link.sessionId, {
      action: "idle",
      markAttention: link.features.includes("attention"),
    });
  }));

  for (const eventName of ["session_compact", "session_compact_failed"] as const) {
    extensionAPI.on(eventName, (event, extensionContext) => runLinkedOperation(extensionContext, async (link) => {
      // Automatic compaction belongs to the run and must wait for agent_settled.
      if (!getValueIsRecord(event) || event["reason"] !== "manual") return;

      // Failed compaction clears its flag first, so another handler may have started a run.
      if (eventName === "session_compact_failed" && !extensionContext.isIdle()) return;

      // Pi emits manual success before ctx.isIdle() becomes true.
      const markAttention = eventName === "session_compact" && link.features.includes("attention");

      if (!markAttention && !link.features.includes("activity")) return;

      await signalTreeTYActivity(extensionAPI, link.sessionId, { action: "idle", markAttention });
    }));
  }

  extensionAPI.on("ui_prompt_start", (_event, extensionContext) => runLinkedOperation(extensionContext, async (link) => {
    uiPromptActive = true;

    if (link.features.includes("activity")) {
      await signalTreeTYActivity(extensionAPI, link.sessionId, { action: "idle" });
    }
  }));

  extensionAPI.on("ui_prompt_end", (_event, extensionContext) => runLinkedOperation(extensionContext, async (link) => {
    uiPromptActive = false;

    if (extensionContext.isIdle() || !link.features.includes("activity")) return;

    await signalTreeTYActivity(extensionAPI, link.sessionId, { action: "busy" });
  }));

  extensionAPI.on("session_shutdown", (_event, extensionContext) => {
    const piSessionId = extensionContext.sessionManager.getSessionId();

    return runSerializedOperation(async () => {
      if (registeredSessionId === piSessionId) await unregisterReporter(piSessionId);
    });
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
  const treeTYNodeResult = await runTreeTYCommand(extensionAPI, ["show"]);
  const treeTYNode: unknown = JSON.parse(treeTYNodeResult.stdout);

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
    integrations.pi = piIntegration;
    metadata.integrations = integrations;
  } else {
    delete piIntegration.sessionId;
    delete piIntegration.features;
  }

  // Change the metadata and optional launch settings together against the same snapshot.
  const configureArguments = ["configure", "--if-node", treeTYNodeResult.stdout, "--metadata", JSON.stringify(metadata)];

  if (setup?.features.includes("resume")) {
    configureArguments.push("--cwd", setup.cwd, "--", "pi", "--session", piSessionId);
  } else if (ownsResumeCommand) {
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

async function signalTreeTYActivity(
  extensionAPI: PiExtensionAPI,
  piSessionId: string,
  report: ActivityReport,
): Promise<void> {
  const activityArguments = [
    "activity",
    report.action,
    "--reporter",
    piSessionId,
    "--pid",
    String(process.pid),
    "--metadata-path",
    piSessionMetadataPath,
  ];

  if (report.action === "register" && report.signals) activityArguments.push("--signals", report.signals);
  if (report.action === "idle" && report.markAttention) activityArguments.push("--attention", "set");

  await runTreeTYCommand(extensionAPI, activityArguments);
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
