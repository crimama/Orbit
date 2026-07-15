import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { agentRunLedger as AgentRunLedger } from "../../src/server/agentRuns/agentRunLedger";

let databaseDirectory: string;
let prisma: PrismaClient;
let ledger: typeof AgentRunLedger;

before(async () => {
  databaseDirectory = await mkdtemp(join(tmpdir(), "orbit-ledger-test-"));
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
    data: {
      name,
      type: "LOCAL",
      path: `/tmp/${name}`,
    },
  });
}

test("run events retain per-run order and support cursor replay", async () => {
  const project = await createProject("ledger-order");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });

  const first = await ledger.appendEvent(
    run.id,
    "run-created",
    { phase: "created" },
    "test",
  );
  const second = await ledger.appendEvent(
    run.id,
    "session-ready",
    { phase: "ready" },
    "test",
  );

  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.deepEqual(
    (await ledger.listEvents(run.id)).map((event) => event.seq),
    [1, 2],
  );
  assert.deepEqual(
    (await ledger.listEvents(run.id, { after: first.cursor })).map(
      (event) => event.seq,
    ),
    [2],
  );
});

test("global run events retain cross-run order and replay after a cursor", async () => {
  const project = await createProject("ledger-global-order");
  const firstRun = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });
  const secondRun = await ledger.createRun({
    projectId: project.id,
    agentType: "claude-code",
  });

  const first = await ledger.appendEvent(
    firstRun.id,
    "run-created",
    { order: 1 },
    "test",
  );
  const second = await ledger.appendEvent(
    secondRun.id,
    "run-created",
    { order: 2 },
    "test",
  );
  const third = await ledger.appendEvent(
    firstRun.id,
    "session-ready",
    { order: 3 },
    "test",
  );

  assert.ok(first.globalSeq < second.globalSeq);
  assert.ok(second.globalSeq < third.globalSeq);
  assert.deepEqual(
    (await ledger.listGlobalEvents({ projectId: project.id })).map(
      (event) => event.runId,
    ),
    [firstRun.id, secondRun.id, firstRun.id],
  );
  assert.deepEqual(
    (await ledger.listGlobalEvents({ after: first.globalCursor })).map(
      (event) => event.globalSeq,
    ),
    [second.globalSeq, third.globalSeq],
  );
});

test("global replay backfills events created before global cursors existed", async () => {
  const project = await createProject("ledger-global-backfill");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });
  const legacy = await prisma.agentRunEvent.create({
    data: {
      runId: run.id,
      seq: 1,
      cursor: `${run.id}:1`,
      type: "system",
      payload: "{}",
    },
  });

  const events = await ledger.listGlobalEvents({ projectId: project.id });

  assert.deepEqual(
    events.map(({ id }) => id),
    [legacy.id],
  );
  assert.ok(events[0]!.globalSeq > 0);
});

test("run creation rejects a session from a different project", async () => {
  const firstProject = await createProject("first-project");
  const secondProject = await createProject("second-project");
  const session = await prisma.agentSession.create({
    data: {
      projectId: firstProject.id,
      agentType: "codex",
      sessionRef: "session-ref",
    },
  });

  await assert.rejects(
    ledger.createRun({
      projectId: secondProject.id,
      sessionId: session.id,
      agentType: "codex",
    }),
    /Session does not belong to project/,
  );
});

test("a completed run records its terminal timestamp", async () => {
  const project = await createProject("ledger-complete");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "claude-code",
  });

  const completed = await ledger.updateRun(run.id, { status: "completed" });

  assert.equal(completed.status, "completed");
  assert.notEqual(completed.endedAt, null);
});

test("a failed run raises one durable attention item", async () => {
  const project = await createProject("ledger-failed-attention");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
    title: "Broken run",
  });

  await ledger.updateRun(run.id, {
    status: "failed",
    metadata: { reason: "exit-code", exitCode: 1 },
  });

  const item = await prisma.attentionItem.findFirst({
    where: { runId: run.id },
  });
  assert.equal(item?.kind, "run-failed");
  assert.equal(item?.status, "open");
  assert.equal(item?.severity, "error");
});

test("ensuring a session run is idempotent and keeps session ownership", async () => {
  const project = await createProject("ledger-session");
  const session = await prisma.agentSession.create({
    data: {
      projectId: project.id,
      agentType: "opencode",
      sessionRef: "resume-ref",
      name: "Session run",
    },
  });

  const first = await ledger.ensureRunForSession(session.id);
  const second = await ledger.ensureRunForSession(session.id);

  assert.notEqual(first, null);
  assert.equal(second?.id, first?.id);
  assert.equal(first?.projectId, project.id);
  assert.equal(first?.sessionId, session.id);
  assert.deepEqual(first?.metadata, { createdFrom: "session" });
});

test("run listing filters by project and status", async () => {
  const firstProject = await createProject("ledger-list-first");
  const secondProject = await createProject("ledger-list-second");
  const completed = await ledger.createRun({
    projectId: firstProject.id,
    agentType: "codex",
    metadata: { attempt: 1 },
  });
  await ledger.updateRun(completed.id, { status: "completed" });
  await ledger.createRun({
    projectId: firstProject.id,
    agentType: "codex",
  });
  await ledger.createRun({
    projectId: secondProject.id,
    agentType: "codex",
  });

  const runs = await ledger.listRuns({
    projectId: firstProject.id,
    status: "completed",
  });

  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.id, completed.id);
  assert.deepEqual(runs[0]?.metadata, { attempt: 1 });
});

test("run updates reject unknown lifecycle states", async () => {
  const project = await createProject("ledger-invalid-state");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });

  await assert.rejects(
    ledger.updateRun(run.id, { status: "unknown" as never }),
    /Invalid run status/,
  );
});

test("task runs are linked, numbered, and snapshot their execution context", async () => {
  const project = await createProject("ledger-task-runs");
  const task = await prisma.agentTask.create({
    data: {
      projectId: project.id,
      title: "Implement lifecycle",
    },
  });

  const first = await ledger.createRun({
    projectId: project.id,
    taskId: task.id,
    agentType: "codex",
  });
  const second = await ledger.createRun({
    projectId: project.id,
    taskId: task.id,
    agentType: "claude-code",
  });

  assert.equal(first.taskId, task.id);
  assert.equal(first.attempt, 1);
  assert.equal(second.attempt, 2);
  assert.deepEqual(first.contextSnapshot, {
    kind: "local",
    path: project.path,
    sshConfigId: null,
    dockerContainer: null,
  });
  assert.equal(
    (await prisma.agentTask.findUnique({ where: { id: task.id } }))?.status,
    "in_progress",
  );
});

test("run creation rejects a task from a different project", async () => {
  const firstProject = await createProject("task-first-project");
  const secondProject = await createProject("task-second-project");
  const task = await prisma.agentTask.create({
    data: {
      projectId: firstProject.id,
      title: "Wrong project",
    },
  });

  await assert.rejects(
    ledger.createRun({
      projectId: secondProject.id,
      taskId: task.id,
      agentType: "codex",
    }),
    /Task does not belong to project/,
  );
});

test("terminal runs cannot be reopened", async () => {
  const project = await createProject("ledger-terminal-transition");
  const run = await ledger.createRun({
    projectId: project.id,
    agentType: "codex",
  });
  await ledger.updateRun(run.id, { status: "completed" });

  await assert.rejects(
    ledger.updateRun(run.id, { status: "running" }),
    /Invalid run status transition: completed -> running/,
  );
});

test("a successful task run completes its task", async () => {
  const project = await createProject("ledger-task-complete");
  const task = await prisma.agentTask.create({
    data: {
      projectId: project.id,
      title: "Complete from run",
    },
  });
  const run = await ledger.createRun({
    projectId: project.id,
    taskId: task.id,
    agentType: "codex",
  });

  await ledger.updateRun(run.id, { status: "completed" });

  assert.equal(
    (await prisma.agentTask.findUnique({ where: { id: task.id } }))?.status,
    "done",
  );
});

test("completed tasks reject new runs until explicitly reopened", async () => {
  const project = await createProject("ledger-done-task");
  const task = await prisma.agentTask.create({
    data: {
      projectId: project.id,
      title: "Already complete",
      status: "done",
    },
  });

  await assert.rejects(
    ledger.createRun({
      projectId: project.id,
      taskId: task.id,
      agentType: "codex",
    }),
    /Completed tasks cannot start a new run/,
  );
});
