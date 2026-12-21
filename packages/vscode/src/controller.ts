import * as os from "node:os";
import * as path from "node:path";

import {
  addTreeGroup,
  addTreeTerminal,
  createEmptyTreeConfig,
  createTreeNodeId,
  getAffectedTreeNodeAttentionIds,
  getTreeStateFilePath,
  getTreeNode,
  loadTreeStateFile,
  moveTreeNode,
  mutateTreeConfigFile,
  parseTreeConfigContent,
  removeTreeNode,
  renameTreeNode,
  resolveTreeConfig,
  setTreeNodeAttention,
  TreeTYEngine,
  updateTreeNode,
  writeTreeConfigFile,
} from "@treety/core";
import type {
  JsonValue,
  MoveTreeNodeOptions,
  ResolvedTreeNode,
  TerminalSessionState,
  TreeConfig,
  TreeNodeConfig,
  UpdateTreeNodeOptions,
} from "@treety/core";
import * as vscode from "vscode";

import { getNodeAttentionContext } from "./get-node-attention-context";
import { getWorkspaceTreeChange } from "./get-workspace-tree-change";
import { collapseMoveTree } from "./move-tree-state";
import type { MoveTreeEditorState } from "./move-tree-state";
import { resolveCommandNodeEntry, parseNodeCommandTarget } from "./node-command-target";
import { resolveNodeSearchEntry } from "./node-search";
import type { TerminalIdentity, TerminalNodeTarget, TerminalTarget } from "./public-api";
import { revealTerminalLink } from "./terminal-links";
import type { TerminalLinkManager, TerminalLinkTarget } from "./terminal-links";
import type { TerminalRecoveryRegistry } from "./terminal-recovery";
import type { NodeTreeEntry, TreeEntry } from "./tree-provider";
import { TerminalRecoveryError, VscodeTerminalHost } from "./vscode-terminal-host";
import type {
  ConfiguredWorkspaceModel,
  TreeConfigSource,
  WorkspaceModel,
  WorkspaceModelChange,
  WorkspaceModelSource,
} from "./workspace-model";

interface WorkspaceModelLocation {
  id: string;
  name: string;
  workspaceDirUri: vscode.Uri;
  workspaceFolder?: vscode.WorkspaceFolder;
  configFileUri: vscode.Uri;
  stateFileUri: vscode.Uri;
  configSource: TreeConfigSource;
}

type MoveAction = "after" | "before" | "inside";

interface MoveTreeQuickPickButton extends vscode.QuickInputButton {
  action: MoveAction;
}

interface MoveTreeQuickPickItem extends vscode.QuickPickItem {
  buttons?: readonly MoveTreeQuickPickButton[];
  containerId?: string;
  isContainer: boolean;
  treeNode?: ResolvedTreeNode;
}

interface NodeActionQuickPickItem extends vscode.QuickPickItem {
  execute: () => Promise<unknown>;
}

interface ExplorerDirectory {
  kind: "current working" | "project" | "working";
  uri: vscode.Uri;
}

interface DirectorySuggestion {
  description: string;
  uri: vscode.Uri;
}

interface DirectoryQuickPickItem extends vscode.QuickPickItem {
  dirName: string;
  uri?: vscode.Uri;
}

interface DirectoryPickerOptions {
  allowEmpty: boolean;
  emptyLabel?: string;
  initialDirName: string;
  placeHolder: string;
  prompt: string;
  suggestions: readonly DirectorySuggestion[];
  title: string;
}

interface DirectorySelection {
  dirName: string;
  uri?: vscode.Uri;
}

interface TerminalTreePath {
  terminalNode: Extract<ResolvedTreeNode, { kind: "terminal" }>;
  treePath: string;
}

type ExplorerDirectorySyncMode = "always" | "never" | "prompt";
type GlobalTreeVisibility = "always" | "fallback" | "never";

const configDirName = ".treety";
const configFileName = "tree.json";
const stateFileName = "state.json";

export class TreeTYController implements WorkspaceModelSource, vscode.Disposable {
  private readonly workspaceModelChangeEmitter =
    new vscode.EventEmitter<WorkspaceModelChange>();

  private readonly globalConfigFileUri = getGlobalConfigFileUri();

  private readonly globalStateFileUri = vscode.Uri.file(
    getTreeStateFilePath(this.globalConfigFileUri.fsPath),
  );

  private readonly vscodeDisposables: vscode.Disposable[];

  private readonly vscodeTerminalHosts = new Set<VscodeTerminalHost>();

  private workspaceModels: WorkspaceModel[] = [];

  private workspaceReloadPromise: Promise<void> = Promise.resolve();

  private deactivationPromise: Promise<void> | undefined;

  private disposed = false;

  public readonly onDidChangeWorkspaceModels =
    this.workspaceModelChangeEmitter.event;

  public constructor(
    private readonly terminalLinks: TerminalLinkManager,
    private readonly revealNode: (nodeTreeEntry: NodeTreeEntry) => PromiseLike<void>,
    private readonly terminalRecovery: TerminalRecoveryRegistry,
  ) {
    const workspaceConfigFileWatcher = vscode.workspace.createFileSystemWatcher(
      `**/${configDirName}/${configFileName}`,
    );
    const globalConfigFileWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        getParentUri(this.globalConfigFileUri),
        configFileName,
      ),
    );
    const workspaceStateFileWatcher = vscode.workspace.createFileSystemWatcher(
      `**/${configDirName}/${stateFileName}`,
    );
    const globalStateFileWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        getParentUri(this.globalStateFileUri),
        stateFileName,
      ),
    );

    this.vscodeDisposables = [
      workspaceConfigFileWatcher,
      globalConfigFileWatcher,
      workspaceStateFileWatcher,
      globalStateFileWatcher,
      ...this.getConfigFileWatcherSubscriptions(workspaceConfigFileWatcher),
      ...this.getConfigFileWatcherSubscriptions(globalConfigFileWatcher),
      ...this.getStateFileWatcherSubscriptions(workspaceStateFileWatcher),
      ...this.getStateFileWatcherSubscriptions(globalStateFileWatcher),
      vscode.workspace.onDidChangeWorkspaceFolders(() =>
        this.scheduleWorkspaceReload(),
      ),
      vscode.workspace.onDidChangeConfiguration((configurationChangeEvent) => {
        if (
          configurationChangeEvent.affectsConfiguration("treety.activityAnimation") ||
          configurationChangeEvent.affectsConfiguration("terminal.integrated.tabs.enableAnimation") ||
          configurationChangeEvent.affectsConfiguration("workbench.reduceMotion")
        ) {
          this.workspaceModelChangeEmitter.fire({ kind: "tree" });
        }

        if (
          configurationChangeEvent.affectsConfiguration(
            "treety.globalTreeVisibility",
          )
        ) {
          this.scheduleWorkspaceReload();
        }
      }),
    ];
  }

  public async start(): Promise<void> {
    await this.queueWorkspaceReload();
  }

  public getWorkspaceModels(): readonly WorkspaceModel[] {
    return this.workspaceModels;
  }

  public getTerminalSessionState(
    workspaceModel: ConfiguredWorkspaceModel,
    nodeId: string,
  ): TerminalSessionState {
    return workspaceModel.treeTYEngine.getTerminalSessionState(nodeId);
  }

  public async refresh(): Promise<void> {
    await this.queueWorkspaceReload();
  }

  public async initializeWorkspace(treeEntry?: TreeEntry): Promise<void> {
    const workspaceModel = await this.getTargetWorkspaceModel(treeEntry);

    if (!workspaceModel) return;

    await this.initializeWorkspaceModel(workspaceModel);
  }

  public async initializeGlobalTree(): Promise<void> {
    const globalWorkspaceModelLocation = getGlobalWorkspaceModelLocation(
      this.globalConfigFileUri,
    );

    await this.initializeWorkspaceModel({
      kind: "unconfigured",
      ...globalWorkspaceModelLocation,
    });
  }

  public async openConfig(treeEntry?: TreeEntry): Promise<void> {
    const workspaceModel = await this.getTargetWorkspaceModel(treeEntry);

    if (!workspaceModel) return;

    if (!(await getFileExists(workspaceModel.configFileUri))) {
      await this.initializeWorkspaceModel(workspaceModel);

      return;
    }

    await this.showConfigFile(workspaceModel.configFileUri);
  }

  public async createGroup(treeEntry?: TreeEntry): Promise<void> {
    const workspaceModel = await this.getConfiguredWorkspaceModel(treeEntry);

    if (!workspaceModel) return;

    const groupName = await getTreeNodeName({
      title: "Create TreeTY group",
      prompt: `Create in ${getTargetDescription(treeEntry, workspaceModel)}.`,
      placeHolder: "Group name",
    });

    if (!groupName) return;

    const parentId = getTargetParentId(treeEntry);
    await this.writeWorkspaceTreeConfig(workspaceModel, (treeConfig) =>
      addTreeGroup(treeConfig, {
        name: groupName,
        parentId,
      }),
    );
  }

  public async createTerminal(treeEntry?: TreeEntry): Promise<void> {
    const workspaceModel = await this.getConfiguredWorkspaceModel(treeEntry);

    if (!workspaceModel) return;

    const terminalName = await getTreeNodeName({
      title: "Create TreeTY terminal",
      prompt: `Create in ${getTargetDescription(treeEntry, workspaceModel)}.`,
      placeHolder: "Terminal name",
    });

    if (!terminalName) return;

    const parentId = getTargetParentId(treeEntry);
    let terminalNodeId = "";

    await this.writeWorkspaceTreeConfig(workspaceModel, (treeConfig) => {
      terminalNodeId = createTreeNodeId(treeConfig);

      return addTreeTerminal(treeConfig, {
        id: terminalNodeId,
        name: terminalName,
        parentId,
      });
    });

    await this.workspaceReloadPromise;

    const nodeSearchIdentity = {
      workspaceId: workspaceModel.id,
      nodeId: terminalNodeId,
    };

    const nodeTreeEntry = resolveNodeSearchEntry(
      this.workspaceModels,
      nodeSearchIdentity,
    );

    if (!nodeTreeEntry || nodeTreeEntry.treeNode.kind !== "terminal") {
      throw new Error("The created terminal is no longer available.");
    }

    try {
      await this.revealNode(nodeTreeEntry);
    } finally {
      // A reload may replace the engine while VS Code reveals the tree.
      await this.workspaceReloadPromise;

      const currentNodeTreeEntry = resolveNodeSearchEntry(
        this.workspaceModels,
        nodeSearchIdentity,
      );

      if (!currentNodeTreeEntry || currentNodeTreeEntry.treeNode.kind !== "terminal") {
        throw new Error("The created terminal is no longer available.");
      }

      await this.openTerminal(currentNodeTreeEntry);
    }
  }

  public async renameNode(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    const treeNodeName = await vscode.window.showInputBox({
      prompt: "Tree node name",
      value: nodeTreeEntry.treeNode.name,
      validateInput: validateTreeNodeName,
    });

    if (!treeNodeName) return;

    await this.writeWorkspaceTreeConfig(
      nodeTreeEntry.workspaceModel,
      (treeConfig) =>
        renameTreeNode(
          treeConfig,
          nodeTreeEntry.treeNode.id,
          treeNodeName.trim(),
        ),
    );
  }

  public async configureNode(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    const treeNodeConfig = getTreeNode(
      nodeTreeEntry.workspaceModel.treeConfig,
      nodeTreeEntry.treeNode.id,
    );

    if (!treeNodeConfig) {
      throw new Error(
        `Tree node "${nodeTreeEntry.treeNode.id}" does not exist.`,
      );
    }

    const configurationItem = await vscode.window.showQuickPick(
      [
        {
          label: "$(folder-active) Working directory",
          description: treeNodeConfig.cwd ?? "Inherited",
          propertyName: "cwd",
        },
        {
          label: "$(root-folder) Project directory",
          description: treeNodeConfig.projectDir ?? "Not configured here",
          propertyName: "projectDir",
        },
        {
          label: "$(refresh) Restart policy",
          description: treeNodeConfig.restartPolicy ?? "Inherited",
          propertyName: "restartPolicy",
        },
        {
          label: "$(symbol-variable) Environment",
          description: treeNodeConfig.env
            ? `${Object.keys(treeNodeConfig.env).length} override(s)`
            : "Inherited",
          propertyName: "env",
        },
        ...(treeNodeConfig.kind === "terminal" ? [{
          label: "$(loading) Activity animation",
          description: treeNodeConfig.activityAnimation === undefined
            ? "Use global setting" : treeNodeConfig.activityAnimation ? "Automatic" : "Off",
          propertyName: "activityAnimation" as const,
        }] : []),
        {
          label: "$(json) Metadata",
          description:
            treeNodeConfig.metadata === undefined
              ? "Not configured"
              : "Freeform JSON",
          propertyName: "metadata",
        },
      ] as const,
      {
        title: `Configure ${treeNodeConfig.name}`,
        placeHolder: "Choose a property to edit",
      },
    );

    if (!configurationItem) return;

    const treeNodeUpdate = await this.getConfiguredTreeNodeUpdate(
      nodeTreeEntry,
      treeNodeConfig,
      configurationItem.propertyName,
    );

    if (!treeNodeUpdate) return;

    await this.writeWorkspaceTreeConfig(
      nodeTreeEntry.workspaceModel,
      (treeConfig) =>
        updateTreeNode(treeConfig, {
          nodeId: treeNodeConfig.id,
          ...treeNodeUpdate,
        }),
    );
  }

  public async moveNode(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    const moveTreeNodeOptions = await showMoveTreeEditor(nodeTreeEntry);

    if (!moveTreeNodeOptions) return;

    await this.writeWorkspaceTreeConfig(
      nodeTreeEntry.workspaceModel,
      (treeConfig) => moveTreeNode(treeConfig, moveTreeNodeOptions),
    );
  }

  public async showNodeActions(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    const nodeActionQuickPickItems: NodeActionQuickPickItem[] = [];

    if (nodeTreeEntry.treeNode.kind === "group") {
      nodeActionQuickPickItems.push(
        {
          execute: () => this.createTerminal(nodeTreeEntry),
          label: "$(add) Create terminal",
        },
        {
          execute: () => this.createGroup(nodeTreeEntry),
          label: "$(new-folder) Create group",
        },
        {
          execute: () => this.restartGroupTerminals(nodeTreeEntry),
          label: "$(debug-restart) Restart terminals",
        },
      );
    }

    nodeActionQuickPickItems.push(
      {
        execute: () => this.renameNode(nodeTreeEntry),
        label: "$(edit) Rename",
      },
      {
        execute: () => this.configureNode(nodeTreeEntry),
        label: "$(settings-gear) Configure",
      },
      {
        execute: () => this.moveNode(nodeTreeEntry),
        label: "$(type-hierarchy-sub) Move",
      },
    );

    // The provider can replace the entry's node while the picker is open.
    const attentionTarget = { ...nodeTreeEntry };
    const attentionContext = getNodeAttentionContext(attentionTarget.treeNode);

    if (attentionContext === "clearAttention" || attentionContext === "mixedAttention") {
      nodeActionQuickPickItems.push({
        execute: () => this.writeNodeAttention(attentionTarget, true),
        label: "$(bell) Mark attention",
      });
    }

    if (attentionContext === "needsAttention" || attentionContext === "mixedAttention") {
      nodeActionQuickPickItems.push({
        execute: () => this.writeNodeAttention(attentionTarget, false),
        label: "$(bell-slash) Clear attention",
      });
    }

    if (nodeTreeEntry.treeNode.kind === "terminal") {
      const terminalSessionState = this.getTerminalSessionState(
        nodeTreeEntry.workspaceModel,
        nodeTreeEntry.treeNode.id,
      );

      nodeActionQuickPickItems.push({
        execute: () => this.copyTerminalLink(nodeTreeEntry),
        label: "$(link) Copy terminal link",
      });

      nodeActionQuickPickItems.push({
        execute: () => this.restartTerminal(nodeTreeEntry),
        label: "$(debug-restart) Restart terminal",
      });

      if (
        terminalSessionState.status === "idle" ||
        terminalSessionState.status === "running" ||
        terminalSessionState.status === "starting"
      ) {
        nodeActionQuickPickItems.push({
          execute: () => this.stopTerminal(nodeTreeEntry),
          label: "$(debug-stop) Stop terminal",
        });
      }
    }

    nodeActionQuickPickItems.push({
      execute: () => this.addNodeDirectoryToWorkspace(nodeTreeEntry),
      label: "$(folder-library) Add directory to workspace...",
    });

    nodeActionQuickPickItems.push({
      execute: () => this.deleteNode(nodeTreeEntry),
      label: "$(trash) Delete",
    });

    const nodeActionQuickPickItem = await vscode.window.showQuickPick(
      nodeActionQuickPickItems,
      {
        title: nodeTreeEntry.treeNode.name,
        placeHolder: "Choose an action",
      },
    );

    await nodeActionQuickPickItem?.execute();
  }

  public async deleteNode(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    const terminalNodeIds = getTerminalNodeIds(nodeTreeEntry.treeNode);
    const descendantCount = getDescendantCount(nodeTreeEntry.treeNode);
    const confirmationMessage =
      nodeTreeEntry.treeNode.kind === "group"
        ? getGroupDeletionConfirmationMessage(
            nodeTreeEntry.treeNode.name,
            descendantCount,
          )
        : `Delete "${nodeTreeEntry.treeNode.name}"?`;
    const confirmation = await vscode.window.showWarningMessage(
      confirmationMessage,
      {
        modal: true,
        detail:
          terminalNodeIds.length > 0
            ? "Any running terminals in this selection will be closed. This cannot be undone."
            : "This cannot be undone.",
      },
      "Delete",
    );

    if (confirmation !== "Delete") return;

    for (const terminalNodeId of terminalNodeIds) {
      nodeTreeEntry.workspaceModel.treeTYEngine.stopTerminal(terminalNodeId);
    }

    await this.writeWorkspaceTreeConfig(
      nodeTreeEntry.workspaceModel,
      (treeConfig) => removeTreeNode(treeConfig, nodeTreeEntry.treeNode.id),
    );
  }

  public async resolveCommandNodeEntry(argument: unknown): Promise<NodeTreeEntry> {
    await this.workspaceReloadPromise;

    if (this.disposed) throw new Error("TreeTY is no longer active.");

    return resolveCommandNodeEntry(this.workspaceModels, argument);
  }

  public async getTerminalIdentity(terminal: vscode.Terminal): Promise<TerminalIdentity | undefined> {
    await this.workspaceReloadPromise;

    if (this.disposed) return undefined;

    const terminalIdentities: TerminalIdentity[] = [];

    for (const workspaceModel of this.workspaceModels) {
      if (workspaceModel.kind !== "configured") continue;

      const terminalIdentity = await workspaceModel.vscodeTerminalHost.getTerminalIdentity(terminal);

      if (terminalIdentity) terminalIdentities.push(terminalIdentity);
    }

    return terminalIdentities.length === 1 ? terminalIdentities[0] : undefined;
  }

  public async getTerminal(target: TerminalTarget): Promise<vscode.Terminal | undefined> {
    const nodeCommandTarget = parseNodeCommandTarget(target);

    if (nodeCommandTarget.configFile === undefined) throw new Error("Supply an absolute configFile path.");
    if (target.sessionId !== undefined && (typeof target.sessionId !== "string" || target.sessionId.trim() === "")) {
      throw new Error("sessionId must be nonempty when supplied.");
    }

    await this.workspaceReloadPromise;

    if (this.disposed) return undefined;

    const workspaceModels = this.workspaceModels.filter((workspaceModel) =>
      workspaceModel.kind === "configured" &&
      path.normalize(workspaceModel.configFileUri.fsPath) === path.normalize(nodeCommandTarget.configFile!),
    );
    const workspaceModel = workspaceModels[0];

    if (workspaceModels.length !== 1 || workspaceModel?.kind !== "configured") return undefined;

    return workspaceModel.vscodeTerminalHost.getTerminal({ ...target, configFile: workspaceModel.configFileUri.fsPath });
  }

  public async ensureTerminalSession(target: TerminalNodeTarget): Promise<TerminalIdentity | undefined> {
    const nodeCommandTarget = parseNodeCommandTarget(target);

    if (nodeCommandTarget.configFile === undefined) throw new Error("Supply an absolute configFile path.");
    if ("sessionId" in nodeCommandTarget) throw new Error("ensureTerminalSession accepts a leaf target without sessionId.");

    // Snapshot caller-owned input before awaiting configuration reload or launch.
    const terminalNodeTarget = {
      configFile: path.normalize(nodeCommandTarget.configFile),
      nodeId: nodeCommandTarget.nodeId,
    };

    await this.workspaceReloadPromise;

    if (this.disposed) return undefined;

    const nodeTreeEntry = resolveCommandNodeEntry(this.workspaceModels, terminalNodeTarget);

    if (nodeTreeEntry.treeNode.kind !== "terminal") throw new Error("The target must be a terminal node.");

    // Quiet startup deliberately skips Open's attention, Explorer, reveal, and recovery prompt behavior.
    const hostSessionId = await nodeTreeEntry.workspaceModel.treeTYEngine.ensureTerminalSession(terminalNodeTarget.nodeId);

    if (hostSessionId === undefined || this.disposed ||
      !this.workspaceModels.includes(nodeTreeEntry.workspaceModel)) return undefined;

    const terminalIdentity = { ...terminalNodeTarget, sessionId: hostSessionId };
    const terminal = await this.getTerminal(terminalIdentity);

    if (this.disposed || !this.workspaceModels.includes(nodeTreeEntry.workspaceModel)) return undefined;

    return terminal ? terminalIdentity : undefined;
  }

  public async getTerminalLink(identity: TerminalIdentity): Promise<string | undefined> {
    const nodeCommandTarget = parseNodeCommandTarget(identity);

    if (nodeCommandTarget.configFile === undefined) throw new Error("Supply an absolute configFile path.");
    if (typeof identity.sessionId !== "string" || identity.sessionId.trim() === "") {
      throw new Error("Supply a nonempty sessionId for an exact terminal link.");
    }

    const terminalIdentity = {
      configFile: path.normalize(nodeCommandTarget.configFile),
      nodeId: nodeCommandTarget.nodeId,
      sessionId: identity.sessionId,
    };
    const terminal = await this.getTerminal(terminalIdentity);

    if (!terminal) return undefined;

    const terminalLink = await this.terminalLinks.createSessionUri({
      configUri: vscode.Uri.file(terminalIdentity.configFile).toString(),
      nodeId: terminalIdentity.nodeId,
      sessionId: terminalIdentity.sessionId,
    });

    // URI routing is asynchronous. A closed or replaced run must not produce a usable-looking link.
    return await this.getTerminal(terminalIdentity) === terminal ? terminalLink : undefined;
  }

  public async openTerminal(nodeTreeEntry: NodeTreeEntry): Promise<boolean> {
    if (nodeTreeEntry.treeNode.kind !== "terminal") throw new Error("The target must be a terminal node.");

    await this.setTerminalAttention(nodeTreeEntry, false);

    try {
      if (!(await nodeTreeEntry.workspaceModel.treeTYEngine.openTerminal(nodeTreeEntry.treeNode.id))) return false;
    } catch (error) {
      if (!(error instanceof TerminalRecoveryError) || !error.canForget) throw error;
      if (!(await this.confirmForgetTerminalSession(nodeTreeEntry))) return false;
    }

    await this.syncExplorerDirectory(nodeTreeEntry, false);

    return true;
  }

  private async confirmForgetTerminalSession(nodeTreeEntry: NodeTreeEntry): Promise<boolean> {
    const confirmation = await vscode.window.showWarningMessage(
      `Could not recover the previous session for "${nodeTreeEntry.treeNode.name}".`,
      {
        modal: true,
        detail: "Only forget this session after closing its previous terminal, including in other windows. This starts a new terminal without closing any existing terminal. VS Code may still restore the old terminal later. Cancel and use TreeTY: Refresh to retry recovery.",
      },
      "Forget previous session and start",
    );

    if (confirmation !== "Forget previous session and start") return false;

    const currentNodeTreeEntry = resolveNodeSearchEntry(this.workspaceModels, {
      workspaceId: nodeTreeEntry.workspaceModel.id, nodeId: nodeTreeEntry.treeNode.id,
    });

    if (!currentNodeTreeEntry || currentNodeTreeEntry.treeNode.kind !== "terminal") {
      throw new Error("The selected terminal is no longer available.");
    }

    currentNodeTreeEntry.workspaceModel.vscodeTerminalHost.allowNextSessionCreation(currentNodeTreeEntry.treeNode.id);

    try {
      return await currentNodeTreeEntry.workspaceModel.treeTYEngine.openTerminal(currentNodeTreeEntry.treeNode.id);
    } finally {
      currentNodeTreeEntry.workspaceModel.vscodeTerminalHost.revokeSessionCreation(currentNodeTreeEntry.treeNode.id);
    }
  }

  public async copyTerminalLink(nodeTreeEntry: NodeTreeEntry): Promise<void> {
    if (nodeTreeEntry.treeNode.kind !== "terminal") return;

    const terminalSessionState = this.getTerminalSessionState(
      nodeTreeEntry.workspaceModel,
      nodeTreeEntry.treeNode.id,
    );
    const sessions =
      await nodeTreeEntry.workspaceModel.vscodeTerminalHost.getSessions();
    const session = sessions.find(
      (candidateSession) =>
        candidateSession.id === terminalSessionState.hostSessionId &&
        candidateSession.nodeId === nodeTreeEntry.treeNode.id,
    );

    if (!session) {
      throw new Error("Open this terminal before copying its link.");
    }

    const sessionUri = await this.terminalLinks.createSessionUri({
      configUri: nodeTreeEntry.workspaceModel.configFileUri.toString(),
      nodeId: nodeTreeEntry.treeNode.id,
      sessionId: session.id,
    });

    await vscode.env.clipboard.writeText(sessionUri);
    vscode.window.setStatusBarMessage("TreeTY: Terminal link copied", 3000);
  }

  public async revealTerminalLink(
    target: TerminalLinkTarget,
    revealNode: (nodeTreeEntry: NodeTreeEntry) => PromiseLike<void>,
  ): Promise<void> {
    await this.workspaceReloadPromise;
    await revealTerminalLink({
      target,
      workspaceModels: this.workspaceModels,
      revealNode,
      validateTerminal: async (nodeTreeEntry) => {
        const treeConfig = parseTreeConfigContent(
          new TextDecoder().decode(
            await vscode.workspace.fs.readFile(
              nodeTreeEntry.workspaceModel.configFileUri,
            ),
          ),
        );
        const treeNode = getTreeNode(treeConfig, target.nodeId);

        if (treeNode?.kind !== "terminal") {
          throw new Error("This terminal no longer exists in its tree. Copy a link from an existing terminal.");
        }
      },
      clearAttention: (nodeTreeEntry) =>
        this.setTerminalAttention(nodeTreeEntry, false),
    });
  }

  public async restartTerminal(nodeTreeEntry: NodeTreeEntry): Promise<boolean> {
    if (nodeTreeEntry.treeNode.kind !== "terminal") throw new Error("The target must be a terminal node.");

    await this.setTerminalAttention(nodeTreeEntry, false);

    try {
      if (!(await nodeTreeEntry.workspaceModel.treeTYEngine.restartTerminal(nodeTreeEntry.treeNode.id))) return false;
    } catch (error) {
      if (!(error instanceof TerminalRecoveryError) || !error.canForget) throw error;
      if (!(await this.confirmForgetTerminalSession(nodeTreeEntry))) return false;
    }

    await this.syncExplorerDirectory(nodeTreeEntry, false);

    return true;
  }

  public async restartGroupTerminals(
    nodeTreeEntry: NodeTreeEntry,
  ): Promise<void> {
    if (nodeTreeEntry.treeNode.kind !== "group") return;

    for (const terminalTreePath of getTerminalTreePaths(
      nodeTreeEntry.treeNode,
    )) {
      await this.restartTerminal({
        ...nodeTreeEntry,
        treeNode: terminalTreePath.terminalNode,
      });
    }
  }

  public async setTerminalAttention(
    nodeTreeEntry: NodeTreeEntry,
    needsAttention: boolean,
  ): Promise<void> {
    if (nodeTreeEntry.treeNode.kind !== "terminal") return;

    const attentionTarget = { ...nodeTreeEntry };
    const cachedNeedsAttention = Boolean(
      attentionTarget.workspaceModel.treeState.nodes[attentionTarget.treeNode.id]?.needsAttention,
    );

    // An external write can finish before the state watcher updates this window.
    if (cachedNeedsAttention === needsAttention) {
      const treeState = await loadTreeStateFile(attentionTarget.workspaceModel.configFileUri.fsPath);

      if (Boolean(treeState.nodes[attentionTarget.treeNode.id]?.needsAttention) === needsAttention) return;
    }

    await this.writeNodeAttention(attentionTarget, needsAttention);
  }

  public async setGroupAttention(
    nodeTreeEntry: NodeTreeEntry,
    needsAttention: boolean,
  ): Promise<void> {
    if (nodeTreeEntry.treeNode.kind !== "group") return;

    await this.writeNodeAttention(nodeTreeEntry, needsAttention);
  }

  private async writeNodeAttention(
    nodeTreeEntry: NodeTreeEntry,
    needsAttention: boolean,
  ): Promise<void> {
    await setTreeNodeAttention(
      nodeTreeEntry.workspaceModel.configFileUri.fsPath,
      nodeTreeEntry.treeNode,
      needsAttention,
    );

    await this.queueWorkspaceOperation(() =>
      this.reconcileWorkspace(
        nodeTreeEntry.workspaceModel.stateFileUri,
        "state",
      ),
    );
  }

  public async addNodeDirectoryToWorkspace(
    nodeTreeEntry: NodeTreeEntry,
  ): Promise<void> {
    await this.syncExplorerDirectory(nodeTreeEntry, true);
  }

  public async stopTerminal(nodeTreeEntry: NodeTreeEntry, confirm?: boolean): Promise<boolean> {
    if (nodeTreeEntry.treeNode.kind !== "terminal") throw new Error("The target must be a terminal node.");

    const confirmBeforeStopping = confirm ?? vscode.workspace
      .getConfiguration("treety")
      .get<boolean>("confirmBeforeStopping", true);

    if (confirmBeforeStopping) {
      const confirmation = await vscode.window.showWarningMessage(
        `Stop "${nodeTreeEntry.treeNode.name}"?`,
        { modal: true },
        "Stop terminal",
      );

      if (confirmation !== "Stop terminal") return false;
    }

    const currentNodeTreeEntry = await this.resolveCommandNodeEntry(nodeTreeEntry);

    if (currentNodeTreeEntry.treeNode.kind !== "terminal") throw new Error("The target must be a terminal node.");

    currentNodeTreeEntry.workspaceModel.treeTYEngine.stopTerminal(currentNodeTreeEntry.treeNode.id);

    return true;
  }

  public deactivate(): Promise<void> {
    if (this.deactivationPromise) return this.deactivationPromise;

    const vscodeTerminalHosts = [...this.vscodeTerminalHosts];

    this.dispose();
    this.deactivationPromise = this.workspaceReloadPromise.then(async () => {
      const cleanupResults = await Promise.allSettled(
        vscodeTerminalHosts.map((vscodeTerminalHost) => vscodeTerminalHost.flushSessionCleanup()),
      );
      const cleanupErrors = cleanupResults.flatMap((cleanupResult) =>
        cleanupResult.status === "rejected" ? [cleanupResult.reason] : [],
      );

      if (cleanupErrors.length > 0) {
        throw new AggregateError(cleanupErrors, "Could not finish terminal cleanup before deactivation.");
      }
    }).finally(() => this.terminalRecovery.shutdown());

    return this.deactivationPromise;
  }

  public dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    for (const workspaceModel of this.workspaceModels) {
      if (workspaceModel.kind === "configured") {
        workspaceModel.treeTYEngine.dispose();
      }
    }

    for (const vscodeTerminalHost of this.vscodeTerminalHosts) {
      vscodeTerminalHost.dispose();
    }

    for (const vscodeDisposable of this.vscodeDisposables) {
      vscodeDisposable.dispose();
    }

    this.workspaceModelChangeEmitter.dispose();
  }

  private disposeTerminalHost(vscodeTerminalHost: VscodeTerminalHost): void {
    vscodeTerminalHost.dispose();
    void vscodeTerminalHost.flushSessionCleanup().then(() => {
      this.vscodeTerminalHosts.delete(vscodeTerminalHost);
    }).catch((error: unknown) => {
      console.error("TreeTY could not finish terminal cleanup:", error);
    });
  }

  private getConfigFileWatcherSubscriptions(
    configFileWatcher: vscode.FileSystemWatcher,
  ): vscode.Disposable[] {
    return [
      configFileWatcher.onDidCreate((configFileUri) =>
        this.scheduleWorkspaceReconciliation(configFileUri, "config"),
      ),
      configFileWatcher.onDidChange((configFileUri) =>
        this.scheduleWorkspaceReconciliation(configFileUri, "config"),
      ),
      configFileWatcher.onDidDelete((configFileUri) =>
        this.scheduleWorkspaceReconciliation(configFileUri, "config"),
      ),
    ];
  }

  private getStateFileWatcherSubscriptions(
    stateFileWatcher: vscode.FileSystemWatcher,
  ): vscode.Disposable[] {
    return [
      stateFileWatcher.onDidCreate((stateFileUri) =>
        this.scheduleWorkspaceReconciliation(stateFileUri, "state"),
      ),
      stateFileWatcher.onDidChange((stateFileUri) =>
        this.scheduleWorkspaceReconciliation(stateFileUri, "state"),
      ),
      stateFileWatcher.onDidDelete((stateFileUri) =>
        this.scheduleWorkspaceReconciliation(stateFileUri, "state"),
      ),
    ];
  }

  private scheduleWorkspaceReload(): void {
    void this.queueWorkspaceReload().catch((error: unknown) =>
      showCommandError(error),
    );
  }

  private scheduleWorkspaceReconciliation(
    changedFileUri: vscode.Uri,
    changedFileKind: "config" | "state",
  ): void {
    void this.queueWorkspaceOperation(() =>
      this.reconcileWorkspace(changedFileUri, changedFileKind),
    ).catch((error: unknown) => showCommandError(error));
  }

  private queueWorkspaceReload(): Promise<void> {
    return this.queueWorkspaceOperation(() => this.reloadWorkspaces());
  }

  private queueWorkspaceOperation(
    workspaceOperation: () => Promise<void>,
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();

    const workspaceReloadPromise = this.workspaceReloadPromise.then(async () => {
      if (this.disposed) return;

      await workspaceOperation();
    });

    this.workspaceReloadPromise = workspaceReloadPromise.catch(() => undefined);

    return workspaceReloadPromise;
  }

  private async reconcileWorkspace(
    changedFileUri: vscode.Uri,
    changedFileKind: "config" | "state",
  ): Promise<void> {
    if (this.disposed) return;

    const workspaceModel = this.workspaceModels.find((candidateWorkspaceModel) => {
      const targetFileUri =
        changedFileKind === "config"
          ? candidateWorkspaceModel.configFileUri
          : candidateWorkspaceModel.stateFileUri;

      return targetFileUri.toString() === changedFileUri.toString();
    });

    if (!workspaceModel) {
      await this.reloadWorkspaces();

      return;
    }

    if (
      workspaceModel.kind !== "configured" ||
      (changedFileKind === "config" &&
        !(await getFileExists(workspaceModel.configFileUri)))
    ) {
      await this.reloadWorkspaceModel(workspaceModel);

      return;
    }

    const previousResolvedTreeConfig = workspaceModel.resolvedTreeConfig;
    const previousTreeState = workspaceModel.treeState;
    const treeConfig =
      changedFileKind === "config"
        ? parseTreeConfigContent(
            new TextDecoder().decode(
              await vscode.workspace.fs.readFile(workspaceModel.configFileUri),
            ),
          )
        : workspaceModel.treeConfig;
    const treeState = await loadTreeStateFile(
      workspaceModel.configFileUri.fsPath,
    );

    if (this.disposed) return;

    const resolvedTreeConfig = resolveTreeConfig(
      treeConfig,
      workspaceModel.workspaceDirUri.fsPath,
      treeState,
    );

    if (changedFileKind === "config") {
      workspaceModel.vscodeTerminalHost.updateActivity(resolvedTreeConfig, treeState);
      await workspaceModel.treeTYEngine.reconcile(resolvedTreeConfig);
    }

    if (this.disposed) return;

    workspaceModel.treeConfig = treeConfig;
    workspaceModel.treeState = treeState;
    workspaceModel.resolvedTreeConfig = resolvedTreeConfig;
    workspaceModel.vscodeTerminalHost.updateActivity(resolvedTreeConfig, treeState);

    if (changedFileKind === "config") {
      this.workspaceModelChangeEmitter.fire({
        kind: "configuration",
        workspaceId: workspaceModel.id,
        ...getWorkspaceTreeChange(previousResolvedTreeConfig.tree, resolvedTreeConfig.tree),
      });

      return;
    }

    const affectedAttentionNodeIds = getAffectedTreeNodeAttentionIds(
      resolvedTreeConfig.tree,
      previousTreeState,
      treeState,
    );

    if (affectedAttentionNodeIds.length === 0) return;

    this.workspaceModelChangeEmitter.fire({
      kind: "attention",
      workspaceId: workspaceModel.id,
      nodeIds: affectedAttentionNodeIds,
    });
  }

  private async reloadWorkspaceModel(
    previousWorkspaceModel: WorkspaceModel,
  ): Promise<void> {
    if (this.disposed) return;

    const workspaceModelIndex = this.workspaceModels.findIndex(
      (workspaceModel) => workspaceModel.id === previousWorkspaceModel.id,
    );

    if (workspaceModelIndex === -1) {
      await this.reloadWorkspaces();

      return;
    }

    const nextWorkspaceModel = await this.loadWorkspaceModel({
      id: previousWorkspaceModel.id,
      name: previousWorkspaceModel.name,
      workspaceDirUri: previousWorkspaceModel.workspaceDirUri,
      workspaceFolder: previousWorkspaceModel.workspaceFolder,
      configFileUri: previousWorkspaceModel.configFileUri,
      stateFileUri: previousWorkspaceModel.stateFileUri,
      configSource: previousWorkspaceModel.configSource,
    });

    if (this.disposed) {
      if (nextWorkspaceModel.kind === "configured") {
        nextWorkspaceModel.treeTYEngine.dispose();
        this.disposeTerminalHost(nextWorkspaceModel.vscodeTerminalHost);
      }

      return;
    }

    if (previousWorkspaceModel.kind === "configured") {
      if (nextWorkspaceModel.kind !== "configured") {
        for (const treeNode of previousWorkspaceModel.resolvedTreeConfig.tree) {
          for (const terminalNodeId of getTerminalNodeIds(treeNode)) {
            previousWorkspaceModel.treeTYEngine.stopTerminal(terminalNodeId);
          }
        }
      }

      previousWorkspaceModel.treeTYEngine.dispose();
      this.disposeTerminalHost(previousWorkspaceModel.vscodeTerminalHost);
    }

    this.workspaceModels[workspaceModelIndex] = nextWorkspaceModel;
    this.workspaceModelChangeEmitter.fire({ kind: "workspace" });
  }

  private async reloadWorkspaces(): Promise<void> {
    if (this.disposed) return;

    const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
    const globalConfigExists = await getFileExists(this.globalConfigFileUri);
    const globalTreeVisibility = vscode.workspace
      .getConfiguration("treety")
      .get<GlobalTreeVisibility>("globalTreeVisibility", "always");
    const workspaceModelLocations = await getWorkspaceModelLocations(
      workspaceFolders,
      this.globalConfigFileUri,
      globalConfigExists,
      globalTreeVisibility,
    );
    const nextWorkspaceModels = await Promise.all(
      workspaceModelLocations.map((workspaceModelLocation) =>
        this.loadWorkspaceModel(workspaceModelLocation),
      ),
    );
    const previousWorkspaceModels = this.workspaceModels;

    if (this.disposed) {
      for (const nextWorkspaceModel of nextWorkspaceModels) {
        if (nextWorkspaceModel.kind !== "configured") continue;

        nextWorkspaceModel.treeTYEngine.dispose();
        this.disposeTerminalHost(nextWorkspaceModel.vscodeTerminalHost);
      }

      return;
    }

    this.workspaceModels = nextWorkspaceModels;

    closeRemovedTerminalSessions(previousWorkspaceModels, nextWorkspaceModels);

    for (const previousWorkspaceModel of previousWorkspaceModels) {
      if (previousWorkspaceModel.kind === "configured") {
        previousWorkspaceModel.treeTYEngine.dispose();
        this.disposeTerminalHost(previousWorkspaceModel.vscodeTerminalHost);
      }
    }

    this.workspaceModelChangeEmitter.fire({ kind: "workspace" });
  }

  private async loadWorkspaceModel(
    workspaceModelLocation: WorkspaceModelLocation,
  ): Promise<WorkspaceModel> {
    if (this.disposed) return { kind: "unconfigured", ...workspaceModelLocation };

    let configFileContent: Uint8Array;

    try {
      configFileContent = await vscode.workspace.fs.readFile(
        workspaceModelLocation.configFileUri,
      );
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return {
          kind: "unconfigured",
          ...workspaceModelLocation,
        };
      }

      return {
        kind: "invalid",
        ...workspaceModelLocation,
        errorMessage: getErrorMessage(error),
      };
    }

    let vscodeTerminalHost: VscodeTerminalHost | undefined;

    try {
      if (this.disposed) return { kind: "unconfigured", ...workspaceModelLocation };

      const treeConfigFileContent = new TextDecoder().decode(configFileContent);
      const treeConfig = parseTreeConfigContent(treeConfigFileContent);
      const treeState = await loadTreeStateFile(
        workspaceModelLocation.configFileUri.fsPath,
      );

      if (this.disposed) return { kind: "unconfigured", ...workspaceModelLocation };

      const resolvedTreeConfig = resolveTreeConfig(
        treeConfig,
        workspaceModelLocation.workspaceDirUri.fsPath,
        treeState,
      );
      vscodeTerminalHost = new VscodeTerminalHost(
        workspaceModelLocation.id,
        workspaceModelLocation.configFileUri.fsPath,
        workspaceModelLocation.configSource,
        this.terminalLinks,
        this.terminalRecovery,
      );
      this.vscodeTerminalHosts.add(vscodeTerminalHost);
      vscodeTerminalHost.updateActivity(resolvedTreeConfig, treeState);
      vscodeTerminalHost.onDidChangeActivity((nodeId) =>
        this.workspaceModelChangeEmitter.fire({
          kind: "terminal", workspaceId: workspaceModelLocation.id, nodeIds: [nodeId],
        }),
      );
      const treeTYEngine = new TreeTYEngine(
        resolvedTreeConfig,
        vscodeTerminalHost,
      );

      treeTYEngine.subscribe((terminalSessionState) =>
        this.workspaceModelChangeEmitter.fire({
          kind: "terminal",
          workspaceId: workspaceModelLocation.id,
          nodeIds: [terminalSessionState.nodeId],
        }),
      );
      await treeTYEngine.start();

      return {
        kind: "configured",
        ...workspaceModelLocation,
        treeConfig,
        treeState,
        resolvedTreeConfig,
        treeTYEngine,
        vscodeTerminalHost,
      };
    } catch (error) {
      if (vscodeTerminalHost) this.disposeTerminalHost(vscodeTerminalHost);

      return {
        kind: "invalid",
        ...workspaceModelLocation,
        errorMessage: getErrorMessage(error),
      };
    }
  }

  private async getTargetWorkspaceModel(
    treeEntry?: TreeEntry,
  ): Promise<WorkspaceModel | undefined> {
    if (treeEntry) {
      return this.workspaceModels.find(
        (workspaceModel) => workspaceModel.id === treeEntry.workspaceModel.id,
      );
    }

    if (this.workspaceModels.length === 1) return this.workspaceModels[0];

    const workspaceModelQuickPickItems = this.workspaceModels.map(
      (workspaceModel) => ({
        label: workspaceModel.name,
        description:
          workspaceModel.configSource === "global" ? "Global tree" : undefined,
        workspaceModel,
      }),
    );
    const workspaceModelQuickPickItem = await vscode.window.showQuickPick(
      workspaceModelQuickPickItems,
      {
        placeHolder: "Select the TreeTY workspace",
      },
    );

    return workspaceModelQuickPickItem?.workspaceModel;
  }

  private async getConfiguredWorkspaceModel(
    treeEntry?: TreeEntry,
  ): Promise<ConfiguredWorkspaceModel | undefined> {
    const workspaceModel = await this.getTargetWorkspaceModel(treeEntry);

    if (!workspaceModel) return undefined;

    if (workspaceModel.kind === "configured") return workspaceModel;

    void vscode.window.showInformationMessage(
      "Initialize a valid TreeTY configuration before changing the tree.",
    );

    return undefined;
  }

  private async initializeWorkspaceModel(
    workspaceModel: WorkspaceModel,
  ): Promise<void> {
    if (await getFileExists(workspaceModel.configFileUri)) {
      await this.showConfigFile(workspaceModel.configFileUri);

      return;
    }

    await writeTreeConfigFile(
      workspaceModel.configFileUri.fsPath,
      getStarterTreeConfig(),
    );
    await this.queueWorkspaceReload();
    await this.showConfigFile(workspaceModel.configFileUri);
  }

  private async writeWorkspaceTreeConfig(
    workspaceModel: ConfiguredWorkspaceModel,
    mutateTreeConfig: (treeConfig: TreeConfig) => TreeConfig,
  ): Promise<void> {
    await mutateTreeConfigFile(
      workspaceModel.configFileUri.fsPath,
      mutateTreeConfig,
    );
    await this.queueWorkspaceOperation(() =>
      this.reconcileWorkspace(workspaceModel.configFileUri, "config"),
    );
  }

  private async syncExplorerDirectory(
    nodeTreeEntry: NodeTreeEntry,
    forceSync: boolean,
  ): Promise<void> {
    const explorerDirectorySyncMode = vscode.workspace
      .getConfiguration("treety")
      .get<ExplorerDirectorySyncMode>("explorerDirectorySync", "never");

    if (!forceSync && explorerDirectorySyncMode === "never") return;

    const explorerDirectory = await this.getExplorerDirectory(
      nodeTreeEntry,
      forceSync,
    );

    if (explorerDirectory === null) return;

    if (!explorerDirectory) {
      if (forceSync) {
        void vscode.window.showWarningMessage(
          "VS Code could not determine a current working directory for this node. Open its TreeTY terminal and make sure shell integration is enabled, or configure a working or project directory in TreeTY.",
        );
      }

      return;
    }

    const explorerDirUri = explorerDirectory.uri;

    if (getUriIsInWorkspace(explorerDirUri)) {
      if (forceSync) {
        void vscode.window.showInformationMessage(
          `${formatDisplayPath(explorerDirUri.fsPath)} is already in the VS Code workspace.`,
        );
      }

      return;
    }

    const explorerDirectoryExists = await getDirectoryExists(explorerDirUri);

    if (!explorerDirectoryExists) {
      if (forceSync) {
        void vscode.window.showWarningMessage(
          `TreeTY ${explorerDirectory.kind} directory does not exist: ${explorerDirUri.fsPath}`,
        );
      }

      return;
    }

    if (forceSync || explorerDirectorySyncMode === "prompt") {
      const confirmation = await vscode.window.showInformationMessage(
        `Add this ${explorerDirectory.kind} directory to the VS Code workspace?`,
        {
          modal: true,
          detail: explorerDirUri.fsPath,
        },
        "Add folder",
      );

      if (confirmation !== "Add folder") return;
    }

    const workspaceFolderCount = vscode.workspace.workspaceFolders?.length ?? 0;
    const workspaceUpdated = vscode.workspace.updateWorkspaceFolders(
      workspaceFolderCount,
      null,
      { uri: explorerDirUri },
    );

    if (!workspaceUpdated) {
      throw new Error(
        `Could not add "${explorerDirUri.fsPath}" to the VS Code workspace.`,
      );
    }
  }

  private async getExplorerDirectory(
    nodeTreeEntry: NodeTreeEntry,
    useWorkingDirFallback: boolean,
  ): Promise<ExplorerDirectory | null | undefined> {
    if (nodeTreeEntry.treeNode.projectDir) {
      return {
        kind: "project",
        uri: getNodeDirUri(
          nodeTreeEntry,
          nodeTreeEntry.treeNode.projectDir,
        ),
      };
    }

    if (!useWorkingDirFallback) return undefined;

    if (nodeTreeEntry.treeNode.kind === "group") {
      const configuredWorkingDirPath =
        getConfiguredWorkingDirPath(nodeTreeEntry);

      if (configuredWorkingDirPath) {
        return {
          kind: "working",
          uri: getNodeDirUri(nodeTreeEntry, configuredWorkingDirPath),
        };
      }

      const directorySelection = await showDirectoryPicker({
        allowEmpty: false,
        initialDirName: "",
        placeHolder: "Type a path or select a descendant terminal directory",
        prompt:
          "Choose a directory reported by a descendant terminal, or enter another relative or absolute path.",
        suggestions: this.getExplorerDirectorySuggestions(nodeTreeEntry),
        title: `Add directory for ${nodeTreeEntry.treeNode.name}`,
      });

      if (!directorySelection) return null;

      return {
        kind: "working",
        uri:
          directorySelection.uri ??
          resolveNodeDirUri(nodeTreeEntry, directorySelection.dirName),
      };
    }

    const liveCurrentDirUri = this.getLiveTerminalCurrentDirUri(
      nodeTreeEntry,
    );

    if (liveCurrentDirUri) {
      return {
        kind: "current working",
        uri: liveCurrentDirUri,
      };
    }

    const configuredWorkingDirPath = getConfiguredWorkingDirPath(nodeTreeEntry);

    if (!configuredWorkingDirPath) return undefined;

    return {
      kind: "working",
      uri: getNodeDirUri(nodeTreeEntry, configuredWorkingDirPath),
    };
  }

  private getExplorerDirectorySuggestions(
    nodeTreeEntry: NodeTreeEntry,
  ): DirectorySuggestion[] {
    const directorySuggestions: DirectorySuggestion[] = [];

    for (const terminalTreePath of getTerminalTreePaths(
      nodeTreeEntry.treeNode,
    )) {
      const terminalNodeTreeEntry: NodeTreeEntry = {
        ...nodeTreeEntry,
        treeNode: terminalTreePath.terminalNode,
      };
      const liveCurrentDirUri = this.getLiveTerminalCurrentDirUri(
        terminalNodeTreeEntry,
      );
      const configuredWorkingDirPath = getConfiguredWorkingDirPath(
        terminalNodeTreeEntry,
      );
      const directoryUri = terminalTreePath.terminalNode.projectDir
        ? getNodeDirUri(
            terminalNodeTreeEntry,
            terminalTreePath.terminalNode.projectDir,
          )
        : liveCurrentDirUri ??
          (configuredWorkingDirPath
            ? getNodeDirUri(
                terminalNodeTreeEntry,
                configuredWorkingDirPath,
              )
            : undefined);

      if (!directoryUri) continue;

      const directoryKind = terminalTreePath.terminalNode.projectDir
        ? "project"
        : liveCurrentDirUri
          ? "live"
          : "working";

      directorySuggestions.push({
        description: `${terminalTreePath.treePath} (${directoryKind})`,
        uri: directoryUri,
      });
    }

    return mergeDirectorySuggestions(directorySuggestions);
  }

  private async getConfiguredTreeNodeUpdate(
    nodeTreeEntry: NodeTreeEntry,
    treeNodeConfig: TreeNodeConfig,
    propertyName: "activityAnimation" | "cwd" | "env" | "metadata" | "projectDir" | "restartPolicy",
  ): Promise<Omit<UpdateTreeNodeOptions, "nodeId"> | undefined> {
    if (propertyName === "activityAnimation") {
      const activityAnimationItem = await vscode.window.showQuickPick([
        { label: "Use global setting", activityAnimation: null },
        { label: "Automatic", activityAnimation: true },
        { label: "Off", activityAnimation: false },
      ], { title: "Activity animation", placeHolder: "Status, activity text, and attention remain available" });

      if (!activityAnimationItem) return undefined;

      return { activityAnimation: activityAnimationItem.activityAnimation };
    }

    if (propertyName === "restartPolicy") {
      const restartPolicyItem = await vscode.window.showQuickPick(
        [
          { label: "Inherit", restartPolicy: null },
          { label: "Manual", restartPolicy: "manual" as const },
          { label: "On open", restartPolicy: "onOpen" as const },
        ],
        {
          title: `Restart policy for ${treeNodeConfig.name}`,
        },
      );

      if (!restartPolicyItem) return undefined;

      return {
        restartPolicy: restartPolicyItem.restartPolicy,
      };
    }

    if (propertyName === "env" || propertyName === "metadata") {
      const currentJsonValue =
        propertyName === "env" ? treeNodeConfig.env : treeNodeConfig.metadata;
      const jsonContent = await vscode.window.showInputBox({
        title: `${propertyName === "env" ? "Environment" : "Metadata"} for ${treeNodeConfig.name}`,
        prompt:
          propertyName === "env"
            ? "Enter a JSON object of environment overrides. Use null to unset a variable. Leave empty to inherit."
            : "Enter any JSON value. Leave empty to remove metadata.",
        value:
          currentJsonValue === undefined
            ? ""
            : JSON.stringify(currentJsonValue),
        validateInput: (inputContent) =>
          validateNodeJsonContent(inputContent, propertyName),
      });

      if (jsonContent === undefined) return undefined;

      if (propertyName === "metadata") {
        return {
          metadata:
            jsonContent.trim() === ""
              ? undefined
              : (JSON.parse(jsonContent) as JsonValue),
          metadataAction:
            jsonContent.trim() === "" ? "remove" : "replace",
        };
      }

      const environmentNames = Object.keys(treeNodeConfig.env ?? {});
      const terminalEnvironment =
        jsonContent.trim() === ""
          ? undefined
          : (JSON.parse(jsonContent) as Record<string, string | null>);

      return {
        env: {
          delete: environmentNames,
          set: terminalEnvironment,
        },
      };
    }

    const currentDirName = treeNodeConfig[propertyName];
    const liveDirectorySuggestions =
      this.getLiveDirectorySuggestions(nodeTreeEntry);
    const liveCurrentDirPath =
      nodeTreeEntry.treeNode.kind === "terminal"
        ? liveDirectorySuggestions[0]?.uri.fsPath
        : undefined;
    const configuredDirPath =
      propertyName === "projectDir"
        ? nodeTreeEntry.treeNode.projectDir
        : getConfiguredWorkingDirPath(nodeTreeEntry);
    const suggestedDirPath =
      currentDirName ??
      liveCurrentDirPath ??
      configuredDirPath ??
      "";
    const directorySelection = await showDirectoryPicker({
      allowEmpty: true,
      emptyLabel:
        propertyName === "cwd" ? "Inherit" : "Inherit or leave unconfigured",
      initialDirName: suggestedDirPath,
      placeHolder: "Type a relative or absolute directory path",
      prompt:
        propertyName === "cwd"
          ? "Relative paths resolve from the parent working directory. Select a live terminal directory or leave empty to inherit."
          : "Relative paths resolve from this node's working directory. Select a live terminal directory or leave empty to inherit.",
      suggestions: liveDirectorySuggestions,
      title: `${propertyName === "cwd" ? "Working" : "Project"} directory for ${treeNodeConfig.name}`,
    });

    if (!directorySelection) return undefined;

    return {
      [propertyName]: directorySelection.dirName.trim() || null,
    };
  }

  private getLiveDirectorySuggestions(
    nodeTreeEntry: NodeTreeEntry,
  ): DirectorySuggestion[] {
    const directorySuggestions: DirectorySuggestion[] = [];

    for (const terminalTreePath of getTerminalTreePaths(
      nodeTreeEntry.treeNode,
    )) {
      const terminalNodeTreeEntry: NodeTreeEntry = {
        ...nodeTreeEntry,
        treeNode: terminalTreePath.terminalNode,
      };
      const currentDirUri = this.getLiveTerminalCurrentDirUri(
        terminalNodeTreeEntry,
      );

      if (!currentDirUri) continue;

      directorySuggestions.push({
        description: terminalTreePath.treePath,
        uri: currentDirUri,
      });
    }

    return mergeDirectorySuggestions(directorySuggestions);
  }

  private getLiveTerminalCurrentDirUri(
    nodeTreeEntry: NodeTreeEntry,
  ): vscode.Uri | undefined {
    if (nodeTreeEntry.treeNode.kind !== "terminal") return undefined;

    const terminalSessionState = this.getTerminalSessionState(
      nodeTreeEntry.workspaceModel,
      nodeTreeEntry.treeNode.id,
    );

    if (!terminalSessionState.hostSessionId) return undefined;

    return nodeTreeEntry.workspaceModel.vscodeTerminalHost.getSessionCurrentDirUri(
      terminalSessionState.hostSessionId,
    );
  }

  private async showConfigFile(configFileUri: vscode.Uri): Promise<void> {
    const configDocument = await vscode.workspace.openTextDocument(configFileUri);

    await vscode.window.showTextDocument(configDocument);
  }
}

export function showCommandError(error: unknown): void {
  void vscode.window.showErrorMessage(`TreeTY: ${getErrorMessage(error)}`);
}

async function getWorkspaceModelLocations(
  workspaceFolders: readonly vscode.WorkspaceFolder[],
  globalConfigFileUri: vscode.Uri,
  globalConfigExists: boolean,
  globalTreeVisibility: GlobalTreeVisibility,
): Promise<WorkspaceModelLocation[]> {
  if (workspaceFolders.length === 0) {
    return [getGlobalWorkspaceModelLocation(globalConfigFileUri)];
  }

  const workspaceModelLocations: WorkspaceModelLocation[] = [];
  let hasUnconfiguredWorkspace = false;

  for (const workspaceFolder of workspaceFolders) {
    const workspaceModelLocation = getWorkspaceModelLocation(workspaceFolder);
    const workspaceConfigExists = await getFileExists(
      workspaceModelLocation.configFileUri,
    );

    workspaceModelLocations.push(workspaceModelLocation);

    if (!workspaceConfigExists) hasUnconfiguredWorkspace = true;
  }

  if (
    globalTreeVisibility === "always" ||
    (globalTreeVisibility === "fallback" &&
      hasUnconfiguredWorkspace &&
      globalConfigExists)
  ) {
    workspaceModelLocations.unshift(
      getGlobalWorkspaceModelLocation(globalConfigFileUri),
    );
  }

  return workspaceModelLocations;
}

function getWorkspaceModelLocation(
  workspaceFolder: vscode.WorkspaceFolder,
): WorkspaceModelLocation {
  const configFileUri = vscode.Uri.joinPath(
    workspaceFolder.uri,
    configDirName,
    configFileName,
  );
  const stateFileUri = vscode.Uri.joinPath(
    workspaceFolder.uri,
    configDirName,
    stateFileName,
  );

  return {
    id: `workspace:${configFileUri.toString()}`,
    name: workspaceFolder.name,
    workspaceDirUri: workspaceFolder.uri,
    workspaceFolder,
    configFileUri,
    stateFileUri,
    configSource: "workspace",
  };
}

function getGlobalWorkspaceModelLocation(
  globalConfigFileUri: vscode.Uri,
): WorkspaceModelLocation {
  return {
    id: `global:${globalConfigFileUri.toString()}`,
    name: "Global",
    workspaceDirUri: vscode.Uri.file(os.homedir()),
    configFileUri: globalConfigFileUri,
    stateFileUri: vscode.Uri.file(
      getTreeStateFilePath(globalConfigFileUri.fsPath),
    ),
    configSource: "global",
  };
}

function getGlobalConfigFileUri(): vscode.Uri {
  const globalConfigDirPath = process.env.XDG_CONFIG_HOME
    ? path.resolve(process.env.XDG_CONFIG_HOME)
    : path.join(os.homedir(), ".config");

  return vscode.Uri.file(
    path.join(globalConfigDirPath, "treety", configFileName),
  );
}

function getParentUri(uri: vscode.Uri): vscode.Uri {
  return uri.with({ path: path.posix.dirname(uri.path) });
}

async function getTreeNodeName(
  inputBoxOptions: vscode.InputBoxOptions,
): Promise<string | undefined> {
  const treeNodeName = await vscode.window.showInputBox({
    ...inputBoxOptions,
    validateInput: validateTreeNodeName,
  });

  return treeNodeName?.trim();
}

function validateTreeNodeName(treeNodeName: string): string | undefined {
  return treeNodeName.trim() ? undefined : "Enter a name.";
}

function getTargetParentId(treeEntry?: TreeEntry): string | undefined {
  if (treeEntry?.kind !== "node") return undefined;
  if (treeEntry.treeNode.kind !== "group") return undefined;

  return treeEntry.treeNode.id;
}

function getTargetDescription(
  treeEntry: TreeEntry | undefined,
  workspaceModel: ConfiguredWorkspaceModel,
): string {
  if (treeEntry?.kind !== "node") return `the ${workspaceModel.name} root`;
  if (treeEntry.treeNode.kind !== "group") {
    return `the ${workspaceModel.name} root`;
  }

  return `"${treeEntry.treeNode.name}"`;
}

async function showMoveTreeEditor(
  nodeTreeEntry: NodeTreeEntry,
): Promise<MoveTreeNodeOptions | undefined> {
  const moveTreeQuickPick =
    vscode.window.createQuickPick<MoveTreeQuickPickItem>();
  let moveTreeEditorState: MoveTreeEditorState = {
    collapsedGroupIds: new Set<string>(),
    isRootCollapsed: false,
    showAllGroups: false,
  };
  const expandEntireTreeButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("expand-all"),
    tooltip: "Expand entire tree",
  };
  const collapseTreeButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("collapse-all"),
    tooltip: "Collapse groups, then tree root",
  };
  let isResolved = false;

  const refreshMoveTreeQuickPickItems = (): void => {
    moveTreeQuickPick.items = getMoveTreeQuickPickItems(nodeTreeEntry, {
      ...moveTreeEditorState,
      showAllGroups: moveTreeQuickPick.value.trim() !== "",
    });
  };

  moveTreeQuickPick.title = `Move ${nodeTreeEntry.treeNode.name}`;
  moveTreeQuickPick.placeholder = "Search the tree";
  moveTreeQuickPick.prompt =
    "Use a row's arrows to insert above, inside, or below. Select a group to expand or collapse it.";
  moveTreeQuickPick.buttons = [
    expandEntireTreeButton,
    collapseTreeButton,
  ];
  moveTreeQuickPick.matchOnDescription = true;

  refreshMoveTreeQuickPickItems();

  const movingTreeQuickPickItem = moveTreeQuickPick.items.find(
    (moveTreeQuickPickItem) =>
      moveTreeQuickPickItem.treeNode?.id === nodeTreeEntry.treeNode.id,
  );

  if (movingTreeQuickPickItem) {
    moveTreeQuickPick.activeItems = [movingTreeQuickPickItem];
  }

  return new Promise((resolve) => {
    const resolveMoveTreeEditor = (
      moveTreeNodeOptions?: MoveTreeNodeOptions,
    ): void => {
      if (isResolved) return;

      isResolved = true;
      resolve(moveTreeNodeOptions);
      moveTreeQuickPick.hide();
      moveTreeQuickPick.dispose();
    };

    moveTreeQuickPick.onDidChangeValue(refreshMoveTreeQuickPickItems);

    moveTreeQuickPick.onDidTriggerButton((button) => {
      if (button === expandEntireTreeButton) {
        moveTreeEditorState.collapsedGroupIds.clear();
        moveTreeEditorState.isRootCollapsed = false;
      } else if (button === collapseTreeButton) {
        moveTreeEditorState = collapseMoveTree(
          nodeTreeEntry.workspaceModel.resolvedTreeConfig.tree,
          {
            ...moveTreeEditorState,
            showAllGroups: moveTreeQuickPick.value.trim() !== "",
          },
        );
      } else {
        return;
      }

      moveTreeQuickPick.value = "";
      refreshMoveTreeQuickPickItems();
    });

    moveTreeQuickPick.onDidAccept(() => {
      const selectedMoveTreeQuickPickItem = moveTreeQuickPick.selectedItems[0];

      if (!selectedMoveTreeQuickPickItem?.isContainer) return;

      if (!selectedMoveTreeQuickPickItem.containerId) {
        moveTreeEditorState.isRootCollapsed = !moveTreeEditorState.isRootCollapsed;
      } else if (
        moveTreeEditorState.collapsedGroupIds.has(selectedMoveTreeQuickPickItem.containerId)
      ) {
        moveTreeEditorState.collapsedGroupIds.delete(selectedMoveTreeQuickPickItem.containerId);
      } else {
        moveTreeEditorState.collapsedGroupIds.add(selectedMoveTreeQuickPickItem.containerId);
      }

      refreshMoveTreeQuickPickItems();
    });

    moveTreeQuickPick.onDidTriggerItemButton((buttonEvent) => {
      const moveTreeQuickPickButton =
        buttonEvent.button as MoveTreeQuickPickButton;
      const targetTreeNode = buttonEvent.item.treeNode;
      const moveTreeNodeOptions: MoveTreeNodeOptions = {
        nodeId: nodeTreeEntry.treeNode.id,
      };

      if (moveTreeQuickPickButton.action === "inside") {
        moveTreeNodeOptions.parentId = targetTreeNode?.id;
      } else if (
        moveTreeQuickPickButton.action === "before" &&
        targetTreeNode
      ) {
        moveTreeNodeOptions.beforeId = targetTreeNode.id;
      } else if (
        moveTreeQuickPickButton.action === "after" &&
        targetTreeNode
      ) {
        moveTreeNodeOptions.afterId = targetTreeNode.id;
      } else {
        return;
      }

      resolveMoveTreeEditor(moveTreeNodeOptions);
    });

    moveTreeQuickPick.onDidHide(() => resolveMoveTreeEditor());

    moveTreeQuickPick.show();
  });
}

function getMoveTreeQuickPickItems(
  nodeTreeEntry: NodeTreeEntry,
  moveTreeEditorState: MoveTreeEditorState,
): MoveTreeQuickPickItem[] {
  const sourceTreeNodeIds = new Set(getTreeNodeIds(nodeTreeEntry.treeNode));
  const rootName = `${nodeTreeEntry.workspaceModel.name} root`;
  const rootIsExpanded =
    moveTreeEditorState.showAllGroups || !moveTreeEditorState.isRootCollapsed;
  const moveTreeQuickPickItems: MoveTreeQuickPickItem[] = [
    {
      buttons: [getMoveTreeQuickPickButton("inside", rootName)],
      description: "tree root",
      isContainer: true,
      label: `$(${rootIsExpanded ? "chevron-down" : "chevron-right"}) $(root-folder) ${rootName}`,
    },
  ];

  if (!rootIsExpanded) return moveTreeQuickPickItems;

  appendMoveTreeQuickPickItems(
    moveTreeQuickPickItems,
    nodeTreeEntry.workspaceModel.resolvedTreeConfig.tree,
    nodeTreeEntry.treeNode.id,
    sourceTreeNodeIds,
    moveTreeEditorState,
    1,
    rootName,
  );

  return moveTreeQuickPickItems;
}

function appendMoveTreeQuickPickItems(
  moveTreeQuickPickItems: MoveTreeQuickPickItem[],
  treeNodes: readonly ResolvedTreeNode[],
  sourceTreeNodeId: string,
  sourceTreeNodeIds: ReadonlySet<string>,
  moveTreeEditorState: MoveTreeEditorState,
  depth: number,
  parentPath: string,
): void {
  for (const treeNode of treeNodes) {
    const isSourceTreeNode = sourceTreeNodeIds.has(treeNode.id);
    const isGroupExpanded =
      treeNode.kind === "group" &&
      (moveTreeEditorState.showAllGroups ||
        !moveTreeEditorState.collapsedGroupIds.has(treeNode.id));
    const moveTreeQuickPickButtons = isSourceTreeNode
      ? undefined
      : getMoveTreeQuickPickButtons(treeNode);
    const moveTreeNodeIndentation = "  ".repeat(
      depth + (treeNode.kind === "terminal" ? 1 : 0),
    );

    moveTreeQuickPickItems.push({
      buttons: moveTreeQuickPickButtons,
      containerId: treeNode.kind === "group" ? treeNode.id : undefined,
      description: treeNode.id === sourceTreeNodeId ? "moving" : parentPath,
      isContainer: treeNode.kind === "group",
      label: `${moveTreeNodeIndentation}${getMoveTreeNodeLabelIcon(treeNode, isGroupExpanded)} ${treeNode.name}`,
      treeNode,
    });

    if (treeNode.kind !== "group" || !isGroupExpanded) continue;

    appendMoveTreeQuickPickItems(
      moveTreeQuickPickItems,
      treeNode.children,
      sourceTreeNodeId,
      sourceTreeNodeIds,
      moveTreeEditorState,
      depth + 1,
      `${parentPath} / ${treeNode.name}`,
    );
  }
}

function getMoveTreeQuickPickButtons(
  treeNode: ResolvedTreeNode,
): MoveTreeQuickPickButton[] {
  const moveTreeQuickPickButtons = [
    getMoveTreeQuickPickButton("before", treeNode.name),
    getMoveTreeQuickPickButton("after", treeNode.name),
  ];

  if (treeNode.kind === "group") {
    moveTreeQuickPickButtons.push(
      getMoveTreeQuickPickButton("inside", treeNode.name),
    );
  }

  return moveTreeQuickPickButtons;
}

function getMoveTreeQuickPickButton(
  action: MoveAction,
  targetName: string,
): MoveTreeQuickPickButton {
  const iconNameByAction: Record<MoveAction, string> = {
    after: "arrow-down",
    before: "arrow-up",
    inside: "arrow-right",
  };
  const tooltipByAction: Record<MoveAction, string> = {
    after: `Insert below "${targetName}"`,
    before: `Insert above "${targetName}"`,
    inside: `Move inside "${targetName}" (at the end)`,
  };

  return {
    action,
    iconPath: new vscode.ThemeIcon(iconNameByAction[action]),
    tooltip: tooltipByAction[action],
  };
}

function getMoveTreeNodeLabelIcon(
  treeNode: ResolvedTreeNode,
  isGroupExpanded: boolean,
): string {
  if (treeNode.kind === "terminal") return "$(terminal)";

  return `$(${isGroupExpanded ? "chevron-down" : "chevron-right"}) $(folder)`;
}

function getTreeNodeIds(treeNode: ResolvedTreeNode): string[] {
  if (treeNode.kind === "terminal") return [treeNode.id];

  return [
    treeNode.id,
    ...treeNode.children.flatMap((childTreeNode) =>
      getTreeNodeIds(childTreeNode),
    ),
  ];
}

function getTerminalNodeIds(treeNode: ResolvedTreeNode): string[] {
  if (treeNode.kind === "terminal") return [treeNode.id];

  return treeNode.children.flatMap((childTreeNode) =>
    getTerminalNodeIds(childTreeNode),
  );
}

function getTerminalTreePaths(
  treeNode: ResolvedTreeNode,
  parentNames: readonly string[] = [],
): TerminalTreePath[] {
  const treePathNames = [...parentNames, treeNode.name];

  if (treeNode.kind === "terminal") {
    return [
      {
        terminalNode: treeNode,
        treePath: treePathNames.join(" / "),
      },
    ];
  }

  return treeNode.children.flatMap((childTreeNode) =>
    getTerminalTreePaths(childTreeNode, treePathNames),
  );
}

function getDescendantCount(treeNode: ResolvedTreeNode): number {
  if (treeNode.kind === "terminal") return 0;

  return treeNode.children.reduce(
    (descendantCount, childTreeNode) =>
      descendantCount + 1 + getDescendantCount(childTreeNode),
    0,
  );
}

function getGroupDeletionConfirmationMessage(
  groupName: string,
  descendantCount: number,
): string {
  if (descendantCount === 0) return `Delete empty group "${groupName}"?`;

  return `Delete "${groupName}" and its ${descendantCount} descendant${descendantCount === 1 ? "" : "s"}?`;
}

function closeRemovedTerminalSessions(
  previousWorkspaceModels: WorkspaceModel[],
  nextWorkspaceModels: WorkspaceModel[],
): void {
  for (const previousWorkspaceModel of previousWorkspaceModels) {
    if (previousWorkspaceModel.kind !== "configured") continue;

    const nextWorkspaceModel = nextWorkspaceModels.find(
      (workspaceModel) => workspaceModel.id === previousWorkspaceModel.id,
    );

    if (nextWorkspaceModel?.kind !== "configured") continue;

    const nextTerminalNodeIds = new Set(
      nextWorkspaceModel.resolvedTreeConfig.tree.flatMap((treeNode) =>
        getTerminalNodeIds(treeNode),
      ),
    );
    const previousTerminalNodeIds =
      previousWorkspaceModel.resolvedTreeConfig.tree.flatMap((treeNode) =>
        getTerminalNodeIds(treeNode),
      );

    for (const previousTerminalNodeId of previousTerminalNodeIds) {
      if (nextTerminalNodeIds.has(previousTerminalNodeId)) continue;

      previousWorkspaceModel.treeTYEngine.stopTerminal(previousTerminalNodeId);
    }
  }
}

function getNodeDirUri(
  nodeTreeEntry: NodeTreeEntry,
  dirPath: string,
): vscode.Uri {
  if (nodeTreeEntry.workspaceModel.workspaceDirUri.scheme === "file") {
    return vscode.Uri.file(dirPath);
  }

  return nodeTreeEntry.workspaceModel.workspaceDirUri.with({
    path: dirPath,
  });
}

function resolveNodeDirUri(
  nodeTreeEntry: NodeTreeEntry,
  dirName: string,
): vscode.Uri {
  const normalizedDirName = dirName.trim();
  const dirPath = path.isAbsolute(normalizedDirName)
    ? path.normalize(normalizedDirName)
    : path.resolve(nodeTreeEntry.treeNode.cwd, normalizedDirName);

  return getNodeDirUri(nodeTreeEntry, dirPath);
}

function mergeDirectorySuggestions(
  directorySuggestions: readonly DirectorySuggestion[],
): DirectorySuggestion[] {
  const directorySuggestionByUri = new Map<
    string,
    { descriptions: string[]; uri: vscode.Uri }
  >();

  for (const directorySuggestion of directorySuggestions) {
    const directoryUriKey = directorySuggestion.uri.toString();
    const existingDirectorySuggestion =
      directorySuggestionByUri.get(directoryUriKey);

    if (existingDirectorySuggestion) {
      existingDirectorySuggestion.descriptions.push(
        directorySuggestion.description,
      );

      continue;
    }

    directorySuggestionByUri.set(directoryUriKey, {
      descriptions: [directorySuggestion.description],
      uri: directorySuggestion.uri,
    });
  }

  return [...directorySuggestionByUri.values()].map(
    (directorySuggestion) => ({
      description: directorySuggestion.descriptions.join(", "),
      uri: directorySuggestion.uri,
    }),
  );
}

async function showDirectoryPicker(
  directoryPickerOptions: DirectoryPickerOptions,
): Promise<DirectorySelection | undefined> {
  const directoryQuickPick =
    vscode.window.createQuickPick<DirectoryQuickPickItem>();
  const directorySuggestionItems = directoryPickerOptions.suggestions.map(
    (directorySuggestion): DirectoryQuickPickItem => ({
      description: directorySuggestion.description,
      detail: directorySuggestion.uri.fsPath,
      dirName: directorySuggestion.uri.fsPath,
      label: `$(folder) ${formatDisplayPath(directorySuggestion.uri.fsPath)}`,
      uri: directorySuggestion.uri,
    }),
  );
  let isResolved = false;

  const refreshDirectoryQuickPickItems = (): void => {
    const dirName = directoryQuickPick.value;
    const trimmedDirName = dirName.trim();
    const customDirectoryQuickPickItem: DirectoryQuickPickItem = {
      alwaysShow: true,
      description: trimmedDirName ? "Custom path" : undefined,
      dirName,
      label: trimmedDirName
        ? `$(edit) Use "${trimmedDirName}"`
        : `$(circle-slash) ${directoryPickerOptions.emptyLabel ?? "Type a directory path"}`,
    };

    directoryQuickPick.items = [
      customDirectoryQuickPickItem,
      ...directorySuggestionItems,
    ];
    directoryQuickPick.activeItems = [customDirectoryQuickPickItem];
  };

  directoryQuickPick.title = directoryPickerOptions.title;
  directoryQuickPick.placeholder = directoryPickerOptions.placeHolder;
  directoryQuickPick.prompt = directoryPickerOptions.prompt;
  directoryQuickPick.matchOnDescription = true;
  directoryQuickPick.matchOnDetail = true;
  directoryQuickPick.value = directoryPickerOptions.initialDirName;

  refreshDirectoryQuickPickItems();

  return new Promise((resolve) => {
    const resolveDirectoryPicker = (
      directorySelection?: DirectorySelection,
    ): void => {
      if (isResolved) return;

      isResolved = true;
      resolve(directorySelection);
      directoryQuickPick.hide();
    };

    directoryQuickPick.onDidChangeValue(refreshDirectoryQuickPickItems);

    directoryQuickPick.onDidAccept(() => {
      const directoryQuickPickItem =
        directoryQuickPick.selectedItems[0] ??
        directoryQuickPick.activeItems[0];

      if (!directoryQuickPickItem) return;

      if (
        !directoryPickerOptions.allowEmpty &&
        directoryQuickPickItem.dirName.trim() === ""
      ) {
        directoryQuickPick.placeholder =
          "Enter a directory path or select a suggestion";

        return;
      }

      resolveDirectoryPicker({
        dirName: directoryQuickPickItem.dirName,
        uri: directoryQuickPickItem.uri,
      });
    });

    directoryQuickPick.onDidHide(() => {
      if (!isResolved) {
        isResolved = true;
        resolve(undefined);
      }

      directoryQuickPick.dispose();
    });

    directoryQuickPick.show();
  });
}

function getConfiguredWorkingDirPath(
  nodeTreeEntry: NodeTreeEntry,
): string | undefined {
  const treeConfig = nodeTreeEntry.workspaceModel.treeConfig;

  if (treeConfig.defaults?.cwd !== undefined) {
    return nodeTreeEntry.treeNode.cwd;
  }

  const treeNodeConfigPath = getTreeNodeConfigPath(
    treeConfig.tree,
    nodeTreeEntry.treeNode.id,
  );

  if (
    treeNodeConfigPath?.some(
      (treeNodeConfig) => treeNodeConfig.cwd !== undefined,
    )
  ) {
    return nodeTreeEntry.treeNode.cwd;
  }

  return undefined;
}

function getTreeNodeConfigPath(
  treeNodeConfigs: readonly TreeNodeConfig[],
  nodeId: string,
): TreeNodeConfig[] | undefined {
  for (const treeNodeConfig of treeNodeConfigs) {
    if (treeNodeConfig.id === nodeId) return [treeNodeConfig];
    if (treeNodeConfig.kind !== "group") continue;

    const childTreeNodeConfigPath = getTreeNodeConfigPath(
      treeNodeConfig.children,
      nodeId,
    );

    if (childTreeNodeConfigPath) {
      return [treeNodeConfig, ...childTreeNodeConfigPath];
    }
  }

  return undefined;
}

function formatDisplayPath(dirPath: string): string {
  const homeDirPath = os.homedir();
  const dirNameFromHome = path.relative(homeDirPath, dirPath);

  if (dirNameFromHome === "") return "~";

  if (
    dirNameFromHome.startsWith("..") ||
    path.isAbsolute(dirNameFromHome)
  ) {
    return dirPath;
  }

  return path.join("~", dirNameFromHome);
}

function validateNodeJsonContent(
  jsonContent: string,
  propertyName: "env" | "metadata",
): string | undefined {
  if (jsonContent.trim() === "") return undefined;

  let jsonValue: unknown;

  try {
    jsonValue = JSON.parse(jsonContent);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  if (propertyName === "metadata") return undefined;

  if (
    typeof jsonValue !== "object" ||
    jsonValue === null ||
    Array.isArray(jsonValue)
  ) {
    return "Environment must be a JSON object.";
  }

  for (const [environmentName, environmentValue] of Object.entries(jsonValue)) {
    if (typeof environmentValue === "string" || environmentValue === null) {
      continue;
    }

    return `Environment value "${environmentName}" must be a string or null.`;
  }

  return undefined;
}

function getUriIsInWorkspace(uri: vscode.Uri): boolean {
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];

  return workspaceFolders.some((workspaceFolder) => {
    if (
      workspaceFolder.uri.scheme !== uri.scheme ||
      workspaceFolder.uri.authority !== uri.authority
    ) {
      return false;
    }

    const dirNameFromWorkspace = path.relative(
      workspaceFolder.uri.fsPath,
      uri.fsPath,
    );

    return (
      dirNameFromWorkspace === "" ||
      (!dirNameFromWorkspace.startsWith("..") &&
        !path.isAbsolute(dirNameFromWorkspace))
    );
  });
}

async function getDirectoryExists(dirUri: vscode.Uri): Promise<boolean> {
  try {
    const fileStat = await vscode.workspace.fs.stat(dirUri);

    return (fileStat.type & vscode.FileType.Directory) !== 0;
  } catch (error) {
    if (isFileNotFoundError(error)) return false;

    throw error;
  }
}

async function getFileExists(fileUri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(fileUri);

    return true;
  } catch (error) {
    if (isFileNotFoundError(error)) return false;

    throw error;
  }
}

function isFileNotFoundError(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === "FileNotFound";
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getStarterTreeConfig(): TreeConfig {
  const treeConfigWithGroup = addTreeGroup(createEmptyTreeConfig(), {
    name: "Workspace",
  });
  const workspaceGroup = treeConfigWithGroup.tree[0];
  const treeConfig = addTreeTerminal(treeConfigWithGroup, {
    name: "Shell",
    parentId: workspaceGroup?.id,
  });

  return treeConfig;
}
