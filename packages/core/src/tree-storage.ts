import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as util from "node:util";

import { formatTreeConfigContent, parseTreeConfigContent } from "./config";
import {
  getFileErrorCode,
  loadDocumentFile,
  mutateDocumentFile,
} from "./file-storage";
import { TreeConfig, TreeNodeConfig } from "./model";
import { loadTreeStateFile, pruneTreeStateFile } from "./state";
import { getTreeNode, updateTreeNode, UpdateTreeNodeOptions } from "./tree-editor";

const treeTYGitignoreEntries = ["state.json", "*.state.json", "*.lock", ".*.tmp"];

export async function loadTreeConfigFile(
  treeConfigFilePath: string,
): Promise<TreeConfig> {
  try {
    return await loadDocumentFile(
      treeConfigFilePath,
      parseTreeConfigContent,
    );
  } catch (error) {
    if (getFileErrorCode(error) === "ENOENT") {
      throw new Error(
        `No TreeTY configuration exists at ${treeConfigFilePath}. Run "treety init" first.`,
      );
    }

    throw error;
  }
}

export async function mutateTreeConfigFile<Result = TreeConfig>(
  treeConfigFilePath: string,
  mutateTreeConfig: (treeConfig: TreeConfig) => TreeConfig | Promise<TreeConfig>,
  getTransactionResult: (treeConfig: TreeConfig) => Result = (treeConfig) =>
    treeConfig as unknown as Result,
): Promise<Result> {
  let updatedTreeConfig: TreeConfig | undefined;

  const transactionResult = await mutateDocumentFile(
    treeConfigFilePath,
    parseTreeConfigContent,
    formatTreeConfigContent,
    async (treeConfig) => {
      updatedTreeConfig = await mutateTreeConfig(treeConfig);

      return updatedTreeConfig;
    },
    getTransactionResult,
  );

  if (updatedTreeConfig) {
    await pruneTreeStateFile(treeConfigFilePath, updatedTreeConfig).catch(
      () => undefined,
    );
  }

  return transactionResult;
}

export interface ConfigureTreeNodeOptions extends UpdateTreeNodeOptions {
  sessionId?: string;
  expectedNode?: unknown;
  expectedRevision?: string;
}

export function getTreeNodeRevision(treeNode: TreeNodeConfig): string {
  return crypto.createHash("sha256").update(JSON.stringify(treeNode)).digest("hex");
}

export async function configureTreeNodeFile(
  treeConfigFilePath: string,
  options: ConfigureTreeNodeOptions,
): Promise<TreeConfig> {
  const { nodeId, sessionId, expectedNode, expectedRevision } = options;

  return await mutateTreeConfigFile(treeConfigFilePath, async (treeConfig) => {
    const node = getTreeNode(treeConfig, nodeId);

    if (!node) throw new Error(`Tree node "${nodeId}" does not exist.`);

    if ((expectedRevision !== undefined && getTreeNodeRevision(node) !== expectedRevision) ||
      (expectedNode !== undefined && !util.isDeepStrictEqual(JSON.parse(JSON.stringify(node)), expectedNode))) {
      throw new Error("Tree node changed since it was read. Read it again before configuring.");
    }

    if (sessionId !== undefined) {
      // Session retirement takes this same config lock before updating the registry.
      const treeState = await loadTreeStateFile(treeConfigFilePath);
      const sessions = Object.hasOwn(treeState.nodes, nodeId) ? treeState.nodes[nodeId]?.sessions : undefined;

      if (node.kind !== "terminal" || !sessions || !Object.hasOwn(sessions, sessionId)) {
        throw new Error(`Terminal session "${sessionId}" is no longer current.`);
      }
    }

    return updateTreeNode(treeConfig, options);
  });
}

export async function writeTreeConfigFile(
  treeConfigFilePath: string,
  treeConfig: TreeConfig,
): Promise<void> {
  await mutateDocumentFile(
    treeConfigFilePath,
    (treeConfigFileContent) => {
      try {
        return parseTreeConfigContent(treeConfigFileContent);
      } catch {
        return treeConfig;
      }
    },
    formatTreeConfigContent,
    () => treeConfig,
    () => undefined,
    { createDocument: () => treeConfig },
  );

  await ensureTreeTYGitignore(treeConfigFilePath);
  await pruneTreeStateFile(treeConfigFilePath, treeConfig).catch(
    () => undefined,
  );
}

export async function ensureTreeTYGitignore(
  treeConfigFilePath: string,
): Promise<void> {
  const treeConfigDirPath = path.dirname(treeConfigFilePath);

  if (path.basename(treeConfigDirPath) !== ".treety") return;

  const gitignoreFilePath = path.join(treeConfigDirPath, ".gitignore");
  let gitignoreFileContent = "";

  try {
    gitignoreFileContent = await fs.readFile(gitignoreFilePath, "utf8");
  } catch (error) {
    if (getFileErrorCode(error) !== "ENOENT") throw error;
  }

  const gitignoreLines = new Set(
    gitignoreFileContent.split(/\r?\n/).filter((gitignoreLine) => gitignoreLine),
  );

  for (const treeTYGitignoreEntry of treeTYGitignoreEntries) {
    gitignoreLines.add(treeTYGitignoreEntry);
  }

  await fs.writeFile(
    gitignoreFilePath,
    `${[...gitignoreLines].join("\n")}\n`,
    "utf8",
  );
}
