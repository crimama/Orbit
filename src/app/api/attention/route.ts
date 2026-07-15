import { NextResponse } from "next/server";
import { attentionManager } from "@/server/attention/attentionManager";
import type { AttentionStatus } from "@/lib/types";

const ATTENTION_STATUSES = new Set<AttentionStatus>([
  "open",
  "acknowledged",
  "resolved",
]);

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawStatus = searchParams.get("status");
  if (rawStatus && !ATTENTION_STATUSES.has(rawStatus as AttentionStatus)) {
    return badRequest("status must be open, acknowledged, or resolved");
  }
  const rawLimit = searchParams.get("limit");
  const limit = rawLimit ? Number(rawLimit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    return badRequest("limit must be a positive integer");
  }

  const items = await attentionManager.list({
    projectId: searchParams.get("projectId") ?? undefined,
    sessionId: searchParams.get("sessionId") ?? undefined,
    runId: searchParams.get("runId") ?? undefined,
    status: (rawStatus as AttentionStatus | null) ?? undefined,
    limit,
  });
  return NextResponse.json({ data: items });
}
