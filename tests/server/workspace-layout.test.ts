import assert from "node:assert/strict";
import test from "node:test";
import {
  collectPanels,
  createLeaf,
  mapPanel,
  mapSplit,
  removePanel,
  splitPanel,
  type WorkspaceLayoutNode,
} from "../../src/lib/workspaceLayout";

test("splitting a panel preserves the source and focuses a new leaf", () => {
  const initial = createLeaf({ id: "panel-1", activeTabId: "session:a" });
  const split = splitPanel(
    initial,
    "panel-1",
    { id: "panel-2", activeTabId: "session:b" },
    "split-1",
    "horizontal",
  );

  assert.deepEqual(collectPanels(split), [
    { id: "panel-1", activeTabId: "session:a" },
    { id: "panel-2", activeTabId: "session:b" },
  ]);
  assert.equal(split.type, "split");
  if (split.type === "split") {
    assert.equal(split.direction, "horizontal");
    assert.equal(split.ratio, 0.5);
  }
});

test("removing a nested panel collapses its empty split", () => {
  const nested: WorkspaceLayoutNode = {
    type: "split",
    id: "root",
    direction: "vertical",
    ratio: 0.5,
    first: createLeaf({ id: "panel-1", activeTabId: "session:a" }),
    second: {
      type: "split",
      id: "nested",
      direction: "horizontal",
      ratio: 0.5,
      first: createLeaf({ id: "panel-2", activeTabId: "session:b" }),
      second: createLeaf({ id: "panel-3", activeTabId: "session:c" }),
    },
  };

  const result = removePanel(nested, "panel-2");

  assert.equal(result.removed, true);
  assert.equal(result.focusPanelId, "panel-3");
  assert.deepEqual(
    collectPanels(result.node).map(({ id }) => id),
    ["panel-1", "panel-3"],
  );
});

test("panel and split updates only change their target", () => {
  const initial = splitPanel(
    createLeaf({ id: "panel-1", activeTabId: "session:a" }),
    "panel-1",
    { id: "panel-2", activeTabId: "session:b" },
    "split-1",
    "vertical",
  );
  const withActiveTab = mapPanel(initial, "panel-2", (panel) => ({
    ...panel,
    activeTabId: "session:c",
  }));
  const resized = mapSplit(withActiveTab, "split-1", (split) => ({
    ...split,
    ratio: 0.7,
  }));

  assert.deepEqual(collectPanels(resized), [
    { id: "panel-1", activeTabId: "session:a" },
    { id: "panel-2", activeTabId: "session:c" },
  ]);
  assert.equal(resized.type === "split" ? resized.ratio : null, 0.7);
});
