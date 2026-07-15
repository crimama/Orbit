export type SplitDirection = "horizontal" | "vertical";

export type WorkspacePanel = {
  id: string;
  activeTabId: string | null;
};

export type WorkspaceLayoutNode =
  | {
      type: "leaf";
      panel: WorkspacePanel;
    }
  | {
      type: "split";
      id: string;
      direction: SplitDirection;
      ratio: number;
      first: WorkspaceLayoutNode;
      second: WorkspaceLayoutNode;
    };

export function createLeaf(panel: WorkspacePanel): WorkspaceLayoutNode {
  return { type: "leaf", panel };
}

export function collectPanels(node: WorkspaceLayoutNode): WorkspacePanel[] {
  if (node.type === "leaf") return [node.panel];
  return [...collectPanels(node.first), ...collectPanels(node.second)];
}

export function findFirstPanelId(node: WorkspaceLayoutNode): string {
  if (node.type === "leaf") return node.panel.id;
  return findFirstPanelId(node.first);
}

export function mapPanel(
  node: WorkspaceLayoutNode,
  panelId: string,
  updater: (panel: WorkspacePanel) => WorkspacePanel,
): WorkspaceLayoutNode {
  if (node.type === "leaf") {
    return node.panel.id === panelId
      ? { ...node, panel: updater(node.panel) }
      : node;
  }

  return {
    ...node,
    first: mapPanel(node.first, panelId, updater),
    second: mapPanel(node.second, panelId, updater),
  };
}

export function mapPanels(
  node: WorkspaceLayoutNode,
  updater: (panel: WorkspacePanel) => WorkspacePanel,
): WorkspaceLayoutNode {
  if (node.type === "leaf") {
    return { ...node, panel: updater(node.panel) };
  }
  return {
    ...node,
    first: mapPanels(node.first, updater),
    second: mapPanels(node.second, updater),
  };
}

export function removePanel(
  node: WorkspaceLayoutNode,
  panelId: string,
): { node: WorkspaceLayoutNode; removed: boolean; focusPanelId: string } {
  if (node.type === "leaf") {
    return { node, removed: false, focusPanelId: node.panel.id };
  }

  if (node.first.type === "leaf" && node.first.panel.id === panelId) {
    return {
      node: node.second,
      removed: true,
      focusPanelId: findFirstPanelId(node.second),
    };
  }
  if (node.second.type === "leaf" && node.second.panel.id === panelId) {
    return {
      node: node.first,
      removed: true,
      focusPanelId: findFirstPanelId(node.first),
    };
  }

  const firstResult = removePanel(node.first, panelId);
  if (firstResult.removed) {
    return {
      node: { ...node, first: firstResult.node },
      removed: true,
      focusPanelId: firstResult.focusPanelId,
    };
  }
  const secondResult = removePanel(node.second, panelId);
  if (secondResult.removed) {
    return {
      node: { ...node, second: secondResult.node },
      removed: true,
      focusPanelId: secondResult.focusPanelId,
    };
  }
  return { node, removed: false, focusPanelId: findFirstPanelId(node) };
}

export function splitPanel(
  node: WorkspaceLayoutNode,
  panelId: string,
  newPanel: WorkspacePanel,
  splitId: string,
  direction: SplitDirection,
): WorkspaceLayoutNode {
  if (node.type === "leaf") {
    if (node.panel.id !== panelId) return node;
    return {
      type: "split",
      id: splitId,
      direction,
      ratio: 0.5,
      first: node,
      second: createLeaf(newPanel),
    };
  }
  return {
    ...node,
    first: splitPanel(node.first, panelId, newPanel, splitId, direction),
    second: splitPanel(node.second, panelId, newPanel, splitId, direction),
  };
}

export function mapSplit(
  node: WorkspaceLayoutNode,
  splitId: string,
  updater: (
    split: Extract<WorkspaceLayoutNode, { type: "split" }>,
  ) => Extract<WorkspaceLayoutNode, { type: "split" }>,
): WorkspaceLayoutNode {
  if (node.type === "leaf") return node;
  const next = node.id === splitId ? updater(node) : node;
  return {
    ...next,
    first: mapSplit(next.first, splitId, updater),
    second: mapSplit(next.second, splitId, updater),
  };
}
