import type { ResolvedTreeNode } from "@treety/core";

type NodeAttentionContext = "clearAttention" | "needsAttention" | "mixedAttention" | "empty";

export function getNodeAttentionContext(treeNode: ResolvedTreeNode): NodeAttentionContext {
  if (treeNode.kind === "terminal") {
    return treeNode.needsAttention ? "needsAttention" : "clearAttention";
  }

  let attentionContext: NodeAttentionContext = "empty";

  for (const childTreeNode of treeNode.children) {
    const childAttentionContext = getNodeAttentionContext(childTreeNode);

    if (childAttentionContext === "empty") continue;
    if (childAttentionContext === "mixedAttention") return "mixedAttention";
    if (attentionContext !== "empty" && attentionContext !== childAttentionContext) return "mixedAttention";

    attentionContext = childAttentionContext;
  }

  return attentionContext;
}
