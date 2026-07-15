import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  AgentRunEventInfo,
  AgentRunEventType,
  AgentRunInfo,
  AgentRunStatus,
  CreateAgentRunRequest,
  ExecutionContextSnapshot,
  ListAgentRunEventsOptions,
  ListGlobalAgentRunEventsOptions,
  ListAgentRunsOptions,
  UpdateAgentRunRequest,
} from "@/lib/types";
import {
  assertRunStatusTransition,
  isTerminalRunStatus,
} from "@/server/agentRuns/runLifecycle";

const DEFAULT_EVENT_LIMIT = 100;
const MAX_EVENT_LIMIT = 500;
const DEFAULT_RUN_LIMIT = 50;
const MAX_RUN_LIMIT = 200;
const RUN_STATUSES = new Set<AgentRunStatus>([
  "running",
  "completed",
  "failed",
  "cancelled",
]);
const APPEND_EVENT_MAX_ATTEMPTS = 5;
const SQLITE_BUSY_RETRY_MS = 10;
const GLOBAL_EVENT_SEQUENCE_ID = "agent-run-events";

function isKnownPrismaError(
  err: unknown,
): err is Prisma.PrismaClientKnownRequestError {
  return err instanceof Prisma.PrismaClientKnownRequestError;
}

function isUniqueConstraintError(err: unknown): boolean {
  return isKnownPrismaError(err) && err.code === "P2002";
}

function isRetryableTransactionError(err: unknown): boolean {
  if (isKnownPrismaError(err)) {
    return err.code === "P2002" || err.code === "P2034";
  }

  if (err instanceof Error) {
    return /database is locked|SQLITE_BUSY/i.test(err.message);
  }

  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringifyMetadata(value: unknown): string {
  return JSON.stringify(parseJsonObject(value));
}

function parseContextSnapshot(value: unknown): ExecutionContextSnapshot {
  const parsed = parseJsonObject(value);
  return {
    kind:
      parsed.kind === "ssh" ||
      parsed.kind === "docker" ||
      parsed.kind === "git-worktree"
        ? parsed.kind
        : "local",
    path: typeof parsed.path === "string" ? parsed.path : "",
    sshConfigId:
      typeof parsed.sshConfigId === "string" ? parsed.sshConfigId : null,
    dockerContainer:
      typeof parsed.dockerContainer === "string"
        ? parsed.dockerContainer
        : null,
    ...(typeof parsed.worktreePath === "string"
      ? { worktreePath: parsed.worktreePath }
      : {}),
    ...(typeof parsed.branch === "string" ? { branch: parsed.branch } : {}),
  };
}

function defaultContextSnapshot(project: {
  type: string;
  path: string;
  sshConfigId: string | null;
  dockerContainer: string | null;
}): ExecutionContextSnapshot {
  const kind =
    project.type === "SSH"
      ? "ssh"
      : project.type === "DOCKER"
        ? "docker"
        : "local";
  return {
    kind,
    path: project.path,
    sshConfigId: project.sshConfigId,
    dockerContainer: project.dockerContainer,
  };
}

function clampLimit(value: number | undefined, fallback: number, max: number) {
  if (!Number.isFinite(value ?? NaN)) return fallback;
  return Math.min(Math.max(Math.trunc(value!), 1), max);
}

function toRunInfo(row: {
  id: string;
  projectId: string;
  sessionId: string | null;
  taskId: string | null;
  runRef: string;
  agentType: string;
  title: string | null;
  status: string;
  attempt: number;
  contextSnapshot: string;
  metadata: string;
  startedAt: Date;
  endedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { events: number };
}): AgentRunInfo {
  return {
    id: row.id,
    projectId: row.projectId,
    sessionId: row.sessionId,
    taskId: row.taskId,
    runRef: row.runRef,
    agentType: row.agentType,
    title: row.title,
    status: row.status as AgentRunInfo["status"],
    attempt: row.attempt,
    contextSnapshot: parseContextSnapshot(row.contextSnapshot),
    metadata: parseJsonObject(row.metadata),
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    eventCount: row._count?.events ?? 0,
  };
}

function toEventInfo(row: {
  id: string;
  runId: string;
  seq: number;
  globalSeq: number | null;
  cursor: string;
  type: string;
  source: string | null;
  payload: string;
  createdAt: Date;
}): AgentRunEventInfo {
  return {
    id: row.id,
    runId: row.runId,
    seq: row.seq,
    cursor: row.cursor,
    globalSeq: row.globalSeq ?? 0,
    globalCursor: `global:${row.globalSeq ?? 0}`,
    type: row.type as AgentRunEventType,
    source: row.source,
    payload: parseJsonObject(row.payload),
    createdAt: row.createdAt.toISOString(),
  };
}

function seqFromCursor(cursor: string | undefined): number | undefined {
  if (!cursor) return undefined;
  const raw = cursor.includes(":") ? cursor.split(":").pop() : cursor;
  const seq = Number(raw);
  return Number.isInteger(seq) && seq >= 0 ? seq : undefined;
}

class AgentRunLedger {
  private appendQueues = new Map<string, Promise<unknown>>();

  async createRun(req: CreateAgentRunRequest): Promise<AgentRunInfo> {
    const project = await prisma.project.findUnique({
      where: { id: req.projectId },
      select: {
        id: true,
        type: true,
        path: true,
        sshConfigId: true,
        dockerContainer: true,
      },
    });
    if (!project) throw new Error(`Project not found: ${req.projectId}`);

    if (req.sessionId) {
      const session = await prisma.agentSession.findUnique({
        where: { id: req.sessionId },
        select: { id: true, projectId: true },
      });
      if (!session) throw new Error(`Session not found: ${req.sessionId}`);
      if (session.projectId !== req.projectId) {
        throw new Error("Session does not belong to project");
      }
    }

    const row = await prisma.$transaction(async (tx) => {
      if (req.taskId) {
        const task = await tx.agentTask.findUnique({
          where: { id: req.taskId },
          select: { id: true, projectId: true, status: true },
        });
        if (!task) throw new Error(`Task not found: ${req.taskId}`);
        if (task.projectId !== req.projectId) {
          throw new Error("Task does not belong to project");
        }
        if (task.status === "done") {
          throw new Error("Completed tasks cannot start a new run");
        }
        if (task.status !== "in_progress") {
          await tx.agentTask.update({
            where: { id: task.id },
            data: { status: "in_progress" },
          });
        }
      }
      const latestAttempt = req.taskId
        ? await tx.agentRun.aggregate({
            where: { taskId: req.taskId },
            _max: { attempt: true },
          })
        : null;
      const attempt = (latestAttempt?._max.attempt ?? 0) + 1;
      return tx.agentRun.create({
        data: {
          projectId: req.projectId,
          sessionId: req.sessionId ?? null,
          taskId: req.taskId ?? null,
          runRef: req.runRef?.trim() || crypto.randomUUID(),
          agentType: req.agentType.trim(),
          title: req.title?.trim() || null,
          attempt,
          contextSnapshot: JSON.stringify(
            req.contextSnapshot ?? defaultContextSnapshot(project),
          ),
          metadata: stringifyMetadata(req.metadata),
        },
        include: { _count: { select: { events: true } } },
      });
    });
    return toRunInfo(row);
  }

  async ensureRunForSession(sessionId: string): Promise<AgentRunInfo | null> {
    const existing = await prisma.agentRun.findFirst({
      where: { sessionId },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { events: true } } },
    });
    if (existing) return toRunInfo(existing);

    const session = await prisma.agentSession.findUnique({
      where: { id: sessionId },
      select: { id: true, projectId: true, agentType: true, name: true },
    });
    if (!session) return null;

    try {
      const row = await prisma.agentRun.create({
        data: {
          projectId: session.projectId,
          sessionId: session.id,
          runRef: session.id,
          agentType: session.agentType,
          title: session.name,
          metadata: stringifyMetadata({ createdFrom: "session" }),
        },
        include: { _count: { select: { events: true } } },
      });
      return toRunInfo(row);
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;

      const row = await prisma.agentRun.findFirst({
        where: { runRef: session.id, sessionId: session.id },
        orderBy: { createdAt: "desc" },
        include: { _count: { select: { events: true } } },
      });
      if (row) return toRunInfo(row);
      throw err;
    }
  }

  async listRuns(options: ListAgentRunsOptions = {}): Promise<AgentRunInfo[]> {
    const rows = await prisma.agentRun.findMany({
      where: {
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.taskId ? { taskId: options.taskId } : {}),
        ...(options.status ? { status: options.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: clampLimit(options.limit, DEFAULT_RUN_LIMIT, MAX_RUN_LIMIT),
      include: { _count: { select: { events: true } } },
    });
    return rows.map(toRunInfo);
  }

  async getRun(id: string): Promise<AgentRunInfo | null> {
    const row = await prisma.agentRun.findUnique({
      where: { id },
      include: { _count: { select: { events: true } } },
    });
    return row ? toRunInfo(row) : null;
  }

  async updateRun(
    id: string,
    req: UpdateAgentRunRequest,
  ): Promise<AgentRunInfo> {
    if (req.status && !RUN_STATUSES.has(req.status)) {
      throw new Error("Invalid run status");
    }

    const row = await prisma.$transaction(async (tx) => {
      const existing = await tx.agentRun.findUnique({ where: { id } });
      if (!existing) throw new Error(`Run not found: ${id}`);
      if (req.status) {
        assertRunStatusTransition(
          existing.status as AgentRunStatus,
          req.status,
        );
      }
      const updated = await tx.agentRun.update({
        where: { id },
        data: {
          ...(req.title !== undefined
            ? { title: req.title?.trim() || null }
            : {}),
          ...(req.metadata !== undefined
            ? { metadata: stringifyMetadata(req.metadata) }
            : {}),
          ...(req.status
            ? {
                status: req.status,
                endedAt: isTerminalRunStatus(req.status)
                  ? (existing.endedAt ?? new Date())
                  : null,
              }
            : {}),
        },
        include: { _count: { select: { events: true } } },
      });
      if (req.status === "completed" && existing.taskId) {
        await tx.agentTask.update({
          where: { id: existing.taskId },
          data: { status: "done" },
        });
      }
      if (req.status === "failed") {
        const sourceType = "agent-run";
        const kind = "run-failed";
        await tx.attentionItem.upsert({
          where: {
            sourceType_sourceId_kind: {
              sourceType,
              sourceId: existing.id,
              kind,
            },
          },
          create: {
            projectId: existing.projectId,
            sessionId: existing.sessionId,
            runId: existing.id,
            sourceType,
            sourceId: existing.id,
            kind,
            severity: "error",
            title: updated.title ?? `${updated.agentType} run failed`,
            body: "The agent process exited without completing successfully.",
            metadata: updated.metadata,
          },
          update: {
            severity: "error",
            status: "open",
            title: updated.title ?? `${updated.agentType} run failed`,
            body: "The agent process exited without completing successfully.",
            metadata: updated.metadata,
            resolvedAt: null,
          },
        });
      }
      return updated;
    });
    return toRunInfo(row);
  }

  async appendEventBySession(
    sessionId: string,
    type: AgentRunEventType,
    payload: unknown,
    source?: string,
  ): Promise<AgentRunEventInfo | null> {
    const run = await this.ensureRunForSession(sessionId);
    if (!run) return null;
    return this.appendEvent(run.id, type, payload, source);
  }

  async appendEvent(
    runId: string,
    type: AgentRunEventType,
    payload: unknown,
    source?: string,
  ): Promise<AgentRunEventInfo> {
    return this.enqueueRunAppend(runId, () =>
      this.appendEventWithRetry(runId, type, payload, source),
    );
  }

  private async enqueueRunAppend<T>(
    runId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const previous = this.appendQueues.get(runId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(work);
    this.appendQueues.set(runId, current);

    try {
      return await current;
    } finally {
      if (this.appendQueues.get(runId) === current) {
        this.appendQueues.delete(runId);
      }
    }
  }

  private async appendEventWithRetry(
    runId: string,
    type: AgentRunEventType,
    payload: unknown,
    source?: string,
  ): Promise<AgentRunEventInfo> {
    for (let attempt = 0; attempt < APPEND_EVENT_MAX_ATTEMPTS; attempt += 1) {
      try {
        const row = await prisma.$transaction(async (tx) => {
          const latest = await tx.agentRunEvent.findFirst({
            where: { runId },
            orderBy: { seq: "desc" },
            select: { seq: true },
          });
          const seq = (latest?.seq ?? 0) + 1;
          const globalSequence = await tx.eventSequence.upsert({
            where: { id: GLOBAL_EVENT_SEQUENCE_ID },
            create: { id: GLOBAL_EVENT_SEQUENCE_ID, value: 1 },
            update: { value: { increment: 1 } },
            select: { value: true },
          });
          const event = await tx.agentRunEvent.create({
            data: {
              runId,
              seq,
              globalSeq: globalSequence.value,
              cursor: `${runId}:${seq}`,
              type,
              source: source ?? null,
              payload: JSON.stringify(payload ?? null),
            },
          });
          await tx.agentRun.update({
            where: { id: runId },
            data: { updatedAt: new Date() },
          });
          return event;
        });
        return toEventInfo(row);
      } catch (err) {
        const shouldRetry =
          attempt < APPEND_EVENT_MAX_ATTEMPTS - 1 &&
          isRetryableTransactionError(err);
        if (!shouldRetry) throw err;
        await delay(SQLITE_BUSY_RETRY_MS * (attempt + 1));
      }
    }
    throw new Error("Failed to append run event");
  }

  async listEvents(
    runId: string,
    options: ListAgentRunEventsOptions = {},
  ): Promise<AgentRunEventInfo[]> {
    const afterSeq = seqFromCursor(options.after);
    const rows = await prisma.agentRunEvent.findMany({
      where: {
        runId,
        ...(afterSeq !== undefined ? { seq: { gt: afterSeq } } : {}),
        ...(options.type ? { type: options.type } : {}),
      },
      orderBy: { seq: "asc" },
      take: clampLimit(options.limit, DEFAULT_EVENT_LIMIT, MAX_EVENT_LIMIT),
    });
    return rows.map(toEventInfo);
  }

  async listGlobalEvents(
    options: ListGlobalAgentRunEventsOptions = {},
  ): Promise<AgentRunEventInfo[]> {
    await this.backfillGlobalEvents();
    const afterSeq = seqFromCursor(options.after);
    const rows = await prisma.agentRunEvent.findMany({
      where: {
        globalSeq: {
          not: null,
          ...(afterSeq !== undefined ? { gt: afterSeq } : {}),
        },
        ...(options.projectId || options.sessionId
          ? {
              run: {
                ...(options.projectId ? { projectId: options.projectId } : {}),
                ...(options.sessionId ? { sessionId: options.sessionId } : {}),
              },
            }
          : {}),
        ...(options.type ? { type: options.type } : {}),
      },
      orderBy: { globalSeq: "asc" },
      take: clampLimit(options.limit, DEFAULT_EVENT_LIMIT, MAX_EVENT_LIMIT),
    });
    return rows.map(toEventInfo);
  }

  async backfillGlobalEvents(): Promise<number> {
    return prisma.$transaction(async (tx) => {
      const legacyEvents = await tx.agentRunEvent.findMany({
        where: { globalSeq: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      if (legacyEvents.length === 0) return 0;

      const [sequence, maximum] = await Promise.all([
        tx.eventSequence.findUnique({
          where: { id: GLOBAL_EVENT_SEQUENCE_ID },
          select: { value: true },
        }),
        tx.agentRunEvent.aggregate({ _max: { globalSeq: true } }),
      ]);
      let nextSequence = Math.max(
        sequence?.value ?? 0,
        maximum._max.globalSeq ?? 0,
      );
      for (const event of legacyEvents) {
        nextSequence += 1;
        await tx.agentRunEvent.update({
          where: { id: event.id },
          data: { globalSeq: nextSequence },
        });
      }
      await tx.eventSequence.upsert({
        where: { id: GLOBAL_EVENT_SEQUENCE_ID },
        create: { id: GLOBAL_EVENT_SEQUENCE_ID, value: nextSequence },
        update: { value: nextSequence },
      });
      return legacyEvents.length;
    });
  }
}

export const agentRunLedger = new AgentRunLedger();
