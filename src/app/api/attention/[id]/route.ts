import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { attentionManager } from "@/server/attention/attentionManager";
import type { AttentionStatus } from "@/lib/types";

const PATCHABLE_STATUSES = new Set<AttentionStatus>([
  "open",
  "acknowledged",
  "resolved",
]);

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  if (!params.id.trim()) return badRequest("Attention item id is required");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("Invalid JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("Request body must be a JSON object");
  }
  const status = (body as Record<string, unknown>).status;
  if (
    typeof status !== "string" ||
    !PATCHABLE_STATUSES.has(status as AttentionStatus)
  ) {
    return badRequest("status must be open, acknowledged, or resolved");
  }

  try {
    const item = await attentionManager.updateStatus(
      params.id,
      status as AttentionStatus,
    );
    return NextResponse.json({ data: item });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2025"
    ) {
      return NextResponse.json(
        { error: "Attention item not found" },
        { status: 404 },
      );
    }
    throw error;
  }
}
