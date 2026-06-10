import type { OrbitServer, OrbitSocket } from "@/server/socket/types";
import { getPtyBackend } from "@/server/pty/ptyBackend";
import { commandInterceptor } from "@/server/pty/interceptor";
import { sessionManager } from "@/server/session/sessionManager";
import { compressIfNeeded, DeltaBatcher } from "@/server/ssh/deltaStream";
import { tokenTracker } from "@/server/observability/tokenTracker";
import { agentRunLedger } from "@/server/agentRuns/agentRunLedger";
import type {
  SessionInfo,
  SessionNotification,
  SessionContext,
} from "@/lib/types";

const RAW_IO_CAPTURE_ENV_KEYS = [
  "ORBIT_AGENT_RUN_LEDGER_RAW_IO",
  "ORBIT_CAPTURE_RAW_TERMINAL_IO",
] as const;
const LEDGER_PREVIEW_LIMIT = 512;
const LEDGER_RAW_LIMIT = 8192;
const OUTPUT_LEDGER_FLUSH_MS = 750;
const OUTPUT_LEDGER_FLUSH_CHARS = 4096;
const INTERACTIVE_OUTPUT_FLUSH_MS = 4;

type TerminalIoDirection = "input" | "output";

interface TerminalIoPayload {
  direction: TerminalIoDirection;
  rawCaptured: boolean;
  byteLength: number;
  charLength: number;
  lineCount: number;
  preview: string;
  previewTruncated: boolean;
  redacted: boolean;
  data?: string;
  dataTruncated?: boolean;
}

function isRawIoCaptureEnabled(): boolean {
  return RAW_IO_CAPTURE_ENV_KEYS.some((key) => {
    const value = process.env[key];
    return value === "1" || value?.toLowerCase() === "true";
  });
}

function stripAnsi(value: string): string {
  return value
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

function redactTerminalPreview(value: string): {
  value: string;
  redacted: boolean;
} {
  const withoutAnsi = stripAnsi(value);
  const redacted = withoutAnsi
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED]")
    .replace(
      /((?:api[_-]?key|token|secret|password|passwd)\s*[:=]\s*)([^\s'";]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "[REDACTED]");
  return { value: redacted, redacted: redacted !== withoutAnsi };
}

function cap(
  value: string,
  limit: number,
): { value: string; truncated: boolean } {
  if (value.length <= limit) return { value, truncated: false };
  return { value: value.slice(0, limit), truncated: true };
}

function createTerminalIoPayload(
  direction: TerminalIoDirection,
  data: string,
): TerminalIoPayload {
  const rawCaptured = isRawIoCaptureEnabled();
  const redactedPreview = redactTerminalPreview(data);
  const preview = cap(redactedPreview.value, LEDGER_PREVIEW_LIMIT);
  const payload: TerminalIoPayload = {
    direction,
    rawCaptured,
    byteLength: Buffer.byteLength(data),
    charLength: data.length,
    lineCount: data.length === 0 ? 0 : data.split(/\r\n|\r|\n/).length,
    preview: preview.value,
    previewTruncated: preview.truncated,
    redacted: redactedPreview.redacted,
  };

  if (rawCaptured) {
    const raw = cap(data, LEDGER_RAW_LIMIT);
    payload.data = raw.value;
    payload.dataTruncated = raw.truncated;
  }

  return payload;
}

function removeLastCodePoint(value: string): string {
  const chars = Array.from(value);
  chars.pop();
  return chars.join("");
}

function removeLastWord(value: string): string {
  return value.replace(/\s*\S+\s*$/, "");
}

function findAnsiSequenceEnd(data: string, startIndex: number): number {
  if (data[startIndex] !== "\x1b") return startIndex;

  const second = data[startIndex + 1];
  if (second === "[") {
    for (let i = startIndex + 2; i < data.length; i += 1) {
      const code = data.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) return i;
    }
    return data.length - 1;
  }

  if (second === "O") {
    return Math.min(startIndex + 2, data.length - 1);
  }

  return Math.min(startIndex + 1, data.length - 1);
}

const lastNotifyTimeMap = new Map<string, number>();
const MIN_NOTIFY_INTERVAL_MS = 1000; // Max 1 notification per second per session

function rateLimitNotify(sessionId: string, emitCb: () => void) {
  const now = Date.now();
  const lastTime = lastNotifyTimeMap.get(sessionId) ?? 0;
  if (now - lastTime >= MIN_NOTIFY_INTERVAL_MS) {
    lastNotifyTimeMap.set(sessionId, now);
    emitCb();
  }
}

function extractOscEvents(
  sessionId: string,
  data: string,
  socket: OrbitSocket,
): string {
  let cleaned = data;

  // All regex created per-call to avoid shared lastIndex state across sessions
  const oscNotifyRe = /\x1b\]777;notify;([^;]*);([^\x07]*)\x07/g;
  const oscCwdRe = /\x1b\]7;file:\/\/[^/]*([^\x07]*)\x07/g;
  const oscThemeColorRe =
    /\x1b\](?:4|10|11|12)(?:(?!\x07|\x1b\\)[\s\S])*(?:\x07|\x1b\\)/g;

  // Extract notifications
  let match: RegExpExecArray | null;
  while ((match = oscNotifyRe.exec(data)) !== null) {
    const notification: SessionNotification = {
      sessionId,
      title: match[1] || "Notification",
      body: match[2] || "",
      timestamp: new Date().toISOString(),
    };
    rateLimitNotify(sessionId, () => {
      socket.emit("session-notify", notification);
    });
  }
  cleaned = cleaned.replace(oscNotifyRe, "");

  // Extract cwd
  while ((match = oscCwdRe.exec(data)) !== null) {
    const ctx: SessionContext = {
      sessionId,
      cwd: decodeURIComponent(match[1]),
    };
    socket.emit("session-context", ctx);
  }
  cleaned = cleaned.replace(oscCwdRe, "");
  cleaned = cleaned.replace(oscThemeColorRe, "");

  // Agent Teams pattern detection (non-destructive, no g flag needed)
  if (/\[Agent Teams?\]\s*(?:teammate|agent)\s+\S+\s+is idle/i.test(data)) {
    rateLimitNotify(sessionId, () => {
      socket.emit("session-notify", {
        sessionId,
        title: "Agent Idle",
        body: "A teammate has finished and is waiting for work",
        timestamp: new Date().toISOString(),
      });
    });
  }
  if (/\[Agent Teams?\]\s*(?:task|work)\s+completed/i.test(data)) {
    rateLimitNotify(sessionId, () => {
      socket.emit("session-notify", {
        sessionId,
        title: "Task Completed",
        body: "An agent task has been completed",
        timestamp: new Date().toISOString(),
      });
    });
  }
  if (
    /\[Agent Teams?\]\s*(?:question|elicitation|waiting for input)/i.test(data)
  ) {
    rateLimitNotify(sessionId, () => {
      socket.emit("session-notify", {
        sessionId,
        title: "Agent Question",
        body: "An agent is waiting for your input",
        timestamp: new Date().toISOString(),
      });
    });
  }

  return cleaned;
}

export function registerTerminalHandlers(
  io: OrbitServer,
  socket: OrbitSocket,
): void {
  let unsubData: (() => void) | null = null;
  let unsubExit: (() => void) | null = null;
  let unsubReady: (() => void) | null = null;
  let batcher: DeltaBatcher | null = null;
  let sessionRoom: string | null = null;
  let outputLedgerBuffer = "";
  let outputLedgerFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const inputLedgerBuffers = new Map<string, string>();

  function clearOutputLedgerFlushTimer() {
    if (outputLedgerFlushTimer) {
      clearTimeout(outputLedgerFlushTimer);
      outputLedgerFlushTimer = null;
    }
  }

  function flushOutputLedger(sessionId: string) {
    clearOutputLedgerFlushTimer();
    if (!outputLedgerBuffer) return;

    const data = outputLedgerBuffer;
    outputLedgerBuffer = "";
    void agentRunLedger
      .appendEventBySession(
        sessionId,
        "terminal-output",
        createTerminalIoPayload("output", data),
        "pty",
      )
      .catch((err) => {
        console.error("[AgentRunLedger] failed to record output:", err);
      });
  }

  function queueOutputLedgerEvent(sessionId: string, data: string) {
    outputLedgerBuffer += data;

    if (outputLedgerBuffer.length >= OUTPUT_LEDGER_FLUSH_CHARS) {
      flushOutputLedger(sessionId);
      return;
    }

    if (!outputLedgerFlushTimer) {
      outputLedgerFlushTimer = setTimeout(() => {
        flushOutputLedger(sessionId);
      }, OUTPUT_LEDGER_FLUSH_MS);
    }
  }

  function appendInputLedgerEvent(sessionId: string, line: string) {
    if (!line) return;

    void agentRunLedger
      .appendEventBySession(
        sessionId,
        "terminal-input",
        createTerminalIoPayload("input", line),
        "socket",
      )
      .catch((err) => {
        console.error("[AgentRunLedger] failed to record input:", err);
      });

    void sessionManager.autoRenameFromInput(sessionId, line).catch((err) => {
      console.error("[SessionManager] failed to auto-rename from input:", err);
    });
  }

  function clearInputLedgerBuffer(sessionId: string) {
    inputLedgerBuffers.delete(sessionId);
  }

  function queueInputLedgerData(sessionId: string, data: string) {
    let buffer = inputLedgerBuffers.get(sessionId) ?? "";

    for (let i = 0; i < data.length; i += 1) {
      const ch = data[i];

      if (ch === "\r" || ch === "\n") {
        appendInputLedgerEvent(sessionId, buffer);
        buffer = "";
        if (ch === "\r" && data[i + 1] === "\n") {
          i += 1;
        }
        continue;
      }

      if (ch === "\x03" || ch === "\x04" || ch === "\x1a") {
        buffer = "";
        continue;
      }

      if (ch === "\x15") {
        buffer = "";
        continue;
      }

      if (ch === "\x17") {
        buffer = removeLastWord(buffer);
        continue;
      }

      if (ch === "\x7f" || ch === "\b") {
        buffer = removeLastCodePoint(buffer);
        continue;
      }

      if (ch === "\x1b") {
        i = findAnsiSequenceEnd(data, i);
        continue;
      }

      buffer += ch;
    }

    if (buffer) {
      inputLedgerBuffers.set(sessionId, buffer);
    } else {
      clearInputLedgerBuffer(sessionId);
    }
  }

  function detach() {
    if (sessionRoom) {
      socket.leave(sessionRoom);
      sessionRoom = null;
    }
    const attachedSessionId = socket.data.attachedSessionId;
    if (attachedSessionId) {
      flushOutputLedger(attachedSessionId);
      clearInputLedgerBuffer(attachedSessionId);
      lastNotifyTimeMap.delete(attachedSessionId);
    } else {
      clearOutputLedgerFlushTimer();
      outputLedgerBuffer = "";
    }
    batcher?.destroy();
    batcher = null;
    if (unsubReady) {
      unsubReady();
      unsubReady = null;
    }
    if (unsubData) {
      unsubData();
      unsubData = null;
    }
    if (unsubExit) {
      unsubExit();
      unsubExit = null;
    }
    socket.data.attachedSessionId = null;
  }

  socket.on("session-attach", async (sessionId, callback) => {
    if (socket.data.attachedSessionId === sessionId && unsubData) {
      callback({ ok: true });
      return;
    }

    detach();

    // Check all backends (local + remote)
    let backend = getPtyBackend(sessionId);

    if (!backend) {
      const running = await sessionManager.ensureSessionRunning(sessionId);
      if (!running) {
        const session = await sessionManager.getSession(sessionId);
        callback({
          ok: false,
          error: session?.lastContext ?? "Session not found or not running",
        });
        return;
      }
      backend = getPtyBackend(sessionId);
    }

    if (!backend) {
      callback({ ok: false, error: "Backend unavailable after session start" });
      return;
    }

    // Capture as const for inner functions
    const resolvedBackend = backend;

    socket.data.attachedSessionId = sessionId;
    sessionRoom = `session:${sessionId}`;
    await socket.join(sessionRoom);

    // Helper: start streaming scrollback + live data once ready
    function startStreaming() {
      const scrollback = resolvedBackend.getScrollback(sessionId);
      if (scrollback) {
        const lines = scrollback.split("\n");
        const limit = 500;
        const start = Math.max(0, lines.length - limit);
        const initialPayload = lines.slice(start).join("\n");

        socket.emit("scrollback-info", {
          sessionId,
          totalLines: lines.length,
          hasMore: start > 0,
        });

        void compressIfNeeded(initialPayload)
          .then((result) => {
            if (result.compressed) {
              socket.emit("terminal-data-compressed", result.payload as Buffer);
            } else {
              socket.emit("terminal-data", result.payload as string);
            }
          })
          .catch((err) => {
            console.error("[terminal] scrollback compression failed:", err);
            socket.emit("terminal-data", initialPayload);
          });
      }

      batcher = new DeltaBatcher((payload, compressed) => {
        if (compressed) {
          socket.emit("terminal-data-compressed", payload as Buffer);
        } else {
          socket.emit("terminal-data", payload as string);
        }
      }, INTERACTIVE_OUTPUT_FLUSH_MS);

      unsubData = resolvedBackend.onData(sessionId, (data) => {
        const cleaned = extractOscEvents(sessionId, data, socket);
        void tokenTracker.processOutput(sessionId, cleaned);
        if (cleaned) {
          queueOutputLedgerEvent(sessionId, cleaned);
          batcher?.push(cleaned);
        }
      });

      socket.emit("session-ready", sessionId);
      void agentRunLedger
        .appendEventBySession(sessionId, "session-ready", {}, "socket")
        .catch((err) => {
          console.error(
            "[AgentRunLedger] failed to record session-ready:",
            err,
          );
        });
    }

    unsubExit = resolvedBackend.onExit(sessionId, async (exitCode) => {
      const preview = resolvedBackend.getScreenPreview(sessionId);
      socket.emit("session-exit", sessionId, exitCode);
      void agentRunLedger
        .appendEventBySession(sessionId, "session-exit", { exitCode }, "socket")
        .then(async (event) => {
          if (event) {
            const run = await agentRunLedger.ensureRunForSession(sessionId);
            if (run)
              await agentRunLedger.updateRun(run.id, { status: "completed" });
          }
        })
        .catch((err) => {
          console.error("[AgentRunLedger] failed to record session-exit:", err);
        });
      const session = await sessionManager.getSession(sessionId);
      if (session) {
        const sessionUpdate: SessionInfo = {
          ...session,
          status: "terminated",
          lastContext: preview || session.lastContext,
        };
        sessionManager.queueSessionUpdate(sessionUpdate);
      }
      detach();
    });

    // Gate streaming on backend ready state
    if (resolvedBackend.isReady(sessionId)) {
      startStreaming();
    } else {
      unsubReady = resolvedBackend.onReady(sessionId, () => {
        unsubReady = null;
        startStreaming();
      });
    }

    callback({ ok: true });
  });

  socket.on("terminal-data", async (data) => {
    const sid = socket.data.attachedSessionId;
    if (!sid) return;

    const backend = getPtyBackend(sid);
    if (!backend) return;

    let forwarded: boolean;
    try {
      forwarded = await commandInterceptor.intercept(
        sid,
        data,
        (approval) =>
          io.to(`session:${sid}`).emit("interceptor-pending", approval),
        (warning) => io.to(`session:${sid}`).emit("interceptor-warn", warning),
      );
    } catch (err) {
      console.error(
        "[terminal-data] interceptor error, forwarding anyway:",
        err,
      );
      forwarded = true;
    }

    if (forwarded) {
      backend.write(sid, data);
      sessionManager.bufferActivity(sid);
      queueInputLedgerData(sid, data);
    } else {
      clearInputLedgerBuffer(sid);
    }
  });

  socket.on("terminal-broadcast-data", async ({ sessionIds, data }) => {
    if (!sessionIds || !Array.isArray(sessionIds) || sessionIds.length === 0) return;

    for (const sid of sessionIds) {
      const backend = getPtyBackend(sid);
      if (!backend) continue;

      let forwarded: boolean;
      try {
        forwarded = await commandInterceptor.intercept(
          sid,
          data,
          (approval) =>
            io.to(`session:${sid}`).emit("interceptor-pending", approval),
          (warning) => io.to(`session:${sid}`).emit("interceptor-warn", warning),
        );
      } catch (err) {
        console.error(
          `[terminal-broadcast-data] interceptor error for session ${sid}, forwarding anyway:`,
          err,
        );
        forwarded = true;
      }

      if (forwarded) {
        backend.write(sid, data);
        sessionManager.bufferActivity(sid);
        queueInputLedgerData(sid, data);
      } else {
        clearInputLedgerBuffer(sid);
      }
    }
  });

  socket.on("terminal-resize", ({ cols, rows }) => {
    const sid = socket.data.attachedSessionId;
    if (sid) {
      const backend = getPtyBackend(sid);
      if (backend) backend.resize(sid, cols, rows);
    }
  });

  socket.on("request-scrollback", (data, callback) => {
    const { sessionId, offset } = data;
    const reqLimit = data.limit ?? 500;
    const backend = getPtyBackend(sessionId);
    if (!backend) {
      callback({ ok: false, error: "Backend not found", chunk: "", hasMore: false });
      return;
    }
    const scrollback = backend.getScrollback(sessionId);
    const lines = scrollback ? scrollback.split("\n") : [];
    
    const end = lines.length - offset;
    if (end <= 0) {
      callback({ ok: true, chunk: "", hasMore: false });
      return;
    }
    const start = Math.max(0, end - reqLimit);
    const chunk = lines.slice(start, end).join("\n");
    callback({
      ok: true,
      chunk,
      hasMore: start > 0,
    });
  });

  socket.on("session-detach", () => {
    const sid = socket.data.attachedSessionId;
    if (sid) {
      commandInterceptor.cancelPendingApprovals(sid);
      commandInterceptor.clearBuffer(sid);
    }
    detach();
  });

  socket.on("session-list", async (projectId, callback) => {
    const sessions = await sessionManager.listSessions(projectId ?? undefined);
    callback(
      sessions.map((session) => {
        const backend = getPtyBackend(session.id);
        if (!backend) {
          return session;
        }

        const preview = backend.getScreenPreview(session.id);
        return {
          ...session,
          lastContext: preview || session.lastContext,
        };
      }),
    );
  });

  socket.on("dashboard-join", () => {
    void socket.join("dashboard");
  });

  socket.on("disconnect", () => {
    console.log(`[Socket] disconnected: ${socket.id}`);
    detach();
  });
}
