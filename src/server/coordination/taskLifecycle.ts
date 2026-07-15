import type { AgentTaskStatus } from "@/lib/types";

const TASK_TRANSITIONS: Record<
  AgentTaskStatus,
  ReadonlySet<AgentTaskStatus>
> = {
  pending: new Set<AgentTaskStatus>(["in_progress", "blocked"]),
  in_progress: new Set<AgentTaskStatus>(["done", "blocked"]),
  blocked: new Set<AgentTaskStatus>(["pending", "in_progress"]),
  done: new Set<AgentTaskStatus>(),
};

export function assertTaskStatusTransition(
  current: AgentTaskStatus,
  next: AgentTaskStatus,
): void {
  if (current === next) return;
  if (TASK_TRANSITIONS[current].has(next)) return;
  throw new Error(`Invalid task status transition: ${current} -> ${next}`);
}
