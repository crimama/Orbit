"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  AgentRunEventInfo,
  AgentRunInfo,
  AuditLogInfo,
  SessionInfo,
  ApiResponse,
  ApiError,
} from "@/lib/types";

type AuditFilterValue =
  | "sessions"
  | "timeline"
  | "interceptor"
  | "session"
  | "agent_activity";

const FILTER_OPTIONS: Array<{ value: AuditFilterValue; label: string }> = [
  { value: "sessions", label: "Sessions" },
  { value: "timeline", label: "Timeline" },
  { value: "interceptor", label: "Permissions" },
  { value: "session", label: "Lifecycle" },
  { value: "agent_activity", label: "Agent Activity" },
];

const FILTER_EVENT_TYPES: Record<
  Exclude<AuditFilterValue, "sessions" | "timeline">,
  string[]
> = {
  interceptor: [
    "interceptor_approve",
    "interceptor_deny",
    "interceptor_pending",
  ],
  session: ["session_create", "session_terminate", "session_fork"],
  agent_activity: [
    "session_event_error",
    "session_event_tool",
    "session_event_command",
  ],
};

const EVENT_STYLES: Record<string, { dotClassName: string; symbol: string }> = {
  interceptor_approve: {
    dotClassName: "border-emerald-500/40 bg-emerald-500/20 text-emerald-300",
    symbol: "✓",
  },
  interceptor_deny: {
    dotClassName: "border-red-500/40 bg-red-500/20 text-red-300",
    symbol: "✕",
  },
  interceptor_pending: {
    dotClassName: "border-amber-500/40 bg-amber-500/20 text-amber-300",
    symbol: "?",
  },
  session_create: {
    dotClassName: "border-sky-500/40 bg-sky-500/20 text-sky-300",
    symbol: "▶",
  },
  session_terminate: {
    dotClassName: "border-neutral-600 bg-neutral-800 text-neutral-300",
    symbol: "■",
  },
  session_event_error: {
    dotClassName: "border-red-500/40 bg-red-500/20 text-red-300",
    symbol: "!",
  },
  session_event_tool: {
    dotClassName: "border-purple-500/40 bg-purple-500/20 text-purple-300",
    symbol: "⚡",
  },
  session_event_command: {
    dotClassName: "border-cyan-500/40 bg-cyan-500/20 text-cyan-300",
    symbol: "$",
  },
};

function formatTimeAgo(input: string): string {
  const createdAt = new Date(input);
  const diffSeconds = Math.round((createdAt.getTime() - Date.now()) / 1000);
  const absSeconds = Math.abs(diffSeconds);

  if (absSeconds < 5) return "just now";

  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 60 * 60 * 24 * 365],
    ["month", 60 * 60 * 24 * 30],
    ["week", 60 * 60 * 24 * 7],
    ["day", 60 * 60 * 24],
    ["hour", 60 * 60],
    ["minute", 60],
    ["second", 1],
  ];

  const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

  for (const [unit, secondsPerUnit] of units) {
    if (absSeconds >= secondsPerUnit || unit === "second") {
      return formatter.format(Math.round(diffSeconds / secondsPerUnit), unit);
    }
  }

  return "just now";
}

function getEventStyle(eventType: string) {
  return (
    EVENT_STYLES[eventType] ?? {
      dotClassName: "border-neutral-700 bg-neutral-800 text-neutral-300",
      symbol: "•",
    }
  );
}

function stripTerminalNoise(value: string): string {
  return value
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\].*?(?:\x07|\x1b\\)/g, "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" · ")
    .slice(0, 180);
}

function readPayloadPreview(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const preview = record.preview;
  if (typeof preview !== "string" || !preview.trim()) return null;
  return stripTerminalNoise(preview);
}

function summarizeRunEvent(event: AgentRunEventInfo | null): string {
  if (!event) return "No terminal signal yet";

  const preview = readPayloadPreview(event.payload);
  if (event.type === "terminal-input") {
    return preview ? `Input: ${preview}` : "Input sent";
  }
  if (event.type === "terminal-output") {
    return preview ? `Output: ${preview}` : "Terminal output received";
  }
  if (event.type === "session-ready") return "Terminal is ready";
  if (event.type === "session-exit") return "Session finished";
  if (event.type === "run-created") return "Session run started";
  return event.type;
}

function formatAgentType(agentType: string): string {
  if (agentType === "claude-code") return "Claude";
  if (agentType === "codex") return "Codex";
  if (agentType === "opencode") return "OpenCode";
  if (agentType === "terminal") return "Terminal";
  return agentType;
}

function sessionTitle(session: SessionInfo): string {
  return (
    session.name?.trim() || `${session.agentType} ${session.id.slice(0, 6)}`
  );
}

type SessionDerivedState = {
  label: "Working" | "Recent" | "Idle" | "Done" | "Stopped";
  tone: string;
  dot: string;
  description: string;
};

function deriveSessionState(
  session: SessionInfo,
  run: AgentRunInfo | null,
  latestEvent: AgentRunEventInfo | null,
): SessionDerivedState {
  if (session.status === "terminated") {
    return {
      label: run?.status === "completed" ? "Done" : "Stopped",
      tone: "border-neutral-700 bg-neutral-800/70 text-neutral-300",
      dot: "bg-neutral-500",
      description: "session ended",
    };
  }

  const timestamps = [
    new Date(session.updatedAt).getTime(),
    run ? new Date(run.updatedAt).getTime() : 0,
    latestEvent ? new Date(latestEvent.createdAt).getTime() : 0,
  ];
  const lastSignalAt = Math.max(...timestamps);
  const ageMs = Date.now() - lastSignalAt;

  if (run?.status === "failed") {
    return {
      label: "Stopped",
      tone: "border-red-500/40 bg-red-500/10 text-red-300",
      dot: "bg-red-400",
      description: "run failed",
    };
  }

  if (ageMs <= 45_000) {
    return {
      label: "Working",
      tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
      dot: "bg-emerald-400",
      description: "active signal",
    };
  }

  if (ageMs <= 5 * 60_000) {
    return {
      label: "Recent",
      tone: "border-cyan-500/40 bg-cyan-500/10 text-cyan-300",
      dot: "bg-cyan-400",
      description: "recent activity",
    };
  }

  return {
    label: "Idle",
    tone: "border-amber-500/40 bg-amber-500/10 text-amber-300",
    dot: "bg-amber-400",
    description: "waiting or quiet",
  };
}

interface AuditLogPanelProps {
  sessions?: SessionInfo[];
  onNavigateSession?: (sessionId: string) => void;
}

export default function AuditLogPanel({
  sessions = [],
  onNavigateSession,
}: AuditLogPanelProps) {
  const [logs, setLogs] = useState<AuditLogInfo[]>([]);
  const [runs, setRuns] = useState<AgentRunInfo[]>([]);
  const [runEventsByRunId, setRunEventsByRunId] = useState<
    Record<string, AgentRunEventInfo[]>
  >({});
  const [filter, setFilter] = useState<AuditFilterValue>("sessions");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (filter === "sessions") {
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function loadLogs() {
      setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams({ limit: "100" });

        const response = await fetch(`/api/audit?${params.toString()}`, {
          cache: "no-store",
        });
        const json = (await response.json()) as
          | ApiResponse<AuditLogInfo[]>
          | ApiError;

        if (cancelled) return;

        if (!response.ok || !("data" in json)) {
          setLogs([]);
          setError("error" in json ? json.error : "Failed to load audit logs");
          return;
        }

        setLogs(json.data as AuditLogInfo[]);
      } catch {
        if (!cancelled) {
          setLogs([]);
          setError("Failed to load audit logs");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadLogs();

    return () => {
      cancelled = true;
    };
  }, [filter]);

  useEffect(() => {
    if (sessions.length === 0) {
      setRuns([]);
      setRunEventsByRunId({});
      return;
    }

    let cancelled = false;

    async function loadRunTelemetry() {
      try {
        const response = await fetch("/api/agent-runs?limit=80", {
          cache: "no-store",
        });
        const json = (await response.json()) as
          | ApiResponse<AgentRunInfo[]>
          | ApiError;
        if (cancelled || !response.ok || !("data" in json)) return;

        setRuns(json.data);

        const sessionIds = new Set(sessions.map((session) => session.id));
        const latestRuns = json.data
          .filter((run) => run.sessionId && sessionIds.has(run.sessionId))
          .slice(0, 10);

        const entries = await Promise.all(
          latestRuns.map(async (run) => {
            const eventsResponse = await fetch(
              `/api/agent-runs/${encodeURIComponent(run.id)}/events?limit=6`,
              { cache: "no-store" },
            );
            const eventsJson = (await eventsResponse.json()) as
              | ApiResponse<{ run: AgentRunInfo; events: AgentRunEventInfo[] }>
              | ApiError;
            if (!eventsResponse.ok || !("data" in eventsJson)) {
              return [run.id, []] as const;
            }
            return [run.id, eventsJson.data.events] as const;
          }),
        );

        if (!cancelled) {
          setRunEventsByRunId(Object.fromEntries(entries));
        }
      } catch {
        if (!cancelled) {
          setRunEventsByRunId({});
        }
      }
    }

    void loadRunTelemetry();
    const interval = window.setInterval(loadRunTelemetry, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [sessions]);

  const activeSessions = useMemo(
    () =>
      sessions
        .filter((session) => session.status === "active")
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        ),
    [sessions],
  );

  const recentEndedSessions = useMemo(
    () =>
      sessions
        .filter((session) => session.status !== "active")
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        )
        .slice(0, 4),
    [sessions],
  );

  const latestRunBySessionId = useMemo(() => {
    const map = new Map<string, AgentRunInfo>();
    for (const run of runs) {
      if (!run.sessionId) continue;
      const current = map.get(run.sessionId);
      if (
        !current ||
        new Date(run.updatedAt).getTime() >
          new Date(current.updatedAt).getTime()
      ) {
        map.set(run.sessionId, run);
      }
    }
    return map;
  }, [runs]);

  const filtered =
    filter === "timeline" || filter === "sessions"
      ? logs
      : logs.filter((l) => FILTER_EVENT_TYPES[filter]?.includes(l.eventType));

  const showSessionBoard = filter === "sessions";
  const showAuditEvents = filter !== "sessions";
  const isEmpty = !showSessionBoard && !loading && filtered.length === 0;

  return (
    <section className="rounded-lg border border-neutral-800 bg-neutral-900/60 text-neutral-100">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-800/80 px-3 py-2">
        <div>
          <div className="text-xs font-medium text-neutral-300">Activity</div>
          <div className="text-[10px] text-neutral-500">
            Agent session status and recent work signals
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setFilter(opt.value)}
              className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                filter === opt.value
                  ? "bg-neutral-700 text-neutral-100"
                  : "text-neutral-500 hover:text-neutral-300"
              }`}
            >
              {opt.label}
              {opt.value === "sessions" && activeSessions.length > 0 && (
                <span className="ml-1 inline-flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-emerald-500/20 px-1 text-[9px] text-emerald-400">
                  {activeSessions.length}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="border-b border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </div>
      ) : null}

      <div className="max-h-[30rem] overflow-y-auto">
        {showSessionBoard ? (
          <div>
            {activeSessions.length === 0 && recentEndedSessions.length === 0 ? (
              <div className="px-3 py-4 text-xs text-neutral-500">
                No sessions yet. Start one from Quick Session Launch.
              </div>
            ) : null}

            {activeSessions.map((session) => {
              const run = latestRunBySessionId.get(session.id) ?? null;
              const events = run ? (runEventsByRunId[run.id] ?? []) : [];
              const latestEvent = events.at(-1) ?? null;
              const derived = deriveSessionState(session, run, latestEvent);
              return (
                <button
                  key={session.id}
                  onClick={() => onNavigateSession?.(session.id)}
                  className="flex w-full items-start gap-3 border-b border-neutral-800/40 px-3 py-3 text-left transition hover:bg-neutral-800/40"
                >
                  <span className="relative mt-1 flex h-5 w-5 shrink-0 items-center justify-center">
                    {derived.label === "Working" ? (
                      <span className="absolute inline-flex h-3 w-3 animate-ping rounded-full bg-emerald-400 opacity-30" />
                    ) : null}
                    <span
                      className={`relative inline-flex h-2.5 w-2.5 rounded-full ${derived.dot}`}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${derived.tone}`}
                      >
                        {derived.label}
                      </span>
                      <span className="truncate text-sm text-neutral-100">
                        {sessionTitle(session)}
                      </span>
                    </span>
                    <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-neutral-500">
                      <span className="inline-flex items-center gap-1">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: session.projectColor }}
                        />
                        {session.projectName}
                      </span>
                      <span>{formatAgentType(session.agentType)}</span>
                      <span>{derived.description}</span>
                      <span>updated {formatTimeAgo(session.updatedAt)}</span>
                    </span>
                    <span className="mt-1.5 block truncate text-xs text-neutral-400">
                      {summarizeRunEvent(latestEvent)}
                    </span>
                  </span>
                  <span className="mt-0.5 shrink-0 rounded border border-neutral-700 px-2 py-0.5 text-[10px] text-neutral-400">
                    Open
                  </span>
                </button>
              );
            })}

            {recentEndedSessions.length > 0 ? (
              <div className="border-t border-neutral-800/70">
                <div className="px-3 py-2 text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                  Recently Finished
                </div>
                {recentEndedSessions.map((session) => {
                  const run = latestRunBySessionId.get(session.id) ?? null;
                  const events = run ? (runEventsByRunId[run.id] ?? []) : [];
                  const latestEvent = events.at(-1) ?? null;
                  const derived = deriveSessionState(session, run, latestEvent);
                  return (
                    <button
                      key={session.id}
                      onClick={() => onNavigateSession?.(session.id)}
                      className="flex w-full items-center gap-2 border-t border-neutral-800/30 px-3 py-2 text-left transition hover:bg-neutral-800/40"
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: session.projectColor }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs text-neutral-300">
                          {sessionTitle(session)}
                        </span>
                        <span className="block truncate text-[10px] text-neutral-600">
                          {session.projectName} ·{" "}
                          {formatAgentType(session.agentType)}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${derived.tone}`}
                      >
                        {derived.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {showAuditEvents && (
          <>
            {loading ? (
              <div className="px-3 py-4 text-xs text-neutral-500">
                Loading...
              </div>
            ) : null}

            {isEmpty && (
              <div className="px-3 py-4 text-xs text-neutral-500">
                No activity yet.
              </div>
            )}

            {!loading && filtered.length > 0 && (
              <div className="relative">
                <div className="pointer-events-none absolute bottom-0 left-[18px] top-0 w-px bg-neutral-800/60" />
                {filtered.map((log) => {
                  const eventStyle = getEventStyle(log.eventType);
                  return (
                    <article
                      key={log.id}
                      className={`relative flex gap-2.5 border-b border-neutral-800/30 px-3 py-1.5 ${
                        log.sessionId && onNavigateSession
                          ? "cursor-pointer transition hover:bg-neutral-800/40"
                          : ""
                      }`}
                      onClick={() => {
                        if (log.sessionId && onNavigateSession) {
                          onNavigateSession(log.sessionId);
                        }
                      }}
                    >
                      <div className="relative z-10 flex w-5 shrink-0 justify-center pt-0.5">
                        <span
                          className={`flex h-4 w-4 items-center justify-center rounded-full border text-[9px] font-semibold ${eventStyle.dotClassName}`}
                          aria-hidden="true"
                        >
                          {eventStyle.symbol}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            {log.projectName && (
                              <span className="mr-1 inline-flex items-center gap-1 text-[10px] text-neutral-500">
                                <span
                                  className="inline-block h-1.5 w-1.5 rounded-full"
                                  style={{
                                    backgroundColor:
                                      log.projectColor ?? "#64748b",
                                  }}
                                />
                                {log.projectName}
                              </span>
                            )}
                            <span className="text-xs text-neutral-200">
                              {log.action}
                            </span>
                          </div>
                          <time
                            dateTime={log.createdAt}
                            className="shrink-0 text-[10px] text-neutral-600"
                          >
                            {formatTimeAgo(log.createdAt)}
                          </time>
                        </div>

                        {log.detail ? (
                          <p className="mt-0.5 line-clamp-1 text-[10px] text-neutral-500">
                            {log.detail}
                          </p>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
