"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatAttentionAge } from "@/lib/attentionFeed";
import { useAttentionQueue } from "@/lib/hooks/useAttentionQueue";
import type { SessionInfo, SessionNotification } from "@/lib/types";

interface AttentionCenterProps {
  sessions: SessionInfo[];
  notifications: SessionNotification[];
  onOpenSession: (session: SessionInfo) => void;
  onClearNotifications: () => void;
}

export default function AttentionCenter({
  sessions,
  notifications,
  onOpenSession,
  onClearNotifications,
}: AttentionCenterProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { items, loading, error, updateStatus } = useAttentionQueue();
  const openCount = items.filter((item) => item.status === "open").length;
  const signalCount = openCount + notifications.length;
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions],
  );

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`group relative flex h-7 items-center gap-1.5 rounded border px-2 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 ${
          open
            ? "border-amber-500/50 bg-amber-500/10 text-amber-200"
            : "border-neutral-700 bg-neutral-900 text-neutral-400 hover:border-neutral-600 hover:text-neutral-200"
        }`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Open attention queue"
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            signalCount > 0
              ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]"
              : "bg-emerald-500/70"
          }`}
        />
        <span className="hidden sm:inline">Attention</span>
        {signalCount > 0 ? (
          <span className="min-w-4 rounded bg-amber-400 px-1 text-center font-mono text-[9px] font-bold text-neutral-950">
            {signalCount > 99 ? "99+" : signalCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          className="absolute right-0 top-full z-50 mt-2 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-neutral-700 bg-neutral-950 shadow-2xl shadow-black/50"
          role="dialog"
          aria-label="Attention queue"
        >
          <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-2.5">
            <div>
              <div className="text-xs font-semibold text-neutral-100">
                Attention queue
              </div>
              <div className="mt-0.5 text-[10px] text-neutral-500">
                Failures and approvals persist until handled
              </div>
            </div>
            <span className="font-mono text-[10px] text-neutral-500">
              {openCount} open
            </span>
          </div>

          <div className="max-h-[28rem] overflow-y-auto">
            {error ? (
              <div className="border-b border-red-500/20 bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
                {error}
              </div>
            ) : null}

            {items.length > 0 ? (
              <section aria-label="Action required">
                <div className="border-b border-neutral-800 px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-neutral-600">
                  Action required
                </div>
                {items.map((item) => {
                  const session = item.sessionId
                    ? sessionsById.get(item.sessionId)
                    : undefined;
                  const signalColor =
                    item.severity === "error"
                      ? "bg-red-500"
                      : item.severity === "warning"
                        ? "bg-amber-400"
                        : "bg-cyan-400";
                  return (
                    <article
                      key={item.id}
                      className="relative border-b border-neutral-800/80 py-2.5 pl-4 pr-3 last:border-b-0"
                    >
                      <span
                        className={`absolute bottom-2 left-0 top-2 w-0.5 rounded-r ${signalColor}`}
                      />
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                          onClick={() => {
                            if (session) onOpenSession(session);
                            void updateStatus(item.id, "acknowledged").catch(
                              () => {},
                            );
                            setOpen(false);
                          }}
                        >
                          <div className="truncate text-xs font-medium text-neutral-100">
                            {item.title}
                          </div>
                          <div className="mt-1 line-clamp-2 text-[11px] leading-4 text-neutral-400">
                            {item.body || item.kind}
                          </div>
                          <div className="mt-1.5 flex items-center gap-2 font-mono text-[9px] uppercase tracking-wide text-neutral-600">
                            <span>{item.kind.replaceAll("-", " ")}</span>
                            <span>·</span>
                            <span>{formatAttentionAge(item.updatedAt)}</span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void updateStatus(item.id, "resolved").catch(
                              () => {},
                            )
                          }
                          className="shrink-0 rounded border border-neutral-700 px-1.5 py-1 text-[9px] text-neutral-500 transition hover:border-emerald-500/40 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                          title="Mark handled"
                        >
                          Handle
                        </button>
                      </div>
                    </article>
                  );
                })}
              </section>
            ) : null}

            {notifications.length > 0 ? (
              <section aria-label="Recent signals">
                <div className="flex items-center justify-between border-y border-neutral-800 px-3 py-1.5">
                  <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-neutral-600">
                    Recent signals
                  </span>
                  <button
                    type="button"
                    onClick={onClearNotifications}
                    className="text-[9px] text-neutral-600 hover:text-neutral-300"
                  >
                    Clear
                  </button>
                </div>
                {notifications.map((notification, index) => {
                  const session = sessionsById.get(notification.sessionId);
                  return (
                    <button
                      type="button"
                      key={`${notification.sessionId}-${notification.timestamp}-${index}`}
                      onClick={() => {
                        if (session) onOpenSession(session);
                        setOpen(false);
                      }}
                      className="block w-full border-b border-neutral-800/60 px-3 py-2.5 text-left transition last:border-b-0 hover:bg-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="truncate text-[11px] font-medium text-neutral-300">
                          {notification.title}
                        </span>
                        <span className="font-mono text-[9px] text-neutral-600">
                          {formatAttentionAge(notification.timestamp)}
                        </span>
                      </div>
                      {notification.body ? (
                        <div className="mt-0.5 truncate text-[10px] text-neutral-500">
                          {notification.body}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </section>
            ) : null}

            {!loading && items.length === 0 && notifications.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <div className="text-xs font-medium text-emerald-300">
                  No action needed
                </div>
                <div className="mt-1 text-[10px] text-neutral-600">
                  Failures and approvals will appear here.
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
