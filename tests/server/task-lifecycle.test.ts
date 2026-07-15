import assert from "node:assert/strict";
import test from "node:test";
import { assertTaskStatusTransition } from "../../src/server/coordination/taskLifecycle";

test("pending tasks can start or become blocked", () => {
  assert.doesNotThrow(() =>
    assertTaskStatusTransition("pending", "in_progress"),
  );
  assert.doesNotThrow(() => assertTaskStatusTransition("pending", "blocked"));
});

test("active tasks can complete or become blocked", () => {
  assert.doesNotThrow(() => assertTaskStatusTransition("in_progress", "done"));
  assert.doesNotThrow(() =>
    assertTaskStatusTransition("in_progress", "blocked"),
  );
});

test("blocked tasks can be retried but completed tasks are terminal", () => {
  assert.doesNotThrow(() =>
    assertTaskStatusTransition("blocked", "in_progress"),
  );
  assert.throws(
    () => assertTaskStatusTransition("done", "in_progress"),
    /Invalid task status transition: done -> in_progress/,
  );
});

test("repeating the same task state is idempotent", () => {
  assert.doesNotThrow(() => assertTaskStatusTransition("done", "done"));
});
