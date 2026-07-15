import type { PtyBackend } from "@/server/pty/ptyBackend";
import {
  ptyManager,
  type CreateOptions as LocalCreateOptions,
} from "@/server/pty/ptyManager";
import {
  remotePtyManager,
  type RemoteCreateOptions,
} from "@/server/ssh/remotePty";
import { sshManager } from "@/server/ssh/sshManager";

export type SessionRuntimeKind = "local" | "remote";

interface LocalRuntimeBackend extends PtyBackend {
  create(sessionId: string, options?: LocalCreateOptions): unknown;
}

interface RemoteRuntimeBackend extends PtyBackend {
  create(sessionId: string, options: RemoteCreateOptions): Promise<unknown>;
}

interface RemoteConnectionGateway {
  getStatus(configId: string): { state: string };
  connect(configId: string): Promise<unknown>;
}

export class SessionRuntimeRegistry {
  constructor(
    private readonly local: LocalRuntimeBackend,
    private readonly remote: RemoteRuntimeBackend,
    private readonly remoteConnections: RemoteConnectionGateway,
  ) {}

  has(sessionId: string): boolean {
    return this.local.has(sessionId) || this.remote.has(sessionId);
  }

  kindFor(sessionId: string): SessionRuntimeKind | null {
    if (this.local.has(sessionId)) return "local";
    if (this.remote.has(sessionId)) return "remote";
    return null;
  }

  getBackend(kind: SessionRuntimeKind): PtyBackend {
    return kind === "local" ? this.local : this.remote;
  }

  getBackendForSession(sessionId: string): PtyBackend | null {
    const kind = this.kindFor(sessionId);
    return kind ? this.getBackend(kind) : null;
  }

  createLocal(sessionId: string, options: LocalCreateOptions): void {
    this.local.create(sessionId, options);
  }

  async createRemote(
    sessionId: string,
    options: RemoteCreateOptions,
  ): Promise<void> {
    if (
      this.remoteConnections.getStatus(options.sshConfigId).state !==
      "connected"
    ) {
      await this.remoteConnections.connect(options.sshConfigId);
    }
    await this.remote.create(sessionId, options);
  }

  write(sessionId: string, data: string): boolean {
    const backend = this.getBackendForSession(sessionId);
    if (!backend) return false;
    backend.write(sessionId, data);
    return true;
  }

  destroy(sessionId: string): boolean {
    const backend = this.getBackendForSession(sessionId);
    if (!backend) return false;
    backend.destroy(sessionId);
    return true;
  }

  onData(sessionId: string, callback: (data: string) => void): () => void {
    const backend = this.getBackendForSession(sessionId);
    if (!backend) throw new Error(`No runtime session: ${sessionId}`);
    return backend.onData(sessionId, callback);
  }

  getIdleSessions(
    maxIdleMs: number,
  ): Array<{ id: string; kind: SessionRuntimeKind }> {
    return [
      ...this.local
        .getIdleSessions(maxIdleMs)
        .map(({ id }) => ({ id, kind: "local" as const })),
      ...this.remote
        .getIdleSessions(maxIdleMs)
        .map(({ id }) => ({ id, kind: "remote" as const })),
    ];
  }
}

export const sessionRuntimeRegistry = new SessionRuntimeRegistry(
  ptyManager,
  remotePtyManager,
  sshManager,
);
