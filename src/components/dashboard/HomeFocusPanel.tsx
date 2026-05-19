"use client";

import type { ProjectInfo, SessionInfo } from "@/lib/types";

interface RecentFileShortcut {
  projectId: string;
  projectName: string;
  path: string;
  name: string;
  mtimeMs: number;
  openedAt: number;
}

interface HomeFocusPanelProps {
  projects: ProjectInfo[];
  sessions: SessionInfo[];
  recentFiles: RecentFileShortcut[];
  onOpenSession: (session: SessionInfo) => void;
  onOpenRecentFile: (file: RecentFileShortcut) => void;
  onSelectProject: (project: ProjectInfo) => void;
}

function formatTimeAgo(input: string | number): string {
  const timestamp =
    typeof input === "number" ? input : new Date(input).getTime();
  const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
  const absSeconds = Math.abs(diffSeconds);

  if (absSeconds < 5) return "just now";

  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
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

function sessionTitle(session: SessionInfo): string {
  return (
    session.name?.trim() || `${session.agentType} ${session.id.slice(0, 6)}`
  );
}

export default function HomeFocusPanel({
  projects,
  sessions,
  recentFiles,
  onOpenSession,
  onOpenRecentFile,
  onSelectProject,
}: HomeFocusPanelProps) {
  const activeSessions = sessions
    .filter((session) => session.status === "active")
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  const recentSessions = sessions
    .filter((session) => session.status !== "active")
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )
    .slice(0, 4);
  const projectOverview = [...projects]
    .sort((a, b) => {
      if (b.activeSessionCount !== a.activeSessionCount) {
        return b.activeSessionCount - a.activeSessionCount;
      }
      return b.totalSessionCount - a.totalSessionCount;
    })
    .slice(0, 6);

  return (
    <section className="rounded-lg border border-neutral-800 bg-neutral-900/60 text-neutral-100">
      <div className="flex items-center justify-between gap-2 border-b border-neutral-800/80 px-3 py-2">
        <div>
          <div className="text-xs font-medium text-neutral-300">
            Current Work
          </div>
          <div className="text-[10px] text-neutral-500">
            Sessions, files, and projects you can resume now
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-neutral-500">
          <span className="rounded border border-neutral-700 px-2 py-0.5">
            {activeSessions.length} live
          </span>
          <span className="rounded border border-neutral-700 px-2 py-0.5">
            {projects.length} projects
          </span>
        </div>
      </div>

      <div className="grid gap-0 lg:grid-cols-[minmax(0,1.05fr)_minmax(260px,0.95fr)]">
        <div className="border-b border-neutral-800/60 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between border-b border-neutral-800/50 px-3 py-2">
            <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
              Live Sessions
            </span>
            <span className="text-[10px] text-neutral-600">
              {activeSessions.length > 0 ? "click to open" : "none active"}
            </span>
          </div>

          {activeSessions.length === 0 ? (
            <div className="px-3 py-5 text-xs text-neutral-500">
              No live sessions. Start one from Quick Session Launch above.
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              {activeSessions.slice(0, 8).map((session) => (
                <button
                  key={session.id}
                  onClick={() => onOpenSession(session)}
                  className="flex w-full items-center gap-2.5 border-b border-neutral-800/30 px-3 py-2 text-left transition hover:bg-neutral-800/40"
                >
                  <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
                    <span className="absolute inline-flex h-2.5 w-2.5 animate-ping rounded-full bg-emerald-400 opacity-35" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: session.projectColor }}
                      />
                      <span className="truncate text-xs text-neutral-200">
                        {sessionTitle(session)}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-neutral-500">
                      {session.projectName} · {session.agentType} · updated{" "}
                      {formatTimeAgo(session.updatedAt)}
                    </span>
                  </span>
                  <span className="shrink-0 rounded border border-neutral-700 px-2 py-0.5 text-[10px] text-neutral-400">
                    Open
                  </span>
                </button>
              ))}
            </div>
          )}

          {activeSessions.length === 0 && recentSessions.length > 0 ? (
            <div className="border-t border-neutral-800/50">
              <div className="px-3 py-2 text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Recent Sessions
              </div>
              {recentSessions.map((session) => (
                <button
                  key={session.id}
                  onClick={() => onOpenSession(session)}
                  className="flex w-full items-center gap-2 border-t border-neutral-800/30 px-3 py-2 text-left hover:bg-neutral-800/40"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: session.projectColor }}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-neutral-300">
                    {sessionTitle(session)}
                  </span>
                  <span className="shrink-0 text-[10px] text-neutral-600">
                    {session.status}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="grid gap-0 md:grid-cols-2 lg:grid-cols-1">
          <div className="border-b border-neutral-800/60 md:border-b-0 md:border-r lg:border-b lg:border-r-0">
            <div className="flex items-center justify-between border-b border-neutral-800/50 px-3 py-2">
              <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Recent Files
              </span>
              <span className="text-[10px] text-neutral-600">
                {recentFiles.length} saved
              </span>
            </div>
            {recentFiles.length === 0 ? (
              <div className="px-3 py-5 text-xs text-neutral-500">
                Open files from a project to pin them here.
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto">
                {recentFiles.slice(0, 5).map((file) => (
                  <button
                    key={`${file.projectId}:${file.path}`}
                    onClick={() => onOpenRecentFile(file)}
                    className="flex w-full items-start gap-2 border-b border-neutral-800/30 px-3 py-2 text-left transition hover:bg-neutral-800/40"
                  >
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-neutral-700 bg-neutral-950 text-[9px] text-neutral-500">
                      {file.name.includes(".")
                        ? file.name.split(".").pop()?.slice(0, 3).toUpperCase()
                        : "FILE"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-neutral-200">
                        {file.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-neutral-500">
                        {file.projectName} · {formatTimeAgo(file.openedAt)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between border-b border-neutral-800/50 px-3 py-2">
              <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Projects
              </span>
              <span className="text-[10px] text-neutral-600">by activity</span>
            </div>
            {projectOverview.length === 0 ? (
              <div className="px-3 py-5 text-xs text-neutral-500">
                Add a project to start using Orbit.
              </div>
            ) : (
              <div className="max-h-44 overflow-y-auto">
                {projectOverview.map((project) => (
                  <button
                    key={project.id}
                    onClick={() => onSelectProject(project)}
                    className="flex w-full items-center gap-2 border-b border-neutral-800/30 px-3 py-2 text-left transition hover:bg-neutral-800/40"
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: project.color }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-neutral-200">
                        {project.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-neutral-500">
                        {project.type} · {project.path}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10px] text-neutral-500">
                      {project.activeSessionCount}/{project.totalSessionCount}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
