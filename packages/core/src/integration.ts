import * as util from "node:util";

import {
  JsonValue,
  TerminalCommandConfig,
  TreeConfig,
  TreeNodeReporter,
  TreeNodeSessionState,
  TreeNodeState,
  TreeTerminalConfig,
} from "./model";
import { updateTreeNode } from "./tree-editor";

type IntegrationFeature = "resume" | "activity" | "attention";

export type TerminalIntegrationEvent = {
  key: string;
  reporter: Omit<TreeNodeReporter, "metadataPath">;
} & (
  | { action: "link"; command: TerminalCommandConfig; cwd: string; features?: string[] }
  | { action: "unlink"; command: TerminalCommandConfig }
  | { action: "start"; command?: TerminalCommandConfig; cwd?: string }
  | { action: "busy" | "idle" | "request-attention" | "complete" | "cancel" | "end" }
);

const integrationFeatures: IntegrationFeature[] = ["resume", "activity", "attention"];

/** Called with the current terminal and runtime under the config and state locks. */
export function applyTerminalIntegrationEvent(
  treeConfig: TreeConfig,
  terminal: TreeTerminalConfig,
  nodeState: TreeNodeState,
  session: TreeNodeSessionState,
  event: TerminalIntegrationEvent,
): TreeConfig {
  if (!/^[a-zA-Z0-9_-]+$/.test(event.key) || Object.hasOwn(Object.prototype, event.key)) {
    throw new Error("Invalid integration key.");
  }

  const reporter = { ...event.reporter, metadataPath: `/integrations/${event.key}/sessionId` };
  const metadata = terminal.metadata === undefined ? {} : terminal.metadata;
  const integrations = isMetadataObject(metadata) ? metadata.integrations : undefined;
  const integration = isMetadataObject(integrations) ? integrations[event.key] : undefined;
  const link = isMetadataObject(integration) ? integration : undefined;
  const matches = link?.sessionId === reporter.reporterId;
  const features = matches ? getIntegrationFeatures(link?.features) : undefined;

  if (event.action === "link") {
    const selectedFeatures = getIntegrationFeatures(event.features);

    if (!selectedFeatures) {
      throw new Error("Choose one or more of resume, activity, and attention, each at most once.");
    }

    if (!isMetadataObject(metadata) || (integrations !== undefined && !isMetadataObject(integrations)) ||
      (integration !== undefined && !link)) {
      throw new Error("Linking requires objects at metadata, integrations, and the integration key.");
    }

    const updatedTreeConfig = updateTreeNode(treeConfig, {
      nodeId: terminal.id,
      metadataAction: "replace",
      metadata: {
        ...metadata,
        integrations: {
          ...integrations,
          [event.key]: { ...link, sessionId: reporter.reporterId, features: selectedFeatures },
        },
      },
      ...(selectedFeatures.includes("resume") ? { command: event.command, cwd: event.cwd } : {}),
    });

    updateIntegrationReports(session, nodeState, reporter, "start", selectedFeatures);

    return updatedTreeConfig;
  }

  if (event.action === "unlink") {
    if (link?.sessionId !== undefined && !matches) {
      throw new Error("This terminal is linked to another session.");
    }

    updateIntegrationReports(session, nodeState, reporter, "end");

    if (!matches || !link || !isMetadataObject(metadata) || !isMetadataObject(integrations)) return treeConfig;

    const remainingSettings = { ...link };

    delete remainingSettings.sessionId;
    delete remainingSettings.features;

    const ownsCommand = features?.includes("resume") && util.isDeepStrictEqual(terminal.command, event.command);

    return updateTreeNode(treeConfig, {
      nodeId: terminal.id,
      metadataAction: "replace",
      metadata: { ...metadata, integrations: { ...integrations, [event.key]: remainingSettings } },
      ...(ownsCommand ? { command: null } : {}),
    });
  }

  updateIntegrationReports(session, nodeState, reporter, event.action, features);

  // A launcher can request resume on an empty leaf. Never replace its startup command.
  if (event.action === "start" && event.command && !terminal.command &&
    link?.features !== undefined && features?.includes("resume")) {
    return updateTreeNode(treeConfig, {
      nodeId: terminal.id,
      command: event.command,
      cwd: terminal.cwd ?? event.cwd,
    });
  }

  return treeConfig;
}

function updateIntegrationReports(
  session: TreeNodeSessionState,
  nodeState: TreeNodeState,
  reporter: TreeNodeReporter,
  action: Exclude<TerminalIntegrationEvent["action"], "link" | "unlink">,
  features?: IntegrationFeature[],
): void {
  const activity = action !== "end" && features?.includes("activity");
  const attention = action !== "end" && features?.includes("attention");

  function ownsReport(previous?: TreeNodeReporter): boolean {
    return previous?.reporterId === reporter.reporterId && previous.processId === reporter.processId &&
      previous.metadataPath === reporter.metadataPath;
  }

  function canRetire(previous?: TreeNodeReporter): boolean {
    if (action !== "start" || !features) return ownsReport(previous);

    return previous?.metadataPath === reporter.metadataPath;
  }

  const previous = activity ? session.activity : session.attentionReporter;

  if (action === "request-attention") {
    if (attention && ownsReport(previous)) nodeState.needsAttention = true;

    return;
  }

  if (!activity && canRetire(session.activity)) delete session.activity;
  if ((!attention || activity) && canRetire(session.attentionReporter)) delete session.attentionReporter;
  if (!activity && !attention) return;

  // Only an explicit start or link may take a slot away from another process.
  if (action !== "start" && !ownsReport(previous) && (action !== "busy" || previous)) return;

  if (activity) {
    session.activity = { ...reporter, state: action === "busy" ? "busy" : "idle" };
  } else {
    session.attentionReporter = reporter;
  }

  if (!attention) return;
  if (action === "busy" || action === "cancel") delete nodeState.needsAttention;
  if (action === "complete") nodeState.needsAttention = true;
}

function getIntegrationFeatures(value: unknown): IntegrationFeature[] | undefined {
  if (value === undefined) return integrationFeatures;
  if (!Array.isArray(value) || !value.length) return undefined;

  const selectedFeatures = integrationFeatures.filter((feature) => value.includes(feature));

  return selectedFeatures.length === value.length ? selectedFeatures : undefined;
}

function isMetadataObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
