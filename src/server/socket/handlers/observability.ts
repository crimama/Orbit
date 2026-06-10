import type { OrbitServer, OrbitSocket } from "@/server/socket/types";
import { startEventExtraction } from "@/server/observability/eventExtractor";
import { sessionMetricsManager } from "@/server/observability/sessionMetrics";
import { auditLogger } from "@/server/audit/auditLogger";
import { OBS_METRICS_BROADCAST_INTERVAL_MS } from "@/lib/constants";
import type { SessionEventType, AuditEventType } from "@/lib/types";

const AUDIT_EVENT_MAP: Partial<Record<SessionEventType, AuditEventType>> = {
  error: "session_event_error",
  tool_call: "session_event_tool",
  command_run: "session_event_command",
};

export function registerObservabilityHandlers(
  io: OrbitServer,
  socket: OrbitSocket,
): void {
  let cleanupExtraction: (() => void) | null = null;
  let broadcastTimer: ReturnType<typeof setInterval> | null = null;
  let currentExtractionMode: "errors" | "full" | "none" = "none";

  function stopExtraction() {
    if (cleanupExtraction) {
      cleanupExtraction();
      cleanupExtraction = null;
    }
    if (broadcastTimer) {
      clearInterval(broadcastTimer);
      broadcastTimer = null;
    }
    currentExtractionMode = "none";
  }

  function startMetrics(sessionId: string, mode: "errors" | "full") {
    if (cleanupExtraction && currentExtractionMode === mode) return;

    if (cleanupExtraction) {
      cleanupExtraction();
      cleanupExtraction = null;
    }

    currentExtractionMode = mode;

    cleanupExtraction = startEventExtraction(
      sessionId,
      (event) => {
        const snapshot = sessionMetricsManager.record(event);
        if (mode === "full") {
          io.to(`metrics:${sessionId}`).emit("session-event", event);
          io.to(`metrics:${sessionId}`).emit("session-metrics", snapshot);
        }
        if (event.type === "error") {
          io.to(`session:${sessionId}`).emit("session-event", event);
        }

        const auditType = AUDIT_EVENT_MAP[event.type];
        if (auditType) {
          void auditLogger.log({
            eventType: auditType,
            action: event.summary.slice(0, 120),
            sessionId,
          });
        }
      },
      { onlyErrors: mode === "errors" }
    );

    if (mode === "full") {
      if (broadcastTimer) clearInterval(broadcastTimer);
      broadcastTimer = setInterval(() => {
        const snapshot = sessionMetricsManager.getSnapshot(sessionId);
        io.to(`metrics:${sessionId}`).emit("session-metrics", snapshot);
      }, OBS_METRICS_BROADCAST_INTERVAL_MS);
    } else {
      if (broadcastTimer) {
        clearInterval(broadcastTimer);
        broadcastTimer = null;
      }
    }
  }

  socket.on("metrics-subscribe", async (sessionId, callback) => {
    const prev = socket.data.subscribedMetricsSessionId;
    if (prev) {
      socket.leave(`metrics:${prev}`);
      stopExtraction();
    }

    socket.data.subscribedMetricsSessionId = sessionId;
    await socket.join(`metrics:${sessionId}`);

    startMetrics(sessionId, "full");

    const snapshot = sessionMetricsManager.getSnapshot(sessionId);
    callback(snapshot);
  });

  socket.on("metrics-unsubscribe", (sessionId) => {
    socket.leave(`metrics:${sessionId}`);
    if (socket.data.subscribedMetricsSessionId === sessionId) {
      socket.data.subscribedMetricsSessionId = null;
    }
    if (socket.data.attachedSessionId === sessionId) {
      startMetrics(sessionId, "errors");
    } else {
      stopExtraction();
    }
  });

  socket.on("session-attach", () => {
    process.nextTick(() => {
      const sessionId = socket.data.attachedSessionId;
      const metricsSessionId = socket.data.subscribedMetricsSessionId;
      if (sessionId) {
        if (metricsSessionId === sessionId) {
          startMetrics(sessionId, "full");
        } else {
          startMetrics(sessionId, "errors");
        }
      }
    });
  });

  socket.on("session-detach", () => {
    stopExtraction();
  });

  socket.on("disconnect", () => {
    stopExtraction();
    socket.data.subscribedMetricsSessionId = null;
  });
}
