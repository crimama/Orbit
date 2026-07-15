import assert from "node:assert/strict";
import test from "node:test";
import {
  assertRunStatusTransition,
  isTerminalRunStatus,
  runStatusFromExitCode,
} from "../../src/server/agentRuns/runLifecycle";

test("running runs can move to every terminal state", () => {
  for (const terminal of ["completed", "failed", "cancelled"] as const) {
    assert.doesNotThrow(() => assertRunStatusTransition("running", terminal));
  }
});

test("process exit codes map to completed or failed runs", () => {
  assert.equal(runStatusFromExitCode(0), "completed");
  assert.equal(runStatusFromExitCode(1), "failed");
  assert.equal(runStatusFromExitCode(137), "failed");
});

test("repeating the same run state is idempotent", () => {
  assert.doesNotThrow(() =>
    assertRunStatusTransition("completed", "completed"),
  );
});

test("terminal runs cannot return to running or change terminal outcome", () => {
  assert.throws(
    () => assertRunStatusTransition("completed", "running"),
    /Invalid run status transition: completed -> running/,
  );
  assert.throws(
    () => assertRunStatusTransition("failed", "cancelled"),
    /Invalid run status transition: failed -> cancelled/,
  );
});

test("terminal state classification is exhaustive", () => {
  assert.equal(isTerminalRunStatus("running"), false);
  assert.equal(isTerminalRunStatus("completed"), true);
  assert.equal(isTerminalRunStatus("failed"), true);
  assert.equal(isTerminalRunStatus("cancelled"), true);
});
