import type { AgentRunStatus } from "@/lib/types";

const TERMINAL_RUN_STATUSES = new Set<AgentRunStatus>([
  "completed",
  "failed",
  "cancelled",
]);

export function isTerminalRunStatus(status: AgentRunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export function runStatusFromExitCode(exitCode: number): AgentRunStatus {
  return exitCode === 0 ? "completed" : "failed";
}

export function assertRunStatusTransition(
  current: AgentRunStatus,
  next: AgentRunStatus,
): void {
  if (current === next) return;
  if (current === "running" && isTerminalRunStatus(next)) return;
  throw new Error(`Invalid run status transition: ${current} -> ${next}`);
}
