import * as path from "node:path";

import { formatTreeConfigContent, parseTreeConfigContent } from "./config";
import {
  getFileErrorCode,
  loadDocumentFile,
  mutateDocumentFile,
} from "./file-storage";
import { applyTerminalIntegrationEvent, TerminalIntegrationEvent } from "./integration";
import {
  ResolvedTreeNode,
  JsonValue,
  TreeNodeActivity,
  TreeNodeReporter,
  TreeNodeState,
  TreeNodeSessionState,
  TreeConfig,
  TreeNodeConfig,
  TreeState,
  TreeTerminalConfig,
} from "./model";
import { getTreeNode } from "./tree-editor";

type UnknownRecord = Record<string, unknown>;

export type SetTreeNodeActivityOptions = TreeNodeReporter & (
  | { action: "busy"; preserveAttention?: boolean; needsAttention?: never }
  | { action: "register" | "idle"; needsAttention?: boolean; preserveAttention?: never }
  | { action: "unregister"; needsAttention?: never; preserveAttention?: never }
);

export interface ReportTreeNodeAttentionOptions extends TreeNodeReporter {
  action: "register" | "set" | "clear" | "unregister";
}

type TreeNodeReport =
  | (SetTreeNodeActivityOptions & { target: "activity" })
  | (ReportTreeNodeAttentionOptions & { target: "attentionReporter" });

export class TreeStateError extends Error {
  public constructor(message: string) {
    super(message);

    this.name = "TreeStateError";
  }
}

export function createEmptyTreeState(): TreeState {
  return {
    version: 1,
    nodes: {},
  };
}

export function getTreeStateFilePath(treeConfigFilePath: string): string {
  const treeConfigFileBaseName = path.basename(treeConfigFilePath);

  if (treeConfigFileBaseName === "tree.json") {
    return path.join(path.dirname(treeConfigFilePath), "state.json");
  }

  const treeConfigName = treeConfigFileBaseName.endsWith(".json")
    ? treeConfigFileBaseName.slice(0, -".json".length)
    : treeConfigFileBaseName;

  return path.join(
    path.dirname(treeConfigFilePath),
    `${treeConfigName}.state.json`,
  );
}

export function parseTreeStateContent(treeStateFileContent: string): TreeState {
  let treeStateValue: unknown;

  try {
    treeStateValue = JSON.parse(treeStateFileContent);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    throw new TreeStateError(`TreeTY state is not valid JSON: ${errorMessage}`);
  }

  const treeStateRecord = getRecord(treeStateValue, "state");

  if (treeStateRecord.version !== 1) {
    throw new TreeStateError('Property "version" must be 1.');
  }

  const treeStateNodesRecord = getRecord(
    treeStateRecord.nodes,
    'Property "nodes"',
  );
  const nodes: TreeState["nodes"] = {};

  for (const [nodeId, treeNodeStateValue] of Object.entries(
    treeStateNodesRecord,
  )) {
    const treeNodeStateRecord = getRecord(
      treeNodeStateValue,
      `State node "${nodeId}"`,
    );

    const treeNodeState: TreeNodeState = {};

    if (treeNodeStateRecord.needsAttention !== undefined) {
      if (typeof treeNodeStateRecord.needsAttention !== "boolean") {
        throw new TreeStateError(
          `State node "${nodeId}" property "needsAttention" must be boolean.`,
        );
      }

      if (treeNodeStateRecord.needsAttention) {
        treeNodeState.needsAttention = true;
      }
    }

    if (treeNodeStateRecord.sessions !== undefined) {
      const sessionRecords = getRecord(treeNodeStateRecord.sessions, `State node "${nodeId}" sessions`);
      const sessions: Record<string, TreeNodeSessionState> = {};

      for (const [sessionId, sessionValue] of Object.entries(sessionRecords)) {
        parseReporterIdentifier(sessionId, "Terminal session ID");

        const sessionRecord = getRecord(sessionValue, `Terminal session "${sessionId}"`);
        const session: TreeNodeSessionState = {};

        if (sessionRecord.activity !== undefined) {
          session.activity = parseTreeNodeActivity(sessionRecord.activity);

          if (session.activity.sessionId !== sessionId) {
            throw new TreeStateError(`State node "${nodeId}" activity must match its registered session.`);
          }
        }

        if (sessionRecord.attentionReporter !== undefined) {
          session.attentionReporter = parseTreeNodeReporter(sessionRecord.attentionReporter);

          if (session.attentionReporter.sessionId !== sessionId) {
            throw new TreeStateError(`State node "${nodeId}" attention reporter must match its registered session.`);
          }
        }

        Object.defineProperty(sessions, sessionId, {
          value: session,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }

      if (Object.keys(sessions).length > 0) {
        treeNodeState.sessions = sessions;
      }
    }

    if (Object.keys(treeNodeState).length > 0) {
      Object.defineProperty(nodes, nodeId, {
        value: treeNodeState,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }

  return {
    version: 1,
    nodes,
  };
}

export function formatTreeStateContent(treeState: TreeState): string {
  const validatedTreeState = parseTreeStateContent(JSON.stringify(treeState));

  return `${JSON.stringify(validatedTreeState, null, 2)}\n`;
}

export function getTreeNodeNeedsAttention(
  treeNode: ResolvedTreeNode,
): boolean {
  if (treeNode.kind === "terminal") return treeNode.needsAttention;

  return treeNode.children.some((childTreeNode) =>
    getTreeNodeNeedsAttention(childTreeNode),
  );
}

export function getAffectedTreeNodeAttentionIds(
  treeNodes: readonly ResolvedTreeNode[],
  previousTreeState: TreeState,
  treeState: TreeState,
): string[] {
  const stateNodeIds = new Set([
    ...Object.keys(previousTreeState.nodes),
    ...Object.keys(treeState.nodes),
  ]);
  const changedAttentionNodeIds = new Set<string>();

  for (const stateNodeId of stateNodeIds) {
    if (
      Boolean(previousTreeState.nodes[stateNodeId]?.needsAttention) ===
      Boolean(treeState.nodes[stateNodeId]?.needsAttention)
    ) {
      continue;
    }

    changedAttentionNodeIds.add(stateNodeId);
  }

  const affectedAttentionNodeIds: string[] = [];

  for (const treeNode of treeNodes) {
    addAffectedTreeNodeAttentionIds(
      treeNode,
      changedAttentionNodeIds,
      affectedAttentionNodeIds,
    );
  }

  return affectedAttentionNodeIds;
}

export async function loadTreeStateFile(
  treeConfigFilePath: string,
): Promise<TreeState> {
  try {
    return await loadDocumentFile(
      getTreeStateFilePath(treeConfigFilePath),
      parseTreeStateContent,
    );
  } catch (error) {
    if (getFileErrorCode(error) === "ENOENT") return createEmptyTreeState();

    throw error;
  }
}

type TreeNodeAttentionTarget = string | Pick<TreeNodeConfig, "id" | "kind">;

export interface TreeNodeAttentionResult {
  treeState: TreeState;
  groupTerminalNodeIds?: string[];
}

export async function setTreeNodeAttention(
  treeConfigFilePath: string,
  target: TreeNodeAttentionTarget,
  needsAttention: boolean,
  expectedSessionId?: string,
): Promise<TreeState> {
  const attentionResult = await setTreeNodeAttentionWithResult(
    treeConfigFilePath,
    target,
    needsAttention,
    expectedSessionId,
  );

  return attentionResult.treeState;
}

export async function setTreeNodeAttentionWithResult(
  treeConfigFilePath: string,
  target: TreeNodeAttentionTarget,
  needsAttention: boolean,
  expectedSessionId?: string,
): Promise<TreeNodeAttentionResult> {
  const nodeId = typeof target === "string" ? target : target.id;
  let groupTerminalNodeIds: string[] | undefined;

  const treeState = await mutateTreeStateFile(
    treeConfigFilePath,
    () => loadDocumentFile(treeConfigFilePath, parseTreeConfigContent),
    (treeState, treeConfig) => {
      const treeNodeConfig = getTreeNode(treeConfig, nodeId);

      if (!treeNodeConfig) {
        throw new TreeStateError(`Tree node "${nodeId}" does not exist.`);
      }

      if (typeof target !== "string" && target.kind !== treeNodeConfig.kind) {
        throw new TreeStateError(`Tree node "${nodeId}" is no longer a ${target.kind}.`);
      }

      if (expectedSessionId !== undefined) {
        if (treeNodeConfig.kind !== "terminal") {
          throw new TreeStateError("Session-specific attention requires a terminal node.");
        }

        if (!getTreeNodeSessionState(getTreeNodeState(treeState, nodeId), expectedSessionId)) {
          return treeState;
        }
      }

      if (treeNodeConfig.kind === "group") {
        groupTerminalNodeIds = [...getTerminalNodeIds(treeNodeConfig.children)];
      }

      const nodes = new Map(Object.entries(treeState.nodes));

      for (const terminalNodeId of groupTerminalNodeIds ?? [nodeId]) {
        const treeNodeState = nodes.get(terminalNodeId);

        if (!needsAttention) {
          if (treeNodeState) delete treeNodeState.needsAttention;

          continue;
        }

        nodes.set(terminalNodeId, { ...treeNodeState, needsAttention: true });
      }

      treeState.nodes = Object.fromEntries(nodes);

      return treeState;
    },
  );

  return { treeState, groupTerminalNodeIds };
}

export async function registerTreeNodeSession(
  treeConfigFilePath: string,
  nodeId: string,
  sessionId: string,
): Promise<TreeState> {
  parseReporterIdentifier(sessionId, "sessionId");

  return await mutateTreeStateFile(
    treeConfigFilePath,
    () => loadDocumentFile(treeConfigFilePath, parseTreeConfigContent),
    (treeState, treeConfig) => {
      assertTerminalNode(treeConfig, nodeId);

      const treeNodeState = getTreeNodeState(treeState, nodeId) ?? {};

      treeNodeState.sessions = {
        ...treeNodeState.sessions,
        [sessionId]: getTreeNodeSessionState(treeNodeState, sessionId) ?? {},
      };
      treeState.nodes = { ...treeState.nodes, [nodeId]: treeNodeState };

      return treeState;
    },
  );
}

export async function clearTreeNodeSession(
  treeConfigFilePath: string,
  nodeId: string,
  sessionId: string,
): Promise<TreeState> {
  parseReporterIdentifier(sessionId, "sessionId");

  return await mutateTreeStateFile(
    treeConfigFilePath,
    () => loadDocumentFile(treeConfigFilePath, parseTreeConfigContent),
    (treeState) => {
      const treeNodeState = getTreeNodeState(treeState, nodeId);

      if (!treeNodeState?.sessions || !getTreeNodeSessionState(treeNodeState, sessionId)) return treeState;

      delete treeNodeState.sessions[sessionId];

      if (Object.keys(treeNodeState.sessions).length === 0) {
        delete treeNodeState.sessions;
      }

      return treeState;
    },
  );
}

export function getTreeNodeActivity(
  treeNode: TreeNodeConfig | ResolvedTreeNode,
  treeNodeState?: TreeNodeState,
  sessionId?: string,
): TreeNodeActivity | undefined {
  const sessionIds = Object.keys(treeNodeState?.sessions ?? {});
  const selectedSessionId = sessionId ?? (sessionIds.length === 1 ? sessionIds[0] : undefined);

  if (selectedSessionId === undefined) return undefined;

  const treeNodeActivity = getTreeNodeSessionState(treeNodeState, selectedSessionId)?.activity;

  if (treeNode.kind !== "terminal" || !treeNodeActivity) return undefined;
  if (selectedSessionId !== treeNodeActivity.sessionId) return undefined;
  if (!getReporterMetadataMatches(treeNode, treeNodeActivity)) return undefined;

  return treeNodeActivity;
}

export type { TerminalIntegrationEvent } from "./integration";

export async function reportTerminalIntegrationEvent(
  treeConfigFilePath: string,
  nodeId: string,
  event: TerminalIntegrationEvent,
): Promise<void> {
  const reporter = parseTreeNodeReporter(event.reporter);

  await mutateDocumentFile(
    treeConfigFilePath,
    parseTreeConfigContent,
    formatTreeConfigContent,
    async (treeConfig) => {
      const terminal = assertTerminalNode(treeConfig, nodeId);
      let updatedTreeConfig = treeConfig;

      await mutateTreeStateFile(treeConfigFilePath, () => treeConfig, (treeState) => {
        const nodeState = getTreeNodeState(treeState, nodeId);
        const session = getTreeNodeSessionState(nodeState, reporter.sessionId);

        if (!nodeState || !session) {
          throw new TreeStateError(`Terminal session "${reporter.sessionId}" is no longer current.`);
        }

        updatedTreeConfig = applyTerminalIntegrationEvent(treeConfig, terminal, nodeState, session, { ...event, reporter });

        return treeState;
      });

      return updatedTreeConfig;
    },
  );
}

export async function setTreeNodeActivity(
  treeConfigFilePath: string,
  nodeId: string,
  options: SetTreeNodeActivityOptions,
): Promise<TreeState> {
  if (!["register", "busy", "idle", "unregister"].includes(options.action)) {
    throw new TreeStateError("Activity action must be register, busy, idle, or unregister.");
  }

  if (options.needsAttention !== undefined) {
    if (typeof options.needsAttention !== "boolean") {
      throw new TreeStateError("Activity needsAttention must be boolean.");
    }

    if (options.action !== "register" && options.action !== "idle") {
      throw new TreeStateError("Only register and idle accept an attention change.");
    }
  }

  if (options.preserveAttention !== undefined && (
    options.action !== "busy" || typeof options.preserveAttention !== "boolean"
  )) {
    throw new TreeStateError("Only busy accepts a boolean preserveAttention option.");
  }

  return await writeTreeNodeReport(treeConfigFilePath, nodeId, { ...options, target: "activity" });
}

export async function reportTreeNodeAttention(
  treeConfigFilePath: string,
  nodeId: string,
  options: ReportTreeNodeAttentionOptions,
): Promise<TreeState> {
  if (!["register", "set", "clear", "unregister"].includes(options.action)) {
    throw new TreeStateError("Attention report action must be register, set, clear, or unregister.");
  }

  return await writeTreeNodeReport(treeConfigFilePath, nodeId, { ...options, target: "attentionReporter" });
}

async function writeTreeNodeReport(
  treeConfigFilePath: string,
  nodeId: string,
  report: TreeNodeReport,
): Promise<TreeState> {
  // Keep metadata validation and attention updates ordered with config writes.
  let updatedTreeState: TreeState | undefined;

  await mutateDocumentFile(
    treeConfigFilePath,
    parseTreeConfigContent,
    formatTreeConfigContent,
    async (treeConfig) => {
      updatedTreeState = await mutateTreeStateFile(
        treeConfigFilePath,
        () => treeConfig,
        (treeState) => applyTreeNodeReport(treeState, treeConfig, nodeId, report),
      );

      return treeConfig;
    },
  );

  return updatedTreeState!;
}

export async function pruneTreeStateFile(
  treeConfigFilePath: string,
  treeConfig: TreeConfig,
): Promise<TreeState> {
  return await mutateTreeStateFile(
    treeConfigFilePath,
    () => treeConfig,
    (treeState) => treeState,
  );
}

async function mutateTreeStateFile(
  treeConfigFilePath: string,
  getTreeConfig: () => TreeConfig | Promise<TreeConfig>,
  mutateTreeState: (
    treeState: TreeState,
    treeConfig: TreeConfig,
  ) => TreeState,
): Promise<TreeState> {
  return await mutateDocumentFile(
    getTreeStateFilePath(treeConfigFilePath),
    parseTreeStateContent,
    formatTreeStateContent,
    async (treeState) => {
      const treeConfig = await getTreeConfig();
      const updatedTreeState = mutateTreeState(treeState, treeConfig);
      const terminalNodeIds = getTerminalNodeIds(treeConfig.tree);

      for (const stateNodeId of Object.keys(updatedTreeState.nodes)) {
        if (
          terminalNodeIds.has(stateNodeId) &&
          Object.keys(updatedTreeState.nodes[stateNodeId]!).length > 0
        ) {
          continue;
        }

        delete updatedTreeState.nodes[stateNodeId];
      }

      return updatedTreeState;
    },
    (treeState) => treeState,
    { createDocument: createEmptyTreeState },
  );
}

function addAffectedTreeNodeAttentionIds(
  treeNode: ResolvedTreeNode,
  changedAttentionNodeIds: ReadonlySet<string>,
  affectedAttentionNodeIds: string[],
): boolean {
  if (treeNode.kind === "terminal") {
    if (!changedAttentionNodeIds.has(treeNode.id)) return false;

    affectedAttentionNodeIds.push(treeNode.id);

    return true;
  }

  let hasAffectedDescendant = false;

  for (const childTreeNode of treeNode.children) {
    if (
      addAffectedTreeNodeAttentionIds(
        childTreeNode,
        changedAttentionNodeIds,
        affectedAttentionNodeIds,
      )
    ) {
      hasAffectedDescendant = true;
    }
  }

  if (hasAffectedDescendant) {
    affectedAttentionNodeIds.push(treeNode.id);
  }

  return hasAffectedDescendant;
}

function getTerminalNodeIds(treeNodeConfigs: TreeNodeConfig[]): Set<string> {
  const terminalNodeIds = new Set<string>();
  const pendingTreeNodeConfigs = [...treeNodeConfigs];

  while (pendingTreeNodeConfigs.length > 0) {
    const treeNodeConfig = pendingTreeNodeConfigs.shift();

    if (!treeNodeConfig) continue;

    if (treeNodeConfig.kind === "group") {
      pendingTreeNodeConfigs.unshift(...treeNodeConfig.children);

      continue;
    }

    terminalNodeIds.add(treeNodeConfig.id);
  }

  return terminalNodeIds;
}

function getRecord(value: unknown, location: string): UnknownRecord {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as UnknownRecord;
  }

  throw new TreeStateError(`${location} must be an object.`);
}

function applyTreeNodeReport(
  treeState: TreeState,
  treeConfig: TreeConfig,
  nodeId: string,
  report: TreeNodeReport,
): TreeState {
  const reporter = parseTreeNodeReporter(report);
  const treeNode = assertTerminalNode(treeConfig, nodeId);
  const treeNodeState = getTreeNodeState(treeState, nodeId);
  const treeNodeSessionState = getTreeNodeSessionState(treeNodeState, reporter.sessionId);

  if (!treeNodeState || !treeNodeSessionState) {
    throw new TreeStateError(`Terminal session "${reporter.sessionId}" is no longer current.`);
  }

  if (report.action !== "register") {
    const previousReporter = treeNodeSessionState[report.target];

    if (
      previousReporter?.reporterId !== reporter.reporterId ||
      previousReporter.processId !== reporter.processId ||
      previousReporter.sessionId !== reporter.sessionId
    ) {
      if (report.action === "unregister") return treeState;

      throw new TreeStateError("Reporter is no longer registered for this terminal.");
    }

    if (report.action === "unregister") {
      delete treeNodeSessionState[report.target];

      return treeState;
    }

    if (reporter.metadataPath !== undefined && reporter.metadataPath !== previousReporter.metadataPath) {
      throw new TreeStateError("Reporter metadata guard cannot change after registration.");
    }

    if (previousReporter.metadataPath !== undefined) reporter.metadataPath = previousReporter.metadataPath;
  }

  if (!getReporterMetadataMatches(treeNode, reporter)) {
    throw new TreeStateError("Reporter does not match the current node metadata.");
  }

  let needsAttention: boolean | undefined;

  if (report.target === "activity") {
    treeNodeSessionState.activity = { ...reporter, state: report.action === "busy" ? "busy" : "idle" };
    needsAttention = report.action === "busy" && !report.preserveAttention ? false : report.needsAttention;
  } else if (report.action === "register") {
    treeNodeSessionState.attentionReporter = reporter;
  } else {
    needsAttention = report.action === "set";
  }

  if (needsAttention === false) delete treeNodeState.needsAttention;
  if (needsAttention === true) treeNodeState.needsAttention = true;

  return treeState;
}

function parseTreeNodeActivity(activityValue: unknown): TreeNodeActivity {
  const activityRecord = getRecord(activityValue, "Activity");

  if (activityRecord.state !== "busy" && activityRecord.state !== "idle") {
    throw new TreeStateError('Activity state must be "busy" or "idle".');
  }

  return { ...parseTreeNodeReporter(activityRecord), state: activityRecord.state };
}

function parseTreeNodeReporter(reporterValue: unknown): TreeNodeReporter {
  const reporterRecord = getRecord(reporterValue, "Reporter");
  const sessionId = parseReporterIdentifier(reporterRecord.sessionId, "Reporter sessionId");
  const reporterId = parseReporterIdentifier(reporterRecord.reporterId, "Reporter reporterId");

  if (
    typeof reporterRecord.processId !== "number" ||
    !Number.isSafeInteger(reporterRecord.processId) ||
    reporterRecord.processId <= 0
  ) {
    throw new TreeStateError("Reporter processId must be a positive integer.");
  }

  const reporter: TreeNodeReporter = { sessionId, reporterId, processId: reporterRecord.processId };

  if (reporterRecord.metadataPath !== undefined) {
    if (typeof reporterRecord.metadataPath !== "string") {
      throw new TreeStateError("Reporter metadataPath must be a JSON Pointer.");
    }

    parseReporterMetadataPath(reporterRecord.metadataPath);
    reporter.metadataPath = reporterRecord.metadataPath;
  }

  return reporter;
}

function parseReporterIdentifier(identifier: unknown, location: string): string {
  if (typeof identifier === "string" && /^[^\s\u0000-\u001f\u007f]+$/.test(identifier)) {
    return identifier;
  }

  throw new TreeStateError(`${location} must be a non-empty identifier without whitespace.`);
}

function parseReporterMetadataPath(metadataPath: string): string[] {
  if (metadataPath === "") return [];

  if (!metadataPath.startsWith("/") || /~(?:[^01]|$)/.test(metadataPath)) {
    throw new TreeStateError("Reporter metadataPath must be a valid JSON Pointer.");
  }

  return metadataPath.slice(1).split("/").map((metadataPathSegment) =>
    metadataPathSegment.replace(/~1/g, "/").replace(/~0/g, "~"),
  );
}

function getReporterMetadataMatches(
  treeNode: TreeNodeConfig | ResolvedTreeNode,
  reporter: TreeNodeReporter,
): boolean {
  if (reporter.metadataPath === undefined) return true;

  let metadataValue = treeNode.metadata;

  for (const metadataPathSegment of parseReporterMetadataPath(reporter.metadataPath)) {
    if (
      typeof metadataValue !== "object" ||
      metadataValue === null ||
      !Object.prototype.hasOwnProperty.call(metadataValue, metadataPathSegment)
    ) {
      return false;
    }

    metadataValue = (metadataValue as Record<string, JsonValue>)[metadataPathSegment];
  }

  return metadataValue === reporter.reporterId;
}

function assertTerminalNode(treeConfig: TreeConfig, nodeId: string): TreeTerminalConfig {
  const treeNode = getTreeNode(treeConfig, nodeId);

  if (!treeNode) {
    throw new TreeStateError(`Tree node "${nodeId}" does not exist.`);
  }

  if (treeNode.kind !== "terminal") {
    throw new TreeStateError("Only terminal nodes can register reporters.");
  }

  return treeNode;
}

function getTreeNodeState(treeState: TreeState, nodeId: string): TreeNodeState | undefined {
  return Object.hasOwn(treeState.nodes, nodeId) ? treeState.nodes[nodeId] : undefined;
}

function getTreeNodeSessionState(
  treeNodeState: TreeNodeState | undefined,
  sessionId: string,
): TreeNodeSessionState | undefined {
  if (!treeNodeState?.sessions || !Object.hasOwn(treeNodeState.sessions, sessionId)) {
    return undefined;
  }

  return treeNodeState.sessions[sessionId];
}
