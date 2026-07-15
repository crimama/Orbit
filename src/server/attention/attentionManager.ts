import { prisma } from "@/lib/prisma";
import type {
  AttentionItemInfo,
  AttentionStatus,
  ListAttentionOptions,
  PendingApproval,
  RaiseAttentionRequest,
} from "@/lib/types";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const ATTENTION_STATUSES = new Set<AttentionStatus>([
  "open",
  "acknowledged",
  "resolved",
]);

function parseMetadata(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function clampLimit(value: number | undefined): number {
  if (!Number.isFinite(value ?? NaN)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(value!), 1), MAX_LIMIT);
}

function toAttentionInfo(row: {
  id: string;
  projectId: string;
  sessionId: string | null;
  runId: string | null;
  sourceType: string;
  sourceId: string;
  kind: string;
  severity: string;
  status: string;
  title: string;
  body: string | null;
  metadata: string;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): AttentionItemInfo {
  return {
    ...row,
    severity: row.severity as AttentionItemInfo["severity"],
    status: row.status as AttentionItemInfo["status"],
    metadata: parseMetadata(row.metadata),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

class AttentionManager {
  async raiseForApproval(
    approval: PendingApproval,
  ): Promise<AttentionItemInfo | null> {
    const session = await prisma.agentSession.findUnique({
      where: { id: approval.sessionId },
      select: { projectId: true },
    });
    if (!session) return null;
    return this.raise({
      projectId: session.projectId,
      sessionId: approval.sessionId,
      sourceType: "approval",
      sourceId: approval.id,
      kind: "approval-required",
      severity: "warning",
      title: "Command approval required",
      body: approval.command,
      metadata: {
        ruleId: approval.matchedRule.id,
        rule: approval.matchedRule.description,
      },
    });
  }

  async raise(req: RaiseAttentionRequest): Promise<AttentionItemInfo> {
    const sourceType = req.sourceType.trim();
    const sourceId = req.sourceId.trim();
    const kind = req.kind.trim();
    const title = req.title.trim();
    if (!sourceType || !sourceId || !kind || !title) {
      throw new Error("Attention source, kind, and title are required");
    }

    const project = await prisma.project.findUnique({
      where: { id: req.projectId },
      select: { id: true },
    });
    if (!project) throw new Error(`Project not found: ${req.projectId}`);

    if (req.sessionId) {
      const session = await prisma.agentSession.findUnique({
        where: { id: req.sessionId },
        select: { projectId: true },
      });
      if (!session || session.projectId !== req.projectId) {
        throw new Error("Session does not belong to project");
      }
    }
    if (req.runId) {
      const run = await prisma.agentRun.findUnique({
        where: { id: req.runId },
        select: { projectId: true },
      });
      if (!run || run.projectId !== req.projectId) {
        throw new Error("Run does not belong to project");
      }
    }

    const row = await prisma.attentionItem.upsert({
      where: { sourceType_sourceId_kind: { sourceType, sourceId, kind } },
      create: {
        projectId: req.projectId,
        sessionId: req.sessionId ?? null,
        runId: req.runId ?? null,
        sourceType,
        sourceId,
        kind,
        severity: req.severity ?? "info",
        title,
        body: req.body?.trim() || null,
        metadata: JSON.stringify(req.metadata ?? {}),
      },
      update: {
        projectId: req.projectId,
        sessionId: req.sessionId ?? null,
        runId: req.runId ?? null,
        severity: req.severity ?? "info",
        status: "open",
        title,
        body: req.body?.trim() || null,
        metadata: JSON.stringify(req.metadata ?? {}),
        resolvedAt: null,
      },
    });
    return toAttentionInfo(row);
  }

  async list(options: ListAttentionOptions = {}): Promise<AttentionItemInfo[]> {
    const rows = await prisma.attentionItem.findMany({
      where: {
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.runId ? { runId: options.runId } : {}),
        ...(options.status ? { status: options.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: clampLimit(options.limit),
    });
    return rows.map(toAttentionInfo);
  }

  async updateStatus(
    id: string,
    status: AttentionStatus,
  ): Promise<AttentionItemInfo> {
    if (!ATTENTION_STATUSES.has(status)) {
      throw new Error("Invalid attention status");
    }
    const row = await prisma.attentionItem.update({
      where: { id },
      data: {
        status,
        resolvedAt: status === "resolved" ? new Date() : null,
      },
    });
    return toAttentionInfo(row);
  }

  async resolveSource(
    sourceType: string,
    sourceId: string,
    kind: string,
  ): Promise<AttentionItemInfo | null> {
    const existing = await prisma.attentionItem.findUnique({
      where: {
        sourceType_sourceId_kind: { sourceType, sourceId, kind },
      },
      select: { id: true },
    });
    return existing ? this.updateStatus(existing.id, "resolved") : null;
  }
}

export const attentionManager = new AttentionManager();
