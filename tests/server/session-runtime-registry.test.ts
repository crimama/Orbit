import assert from "node:assert/strict";
import test from "node:test";
import type { PtyBackend } from "../../src/server/pty/ptyBackend";
import { SessionRuntimeRegistry } from "../../src/server/runtime/sessionRuntimeRegistry";

class FakeBackend implements PtyBackend {
  readonly sessions = new Set<string>();
  readonly writes: Array<{ id: string; data: string }> = [];
  readonly destroyed: string[] = [];

  has(id: string) {
    return this.sessions.has(id);
  }
  write(id: string, data: string) {
    this.writes.push({ id, data });
  }
  resize() {}
  getScrollback() {
    return "";
  }
  getScreenPreview() {
    return "";
  }
  onData() {
    return () => {};
  }
  onExit() {
    return () => {};
  }
  destroy(id: string) {
    this.destroyed.push(id);
    this.sessions.delete(id);
  }
  getIdleSessions() {
    return [];
  }
  isReady() {
    return true;
  }
  onReady(_id: string, callback: () => void) {
    callback();
    return () => {};
  }
}

class FakeLocalBackend extends FakeBackend {
  create(id: string) {
    this.sessions.add(id);
  }
}

class FakeRemoteBackend extends FakeBackend {
  async create(id: string) {
    this.sessions.add(id);
  }
}

test("runtime registry routes input and teardown to the owning backend", () => {
  const local = new FakeLocalBackend();
  const remote = new FakeRemoteBackend();
  local.sessions.add("local-session");
  remote.sessions.add("remote-session");
  const registry = new SessionRuntimeRegistry(local, remote, {
    getStatus: () => ({ state: "connected" }),
    connect: async () => {},
  });

  registry.write("local-session", "local input");
  registry.write("remote-session", "remote input");
  registry.destroy("remote-session");

  assert.deepEqual(local.writes, [
    { id: "local-session", data: "local input" },
  ]);
  assert.deepEqual(remote.writes, [
    { id: "remote-session", data: "remote input" },
  ]);
  assert.deepEqual(remote.destroyed, ["remote-session"]);
});

test("remote runtime creation connects SSH before opening the PTY", async () => {
  const calls: string[] = [];
  const local = new FakeLocalBackend();
  const remote = new FakeRemoteBackend();
  remote.create = async (id: string) => {
    calls.push("create");
    remote.sessions.add(id);
  };
  const registry = new SessionRuntimeRegistry(local, remote, {
    getStatus: () => ({ state: "disconnected" }),
    connect: async () => {
      calls.push("connect");
    },
  });

  await registry.createRemote("remote-session", {
    sshConfigId: "ssh-config",
  });

  assert.deepEqual(calls, ["connect", "create"]);
  assert.equal(registry.kindFor("remote-session"), "remote");
});

test("missing runtime sessions do not accept writes", () => {
  const registry = new SessionRuntimeRegistry(
    new FakeLocalBackend(),
    new FakeRemoteBackend(),
    {
      getStatus: () => ({ state: "connected" }),
      connect: async () => {},
    },
  );

  assert.equal(registry.write("missing", "input"), false);
  assert.equal(registry.kindFor("missing"), null);
});
