import { NextResponse } from "next/server";
import { agentRunLedger } from "@/server/agentRuns/agentRunLedger";
import type { AgentRunEventType } from "@/lib/types";

const EVENT_TYPES = new Set<AgentRunEventType>([
  "run-created",
  "run-updated",
  "terminal-input",
  "terminal-output",
  "session-ready",
  "session-exit",
  "system",
]);

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function parseLimit(value: string | null): number | undefined | NextResponse {
  if (!value) return undefined;
  const limit = Number(value);
  return Number.isInteger(limit) && limit > 0
    ? limit
    : badRequest("limit must be a positive integer");
}

function parseAfter(value: string | null): string | undefined | NextResponse {
  if (!value) return undefined;
  const seq = Number(value.includes(":") ? value.split(":").pop() : value);
  return Number.isInteger(seq) && seq >= 0
    ? value
    : badRequest("after must be a valid global event cursor");
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const limit = parseLimit(searchParams.get("limit"));
  if (limit instanceof NextResponse) return limit;
  const after = parseAfter(searchParams.get("after"));
  if (after instanceof NextResponse) return after;
  const rawType = searchParams.get("type");
  if (rawType && !EVENT_TYPES.has(rawType as AgentRunEventType)) {
    return badRequest("type is not a supported agent run event type");
  }

  const events = await agentRunLedger.listGlobalEvents({
    after,
    limit,
    projectId: searchParams.get("projectId") ?? undefined,
    sessionId: searchParams.get("sessionId") ?? undefined,
    type: (rawType as AgentRunEventType | null) ?? undefined,
  });
  return NextResponse.json({
    data: {
      events,
      nextCursor: events.at(-1)?.globalCursor ?? after ?? null,
    },
  });
}
