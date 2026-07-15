import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { attentionManager as AttentionManager } from "../../src/server/attention/attentionManager";

let databaseDirectory: string;
let prisma: PrismaClient;
let manager: typeof AttentionManager;

before(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "orbit-attention-test-"));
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
  ({ attentionManager: manager } =
    await import("../../src/server/attention/attentionManager"));
});

after(async () => {
  await prisma.$disconnect();
  await rm(databaseDirectory, { recursive: true, force: true });
});

beforeEach(async () => {
  await prisma.attentionItem.deleteMany();
  await prisma.agentRun.deleteMany();
  await prisma.agentSession.deleteMany();
  await prisma.project.deleteMany();
});

async function createProject(name: string) {
  return prisma.project.create({
    data: { name, type: "LOCAL", path: `/tmp/${name}` },
  });
}

test("raising the same attention source refreshes one durable item", async () => {
  const project = await createProject("attention-dedupe");

  const first = await manager.raise({
    projectId: project.id,
    sourceType: "agent-run",
    sourceId: "run-1",
    kind: "run-failed",
    severity: "error",
    title: "Run failed",
    body: "First failure",
  });
  const refreshed = await manager.raise({
    projectId: project.id,
    sourceType: "agent-run",
    sourceId: "run-1",
    kind: "run-failed",
    severity: "error",
    title: "Run failed again",
    body: "Latest failure",
  });

  assert.equal(refreshed.id, first.id);
  assert.equal(refreshed.status, "open");
  assert.equal(refreshed.body, "Latest failure");
  assert.equal((await manager.list({ projectId: project.id })).length, 1);
});

test("attention items move through acknowledged and resolved states", async () => {
  const project = await createProject("attention-lifecycle");
  const item = await manager.raise({
    projectId: project.id,
    sourceType: "approval",
    sourceId: "approval-1",
    kind: "approval-required",
    severity: "warning",
    title: "Approval required",
  });

  const acknowledged = await manager.updateStatus(item.id, "acknowledged");
  const resolved = await manager.updateStatus(item.id, "resolved");

  assert.equal(acknowledged.status, "acknowledged");
  assert.equal(acknowledged.resolvedAt, null);
  assert.equal(resolved.status, "resolved");
  assert.notEqual(resolved.resolvedAt, null);
  assert.equal((await manager.list({ status: "open" })).length, 0);
  assert.equal((await manager.list({ status: "resolved" })).length, 1);
});

test("resolved attention can be reopened when the source recurs", async () => {
  const project = await createProject("attention-reopen");
  const item = await manager.raise({
    projectId: project.id,
    sourceType: "session",
    sourceId: "session-1",
    kind: "session-exit",
    severity: "warning",
    title: "Session exited",
  });
  await manager.updateStatus(item.id, "resolved");

  const reopened = await manager.raise({
    projectId: project.id,
    sourceType: "session",
    sourceId: "session-1",
    kind: "session-exit",
    severity: "warning",
    title: "Session exited again",
  });

  assert.equal(reopened.status, "open");
  assert.equal(reopened.resolvedAt, null);
});

test("attention can be resolved by its external source identity", async () => {
  const project = await createProject("attention-source-resolution");
  const item = await manager.raise({
    projectId: project.id,
    sourceType: "approval",
    sourceId: "approval-source",
    kind: "approval-required",
    severity: "warning",
    title: "Approval required",
  });

  const resolved = await manager.resolveSource(
    "approval",
    "approval-source",
    "approval-required",
  );

  assert.equal(resolved?.id, item.id);
  assert.equal(resolved?.status, "resolved");
  assert.equal(
    await manager.resolveSource("approval", "missing", "approval-required"),
    null,
  );
});
