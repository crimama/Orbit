import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";

let databaseDirectory: string;
let prisma: PrismaClient;
let ledger: typeof import("../../src/server/agentRuns/agentRunLedger").agentRunLedger;
let attention: typeof import("../../src/server/attention/attentionManager").attentionManager;
let getEvents: typeof import("../../src/app/api/events/route").GET;
let getAttention: typeof import("../../src/app/api/attention/route").GET;
let patchAttention: typeof import("../../src/app/api/attention/[id]/route").PATCH;

before(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "orbit-operator-api-test-"));
  process.env.DATABASE_URL = `file:${join(databaseDirectory, "orbit.db")}`;
  Object.assign(process.env, { NODE_ENV: "test" });

  execFileSync(
    join(process.cwd(), "node_modules", ".bin", "prisma"),
    ["db", "push", "--skip-generate"],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: "ignore",
    },
  );

  ({ prisma } = await import("../../src/lib/prisma"));
  ({ agentRunLedger: ledger } =
    await import("../../src/server/agentRuns/agentRunLedger"));
  ({ attentionManager: attention } =
    await import("../../src/server/attention/attentionManager"));
  ({ GET: getEvents } = await import("../../src/app/api/events/route"));
  ({ GET: getAttention } = await import("../../src/app/api/attention/route"));
  ({ PATCH: patchAttention } =
    await import("../../src/app/api/attention/[id]/route"));
});

after(async () => {
  await prisma.$disconnect();
  await rm(databaseDirectory, { recursive: true, force: true });
});

beforeEach(async () => {
  await prisma.attentionItem.deleteMany();
  await prisma.agentRunEvent.deleteMany();
  await prisma.eventSequence.deleteMany();
  await prisma.agentRun.deleteMany();
  await prisma.agentSession.deleteMany();
  await prisma.project.deleteMany();
});

async function createProject(name: string) {
  return prisma.project.create({
    data: { name, type: "LOCAL", path: `/tmp/${name}` },
  });
}

test("global events API returns a resumable cursor", async () => {
  const project = await createProject("events-api");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });
  const event = await ledger.appendEvent(run.id, "run-created", {}, "test");

  const response = await getEvents(
    new Request(`http://orbit.local/api/events?projectId=${project.id}`),
  );
  const body = (await response.json()) as {
    data: { events: Array<{ id: string }>; nextCursor: string | null };
  };

  assert.equal(response.status, 200);
  assert.deepEqual(
    body.data.events.map(({ id }) => id),
    [event.id],
  );
  assert.equal(body.data.nextCursor, event.globalCursor);
});

test("attention API filters and updates durable status", async () => {
  const project = await createProject("attention-api");
  const item = await attention.raise({
    projectId: project.id,
    sourceType: "approval",
    sourceId: "approval-api",
    kind: "approval-required",
    severity: "warning",
    title: "Approval required",
  });

  const listResponse = await getAttention(
    new Request(
      `http://orbit.local/api/attention?projectId=${project.id}&status=open`,
    ),
  );
  const listBody = (await listResponse.json()) as {
    data: Array<{ id: string }>;
  };
  assert.deepEqual(
    listBody.data.map(({ id }) => id),
    [item.id],
  );

  const patchResponse = await patchAttention(
    new Request(`http://orbit.local/api/attention/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    }),
    { params: { id: item.id } },
  );
  const patchBody = (await patchResponse.json()) as {
    data: { status: string; resolvedAt: string | null };
  };
  assert.equal(patchBody.data.status, "resolved");
  assert.notEqual(patchBody.data.resolvedAt, null);
});
