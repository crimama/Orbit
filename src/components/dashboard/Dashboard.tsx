"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import ProjectList from "./ProjectList";
import SessionList from "./SessionList";
import SidebarFileTree from "./SidebarFileTree";
import AddProjectForm from "./AddProjectForm";
import AddSshProjectForm from "./AddSshProjectForm";
import AddDockerProjectForm from "./AddDockerProjectForm";
import InterceptorBanner from "./InterceptorBanner";
import InterceptorModal from "./InterceptorModal";
import BorderlessWorkspace from "./BorderlessWorkspace";
import SshVaultPanel from "./SshVaultPanel";
import HomeFocusPanel from "./HomeFocusPanel";
import AuditLogPanel from "./AuditLogPanel";
import { usePendingApprovals } from "@/lib/hooks/usePendingApprovals";
import { useTheme } from "@/lib/hooks/useTheme";
import { useSocket } from "@/lib/useSocket";
import { useToast } from "@/hooks/useToast";
import { useConfirmContext } from "@/components/ui/ConfirmDialog";
import { isInlinePreviewPath } from "@/lib/inlineFileViewer";
import type {
  ProjectInfo,
  SessionInfo,
  ApiResponse,
  ApiError,
  CreateSessionRequest,
  ProjectFileListResponse,
  SessionContext,
  SessionNotification,
} from "@/lib/types";

type AddProjectMode = null | "local" | "ssh" | "docker";
type SshFormMode = "project" | "vault";
type NewSessionAgent = "terminal" | "claude-code" | "codex" | "opencode";
type SessionViewMode = "active" | "all";
type ProjectPaneMode = "terminal" | "files" | "harness";
type ProjectFocusTab = "sessions" | "files" | "harness";

type DashboardResumeSnapshot = {
  selectedProjectId: string | null;
  inlineSessionId: string | null;
  inlineWorkspaceId: string | null;
  sessionViewMode: SessionViewMode;
  projectPaneMode: ProjectPaneMode;
  projectFocusTab: ProjectFocusTab;
};

const DASHBOARD_RESUME_STORAGE_KEY = "orbit:dashboard-resume";
const RECENT_FILES_STORAGE_KEY = "orbit:recent-files";
const RECENT_FILES_LIMIT = 10;

type RecentFileShortcut = {
  projectId: string;
  projectName: string;
  path: string;
  name: string;
  mtimeMs: number;
  openedAt: number;
};

function readDashboardResumeSnapshot(): DashboardResumeSnapshot | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(DASHBOARD_RESUME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DashboardResumeSnapshot>;

    const projectPaneMode =
      parsed.projectPaneMode === "harness"
        ? "terminal"
        : (parsed.projectPaneMode ?? "terminal");
    const projectFocusTab =
      parsed.projectFocusTab === "harness"
        ? "sessions"
        : (parsed.projectFocusTab ?? "sessions");

    return {
      selectedProjectId: parsed.selectedProjectId ?? null,
      inlineSessionId: parsed.inlineSessionId ?? null,
      inlineWorkspaceId: parsed.inlineWorkspaceId ?? null,
      sessionViewMode: parsed.sessionViewMode ?? "active",
      projectPaneMode,
      projectFocusTab,
    };
  } catch {
    return null;
  }
}

function writeDashboardResumeSnapshot(snapshot: DashboardResumeSnapshot): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      DASHBOARD_RESUME_STORAGE_KEY,
      JSON.stringify(snapshot),
    );
  } catch {
    // ignore storage failures; resume persistence is best-effort
  }
}

function readRecentFileShortcuts(): RecentFileShortcut[] {
  if (typeof window === "undefined") return [];

  try {
    const raw = window.localStorage.getItem(RECENT_FILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<RecentFileShortcut>[];
    return parsed
      .filter(
        (item): item is RecentFileShortcut =>
          typeof item.projectId === "string" &&
          typeof item.projectName === "string" &&
          typeof item.path === "string" &&
          typeof item.name === "string" &&
          typeof item.mtimeMs === "number" &&
          typeof item.openedAt === "number",
      )
      .slice(0, RECENT_FILES_LIMIT);
  } catch {
    return [];
  }
}

function writeRecentFileShortcuts(items: RecentFileShortcut[]): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      RECENT_FILES_STORAGE_KEY,
      JSON.stringify(items.slice(0, RECENT_FILES_LIMIT)),
    );
  } catch {
    // Recent file shortcuts are best-effort.
  }
}

type GlobalFileIndexEntry = {
  projectId: string;
  projectName: string;
  path: string;
  name: string;
  isDir: boolean;
};

type CommandPaletteItem = {
  id: string;
  group: "project" | "session" | "file" | "system";
  label: string;
  description: string;
  keywords: string;
  action: () => void;
};

function matchesQuery(item: CommandPaletteItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${item.label} ${item.description} ${item.keywords}`
    .toLowerCase()
    .includes(q);
}

export default function Dashboard() {
  const toast = useToast();
  const { confirm } = useConfirmContext();
  const LEFT_PANEL_MIN_WIDTH = 200;
  const LEFT_PANEL_MAX_WIDTH = 560;
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [resumeReady, setResumeReady] = useState(false);
  const [selectedProject, setSelectedProject] = useState<ProjectInfo | null>(
    null,
  );
  const [addProjectMode, setAddProjectMode] = useState<AddProjectMode>(null);
  const [isProjectsListCollapsed, setIsProjectsListCollapsed] = useState(false);
  const [leftPanelWidth, setLeftPanelWidth] = useState(280);
  const [creatingSession, setCreatingSession] = useState(false);
  const [sessionViewMode, setSessionViewMode] =
    useState<SessionViewMode>("active");
  const [, setShowHarnessManager] = useState(false);
  const [projectPaneMode, setProjectPaneMode] =
    useState<ProjectPaneMode>("terminal");
  const [projectFocusTab, setProjectFocusTab] =
    useState<ProjectFocusTab>("sessions");
  const [inlineSessionId, setInlineSessionId] = useState<string | null>(null);
  const [inlineWorkspaceId, setInlineWorkspaceId] = useState<string | null>(
    null,
  );
  const [workspaceFocusRequestId, setWorkspaceFocusRequestId] = useState(0);
  const [quickSessionAgent, setQuickSessionAgent] =
    useState<NewSessionAgent>("claude-code");
  const [quickSessionProjectId, setQuickSessionProjectId] = useState("");
  const [quickSessionName, setQuickSessionName] = useState("");
  const [projectSessionName, setProjectSessionName] = useState("");
  const [skipPermissions, setSkipPermissions] = useState(false);
  const [sessionContexts, setSessionContexts] = useState<
    Map<string, SessionContext>
  >(new Map());
  const [notifications, setNotifications] = useState<SessionNotification[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const notifBellRef = useRef<HTMLButtonElement>(null);
  const notifPanelRef = useRef<HTMLDivElement>(null);
  const [globalFileIndex, setGlobalFileIndex] = useState<
    GlobalFileIndexEntry[]
  >([]);
  const [recentFiles, setRecentFiles] = useState<RecentFileShortcut[]>(() =>
    readRecentFileShortcuts(),
  );
  const [viewedFile, setViewedFile] = useState<{
    projectId: string;
    path: string;
    viewer: "editor" | "preview";
    content: string;
    mtimeMs: number;
    requestId: string;
  } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteCursor, setPaletteCursor] = useState(0);
  const layoutSplitRef = useRef<HTMLDivElement>(null);
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const [projectDirMap, setProjectDirMap] = useState<Record<string, string>>(
    {},
  );
  const [editingProjectName, setEditingProjectName] = useState(false);
  const [editingProjectNameValue, setEditingProjectNameValue] = useState("");
  const [prefillSshProfileId, setPrefillSshProfileId] = useState<string | null>(
    null,
  );
  const [sshFormMode, setSshFormMode] = useState<SshFormMode>("project");
  const editingSshProfileId =
    sshFormMode === "vault" ? prefillSshProfileId : null;
  const [showInterceptorModal, setShowInterceptorModal] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const resumeSnapshotRef = useRef<DashboardResumeSnapshot | null>(
    readDashboardResumeSnapshot(),
  );
  const { socket } = useSocket();
  const { theme, setTheme } = useTheme();
  const { pendingApprovals, approve, deny, latestApproval } =
    usePendingApprovals();
  const showResumeLoading = !resumeReady;
  const warmThemeActive = theme === "warm";

  const focusInlineSession = useCallback((sessionId: string) => {
    setInlineSessionId(sessionId);
    setInlineWorkspaceId(null);
    setWorkspaceFocusRequestId((value) => value + 1);
  }, []);

  const openViewedFile = useCallback(
    (
      path: string,
      content: string,
      mtimeMs: number,
      viewer: "editor" | "preview" = "editor",
    ) => {
      if (!selectedProject) return;

      setViewedFile({
        projectId: selectedProject.id,
        path,
        viewer,
        content,
        mtimeMs,
        requestId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      });

      setRecentFiles((prev) => {
        const name = path.split("/").filter(Boolean).pop() ?? path;
        const next: RecentFileShortcut[] = [
          {
            projectId: selectedProject.id,
            projectName: selectedProject.name,
            path,
            name,
            mtimeMs,
            openedAt: Date.now(),
          },
          ...prev.filter(
            (item) =>
              item.projectId !== selectedProject.id || item.path !== path,
          ),
        ].slice(0, RECENT_FILES_LIMIT);
        writeRecentFileShortcuts(next);
        return next;
      });
    },
    [selectedProject],
  );

  // Fetch projects
  const fetchProjects = useCallback(async () => {
    try {
      setFetchError(null);
      const res = await fetch("/api/projects");
      const json = (await res.json()) as ApiResponse<ProjectInfo[]>;
      if ("data" in json) setProjects(json.data);
    } catch (err: unknown) {
      setFetchError(
        err instanceof Error ? err.message : "Failed to fetch projects",
      );
    } finally {
      setProjectsLoaded(true);
    }
  }, []);

  // Fetch sessions
  const fetchSessions = useCallback(async (projectId?: string) => {
    try {
      setFetchError(null);
      const url = projectId
        ? `/api/sessions?projectId=${projectId}`
        : "/api/sessions";
      const res = await fetch(url);
      const json = (await res.json()) as ApiResponse<SessionInfo[]>;
      if ("data" in json) setSessions(json.data);
    } catch (err: unknown) {
      setFetchError(
        err instanceof Error ? err.message : "Failed to fetch sessions",
      );
    } finally {
      setSessionsLoaded(true);
    }
  }, []);

  // Restore past notifications from audit logs
  useEffect(() => {
    fetch("/api/audit?limit=30")
      .then((res) => res.json())
      .then((json: ApiResponse<import("@/lib/types").AuditLogInfo[]>) => {
        if (!json || !("data" in json)) return;
        const restored: SessionNotification[] = json.data
          .filter(
            (log) =>
              log.eventType === "session_event_error" ||
              log.eventType === "interceptor_pending"
          )
          .map((log) => {
            let title = "System Notification";
            if (log.eventType === "session_event_error") title = "Error Log Detected";
            else if (log.eventType === "interceptor_pending") title = "Command Intercepted";

            return {
              sessionId: log.sessionId || "",
              title,
              body: log.action,
              timestamp: log.createdAt,
            };
          });
        setNotifications((prev) => {
          const existingIds = new Set(prev.map((p) => `${p.sessionId}-${p.timestamp}`));
          const filteredRestored = restored.filter(
            (r) => !existingIds.has(`${r.sessionId}-${r.timestamp}`)
          );
          return [...prev, ...filteredRestored].sort(
            (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          );
        });
      })
      .catch((err) => console.error("Failed to restore notifications:", err));
  }, []);

  useEffect(() => {
    fetchProjects();
    fetchSessions();
  }, [fetchProjects, fetchSessions]);

  useEffect(() => {
    if (!projectsLoaded || !sessionsLoaded || resumeReady) return;

    const snapshot = resumeSnapshotRef.current;
    if (!snapshot) {
      setResumeReady(true);
      return;
    }

    const projectFromSelection = snapshot.selectedProjectId
      ? (projects.find(
          (project) => project.id === snapshot.selectedProjectId,
        ) ?? null)
      : null;
    const sessionFromSelection = snapshot.inlineSessionId
      ? (sessions.find((session) => session.id === snapshot.inlineSessionId) ??
        null)
      : null;
    const projectFromSession = sessionFromSelection
      ? (projects.find(
          (project) => project.id === sessionFromSelection.projectId,
        ) ?? null)
      : null;
    const restoredProject = projectFromSession ?? projectFromSelection;

    if (restoredProject) {
      setSelectedProject(restoredProject);
    }

    setSessionViewMode(snapshot.sessionViewMode);
    setProjectFocusTab(snapshot.projectFocusTab);
    setProjectPaneMode(snapshot.projectPaneMode);
    setInlineSessionId(sessionFromSelection?.id ?? null);
    setInlineWorkspaceId(snapshot.inlineWorkspaceId ?? null);
    setResumeReady(true);
  }, [projects, projectsLoaded, resumeReady, sessions, sessionsLoaded]);

  useEffect(() => {
    if (!resumeReady) return;

    writeDashboardResumeSnapshot({
      selectedProjectId: selectedProject?.id ?? null,
      inlineSessionId,
      inlineWorkspaceId,
      sessionViewMode,
      projectPaneMode,
      projectFocusTab,
    });
  }, [
    inlineSessionId,
    inlineWorkspaceId,
    projectFocusTab,
    projectPaneMode,
    resumeReady,
    selectedProject,
    sessionViewMode,
  ]);

  // Close notification panel on outside click
  useEffect(() => {
    if (!showNotifications) return;
    function handleClick(e: MouseEvent) {
      if (
        notifPanelRef.current &&
        !notifPanelRef.current.contains(e.target as Node) &&
        notifBellRef.current &&
        !notifBellRef.current.contains(e.target as Node)
      ) {
        setShowNotifications(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showNotifications]);

  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission !== "default") return;
    void Notification.requestPermission().catch(() => {});
  }, []);

  useEffect(() => {
    if (!socket) return;

    const handleSessionUpdate = (session: SessionInfo) => {
      void fetchProjects();
      setSessions((prev) => {
        const existingIndex = prev.findIndex((item) => item.id === session.id);
        const previous = existingIndex >= 0 ? prev[existingIndex] : null;

        if (
          previous?.status !== "terminated" &&
          session.status === "terminated" &&
          typeof document !== "undefined" &&
          document.hidden &&
          typeof window !== "undefined" &&
          "Notification" in window &&
          Notification.permission === "granted"
        ) {
          new Notification("Session Ended", {
            body: `${session.name ?? session.id.slice(0, 8)} exited`,
            icon: "/icon-192x192.png",
          });
        }

        if (existingIndex === -1) {
          return [session, ...prev];
        }

        const next = [...prev];
        next[existingIndex] = session;
        return next;
      });
    };

    socket.emit("dashboard-join");
    socket.on("session-update", handleSessionUpdate);

    // Re-join dashboard room after reconnect so live updates resume
    const handleReconnect = () => {
      socket.emit("dashboard-join");
    };
    socket.on("connect", handleReconnect);

    const handleSessionContext = (ctx: SessionContext) => {
      setSessionContexts((prev) => {
        const existing = prev.get(ctx.sessionId);
        if (existing?.cwd === ctx.cwd && existing?.gitBranch === ctx.gitBranch)
          return prev;
        const next = new Map(prev);
        next.set(ctx.sessionId, { ...existing, ...ctx });
        return next;
      });
    };
    socket.on("session-context" as never, handleSessionContext);

    const handleSessionNotify = (n: SessionNotification) => {
      setNotifications((prev) => [n, ...prev].slice(0, 50));
    };
    socket.on("session-notify" as never, handleSessionNotify);

    return () => {
      socket.off("session-update", handleSessionUpdate);
      socket.off("connect", handleReconnect);
      socket.off("session-context" as never, handleSessionContext);
      socket.off("session-notify" as never, handleSessionNotify);
    };
  }, [fetchProjects, socket]);

  useEffect(() => {
    if (projects.length === 0) {
      setQuickSessionProjectId("");
      return;
    }

    if (!quickSessionProjectId) {
      setQuickSessionProjectId(projects[0].id);
      return;
    }

    if (!projects.some((project) => project.id === quickSessionProjectId)) {
      setQuickSessionProjectId(projects[0].id);
    }
  }, [projects, quickSessionProjectId]);

  // When project selected, fetch its sessions — preserve sidebar tab, reset right pane file view
  const handleSelectProject = useCallback(
    (project: ProjectInfo) => {
      setSelectedProject(project);
      if (projectPaneMode === "files") {
        setProjectPaneMode("terminal");
      }
      fetchSessions(project.id);
    },
    [fetchSessions, projectPaneMode],
  );

  const patchProject = useCallback(
    async (id: string, updates: Partial<ProjectInfo>) => {
      const res = await fetch(`/api/projects/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const json = (await res.json()) as ApiResponse<ProjectInfo>;
      if ("data" in json) {
        setProjects((prev) => prev.map((p) => (p.id === id ? json.data : p)));
        if (selectedProject?.id === id) {
          setSelectedProject(json.data);
        }
      }
    },
    [selectedProject],
  );

  const handleRenameProject = useCallback(
    (id: string, newName: string) => patchProject(id, { name: newName }),
    [patchProject],
  );

  const handleChangeProjectColor = useCallback(
    (id: string, color: string) => patchProject(id, { color }),
    [patchProject],
  );

  const handleUpdateProjectConfig = useCallback(
    (id: string, update: { path: string; dockerContainer?: string | null }) =>
      patchProject(id, update),
    [patchProject],
  );

  const handleDeleteProject = useCallback(
    async (id: string) => {
      const project = projects.find((p) => p.id === id);
      const projectName = project?.name ?? "this project";
      const confirmed = await confirm({
        title: "Delete Project",
        description: `Are you sure you want to delete "${projectName}"? This cannot be undone.`,
        confirmLabel: "Delete",
        variant: "danger",
      });
      if (!confirmed) return;

      try {
        const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
        if (!res.ok) throw new Error("Failed to delete project");
        if (selectedProject?.id === id) {
          setSelectedProject(null);
          fetchSessions();
        }
        fetchProjects();
        toast.success(`Project "${projectName}" deleted`);
      } catch {
        toast.error("Failed to delete project");
      }
    },
    [projects, selectedProject, fetchProjects, fetchSessions, confirm, toast],
  );

  const [killedSessionId, setKilledSessionId] = useState<string | null>(null);

  const handleTerminateSession = useCallback(
    async (id: string) => {
      const target = sessions.find((item) => item.id === id);
      try {
        const res = await fetch(`/api/sessions/${id}`, { method: "DELETE" });
        if (!res.ok) throw new Error("Failed to terminate session");
        setKilledSessionId(id);
        fetchSessions(target?.projectId ?? selectedProject?.id);
        toast.success("Session terminated");
      } catch {
        toast.error("Failed to terminate session");
      }
    },
    [sessions, selectedProject, fetchSessions, toast],
  );

  const handleTerminateAndRestart = useCallback(
    async (id: string, options: { dangerouslySkipPermissions: boolean }) => {
      const session = sessions.find((s) => s.id === id);
      if (!session) return;
      await fetch(`/api/sessions/${id}`, { method: "DELETE" });
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: session.projectId,
          agentType: session.agentType,
          dangerouslySkipPermissions: options.dangerouslySkipPermissions,
        }),
      });
      const json = (await res.json()) as ApiResponse<SessionInfo>;
      if ("data" in json) {
        focusInlineSession(json.data.id);
        setSessions((prev) => {
          const withoutOld = prev.filter((s) => s.id !== id);
          return [json.data, ...withoutOld];
        });
      }
      void fetchSessions();
    },
    [focusInlineSession, sessions, fetchSessions],
  );

  const handleRenameSession = useCallback(
    async (id: string, newName: string) => {
      await fetch(`/api/sessions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName }),
      });
      fetchSessions(selectedProject?.id);
    },
    [selectedProject, fetchSessions],
  );

  const createSession = useCallback(
    async (
      request: CreateSessionRequest,
      options?: { activateInWorkspace?: boolean },
    ) => {
      setCreatingSession(true);
      try {
        const res = await fetch("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
        const json = (await res.json()) as ApiResponse<SessionInfo>;
        if ("data" in json) {
          const createdSession = json.data;
          const shouldActivate =
            options?.activateInWorkspace !== false ||
            request.agentType === "terminal";

          setSessions((prev) => {
            const existingIndex = prev.findIndex(
              (session) => session.id === createdSession.id,
            );
            if (existingIndex === -1) return [createdSession, ...prev];

            const next = [...prev];
            next[existingIndex] = createdSession;
            return next;
          });
          setSessionsLoaded(true);

          const project = projects.find(
            (item) => item.id === createdSession.projectId,
          );
          if (project) {
            setSelectedProject(project);
          }

          setSessionViewMode("active");
          setProjectFocusTab("sessions");
          setShowHarnessManager(false);
          setProjectPaneMode("terminal");

          if (shouldActivate) {
            focusInlineSession(createdSession.id);
          }

          void fetchProjects();
          window.setTimeout(() => {
            void fetchSessions();
          }, 500);
        } else {
          console.error("[createSession] API error:", json);
        }
      } finally {
        setCreatingSession(false);
      }
    },
    [fetchProjects, fetchSessions, focusInlineSession, projects],
  );

  const handleResumeSession = useCallback(
    async (sessionRef: string, agentType?: string, projectId?: string) => {
      const pid = projectId ?? selectedProject?.id;
      if (!pid) return;

      // Ensure the correct project is selected and sidebar shows active sessions
      if (projectId) {
        const project = projects.find((p) => p.id === projectId);
        if (project) setSelectedProject(project);
      }
      setSessionViewMode("active");
      setProjectFocusTab("sessions");

      await createSession({
        projectId: pid,
        agentType: (agentType as NewSessionAgent) || "claude-code",
        resumeSessionRef: sessionRef,
      });
    },
    [createSession, selectedProject, projects],
  );

  const handleQuickCreateSession = useCallback(async () => {
    const projectId = quickSessionProjectId || projects[0]?.id;
    if (!projectId) return;

    const project = projects.find((item) => item.id === projectId);
    if (project) {
      setSelectedProject(project);
    }

    setSessionViewMode("active");
    setProjectFocusTab("sessions");
    setShowHarnessManager(false);
    setProjectPaneMode("terminal");

    const autoName =
      quickSessionName.trim() ||
      `${quickSessionAgent} ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    await createSession({
      projectId,
      agentType: quickSessionAgent,
      name: autoName,
      ...(skipPermissions &&
        quickSessionAgent === "claude-code" && {
          dangerouslySkipPermissions: true,
        }),
    });
    setQuickSessionName("");
  }, [
    quickSessionProjectId,
    projects,
    createSession,
    quickSessionAgent,
    quickSessionName,
    skipPermissions,
  ]);

  const handleCreateSelectedProjectSession = useCallback(async () => {
    if (!selectedProject) return;

    setSessionViewMode("active");

    const autoName =
      projectSessionName.trim() ||
      `${quickSessionAgent} ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    await createSession({
      projectId: selectedProject.id,
      agentType: quickSessionAgent,
      name: autoName,
      ...(skipPermissions &&
        quickSessionAgent === "claude-code" && {
          dangerouslySkipPermissions: true,
        }),
    });
    setProjectSessionName("");
  }, [
    selectedProject,
    createSession,
    quickSessionAgent,
    projectSessionName,
    skipPermissions,
  ]);

  const handleProjectCreated = useCallback(
    (project: ProjectInfo) => {
      setProjects((prev) => [project, ...prev]);
      setAddProjectMode(null);
      setPrefillSshProfileId(null);
      setSshFormMode("project");

      handleSelectProject(project);
    },
    [handleSelectProject],
  );

  const handleVaultQuickConnect = useCallback(
    (session: SessionInfo) => {
      const project = projects.find((item) => item.id === session.projectId);
      if (project) {
        setSelectedProject(project);
      }

      setSessionViewMode("active");
      setProjectFocusTab("sessions");
      setShowHarnessManager(false);
      setProjectPaneMode("terminal");
      focusInlineSession(session.id);
      setSessions((prev) =>
        prev.some((s) => s.id === session.id) ? prev : [session, ...prev],
      );
    },
    [focusInlineSession, projects],
  );

  const openSshProjectForm = useCallback((profileId?: string | null) => {
    setPrefillSshProfileId(profileId ?? null);
    setSshFormMode("project");
    setAddProjectMode("ssh");
  }, []);

  const openSshVaultForm = useCallback((profileId?: string | null) => {
    setPrefillSshProfileId(profileId ?? null);
    setSshFormMode("vault");
    setAddProjectMode("ssh");
  }, []);

  const visibleSessions = useMemo(() => {
    if (sessionViewMode === "all") return sessions;
    return sessions.filter((s) => s.status === "active");
  }, [sessionViewMode, sessions]);

  const selectedProjectSessions = useMemo(() => {
    if (!selectedProject) return [];
    return visibleSessions.filter(
      (session) => session.projectId === selectedProject.id,
    );
  }, [selectedProject, visibleSessions]);

  const selectedProjectFiles = useMemo(() => {
    if (!selectedProject) return [];
    return globalFileIndex.filter(
      (row) => row.projectId === selectedProject.id,
    );
  }, [selectedProject, globalFileIndex]);

  // NOTE: Removed the useEffect that cleared inlineSessionId when
  // session status !== "active". It prevented resuming terminated
  // sessions because ensureSessionRunning re-activates them on attach,
  // but this effect would null-out the ID before attach could fire.

  const handleOpenSessionFromList = useCallback(
    (sessionId: string) => {
      const targetSession = sessions.find(
        (session) => session.id === sessionId,
      );
      if (targetSession) {
        const project = projects.find(
          (item) => item.id === targetSession.projectId,
        );
        if (project) {
          setSelectedProject(project);
        }
      }

      setSessionViewMode("active");
      setProjectFocusTab("sessions");
      setShowHarnessManager(false);
      setProjectPaneMode("terminal");
      focusInlineSession(sessionId);
    },
    [focusInlineSession, sessions, projects],
  );

  const openSessionInDashboard = useCallback(
    (session: SessionInfo) => {
      const project = projects.find((p) => p.id === session.projectId);
      if (project) {
        setSelectedProject(project);
      }

      setSessionViewMode("active");
      setProjectFocusTab("sessions");
      setShowHarnessManager(false);
      setProjectPaneMode("terminal");
      focusInlineSession(session.id);
      void fetchSessions();
    },
    [focusInlineSession, projects, fetchSessions],
  );

  const openFileInProject = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      setSelectedProject(project);
      setProjectFocusTab("files");
      setPaletteOpen(false);
    },
    [projects],
  );

  const openRecentFileShortcut = useCallback(
    async (file: RecentFileShortcut) => {
      const project = projects.find((item) => item.id === file.projectId);
      if (!project) {
        toast.error("Project for this recent file is no longer available");
        return;
      }

      setSelectedProject(project);
      setProjectFocusTab("files");
      setProjectPaneMode("files");
      setPaletteOpen(false);

      if (isInlinePreviewPath(file.path)) {
        setViewedFile({
          projectId: project.id,
          path: file.path,
          viewer: "preview",
          content: "",
          mtimeMs: file.mtimeMs,
          requestId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        });
        return;
      }

      try {
        const query = new URLSearchParams({ path: file.path }).toString();
        const res = await fetch(
          `/api/projects/${project.id}/files/read?${query}`,
          { cache: "no-store" },
        );
        const json = (await res.json()) as ApiResponse<{
          content: string;
          isBinary: boolean;
          mtimeMs: number;
        }>;
        if (!res.ok || !("data" in json)) {
          throw new Error("Failed to open recent file");
        }
        if (json.data.isBinary) {
          toast.error("Binary files cannot be opened in the editor");
          return;
        }
        setViewedFile({
          projectId: project.id,
          path: file.path,
          viewer: "editor",
          content: json.data.content ?? "",
          mtimeMs: json.data.mtimeMs,
          requestId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        });
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to open recent file",
        );
      }
    },
    [projects, toast],
  );

  useEffect(() => {
    let cancelled = false;
    async function buildGlobalFileIndex() {
      const rows: GlobalFileIndexEntry[] = [];
      await Promise.all(
        projects.map(async (project) => {
          try {
            const query = new URLSearchParams({ path: "" }).toString();
            const res = await fetch(
              `/api/projects/${project.id}/files/list?${query}`,
              { cache: "no-store" },
            );
            if (!res.ok) return;
            const json = (await res.json()) as
              | ApiResponse<ProjectFileListResponse>
              | ApiError;
            if (!("data" in json)) return;
            for (const entry of json.data.entries) {
              rows.push({
                projectId: project.id,
                projectName: project.name,
                path: entry.path,
                name: entry.name,
                isDir: entry.isDir,
              });
            }
          } catch {}
        }),
      );
      if (!cancelled) {
        setGlobalFileIndex(rows.slice(0, 400));
      }
    }
    void buildGlobalFileIndex();
    return () => {
      cancelled = true;
    };
  }, [projects]);

  const paletteItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [];

    // System Actions
    items.push({
      id: "system:theme-toggle",
      group: "system",
      label: `Switch Theme to ${theme === "default" ? "Warm" : "Default"}`,
      description: "System · Toggle application color theme",
      keywords: "theme warm default toggle color style",
      action: () => {
        setTheme(theme === "default" ? "warm" : "default");
        setPaletteOpen(false);
      },
    });

    items.push({
      id: "system:ssh-register",
      group: "system",
      label: "Register New SSH Profile",
      description: "System · Open SSH configuration manager",
      keywords: "ssh register vault key profile config remote connection",
      action: () => {
        setAddProjectMode("ssh");
        setSshFormMode("vault");
        setPrefillSshProfileId(null);
        setPaletteOpen(false);
      },
    });

    items.push({
      id: "system:quick-session",
      group: "system",
      label: "Create New Local Terminal Session",
      description: "System · Spawns a new shell session instantly",
      keywords: "terminal session local shell spawn create run",
      action: () => {
        void handleQuickCreateSession();
        setPaletteOpen(false);
      },
    });

    items.push({
      id: "system:terminate-all",
      group: "system",
      label: "Terminate All Active Sessions",
      description: "Danger · Instantly kills all running terminal processes",
      keywords: "terminate kill stop clear clean shutdown exit all active sessions danger",
      action: async () => {
        const activeSessions = sessions.filter((s) => s.status === "active");
        if (activeSessions.length === 0) {
          toast.error("No active sessions to terminate");
          setPaletteOpen(false);
          return;
        }
        const confirmed = await confirm({
          title: "Terminate All Sessions",
          description: `Are you sure you want to terminate all ${activeSessions.length} active sessions?`,
          confirmLabel: "Terminate All",
          variant: "danger",
        });
        if (confirmed) {
          for (const s of activeSessions) {
            void handleTerminateSession(s.id);
          }
        }
        setPaletteOpen(false);
      },
    });

    for (const project of projects) {
      items.push({
        id: `project:${project.id}`,
        group: "project",
        label: project.name,
        description: `Project (${project.type})`,
        keywords: `${project.path} ${project.type}`,
        action: () => {
          handleSelectProject(project);
          setPaletteOpen(false);
        },
      });
    }

    for (const session of sessions) {
      items.push({
        id: `session:${session.id}`,
        group: "session",
        label: session.name || session.id.slice(0, 8),
        description: `${session.projectName} · ${session.status}`,
        keywords: `${session.projectName} ${session.status} ${session.agentType}`,
        action: () => {
          openSessionInDashboard(session);
          setPaletteOpen(false);
        },
      });
    }

    for (const file of globalFileIndex) {
      if (file.isDir) continue;
      items.push({
        id: `file:${file.projectId}:${file.path}`,
        group: "file",
        label: file.name,
        description: `${file.projectName} · ${file.path}`,
        keywords: `${file.projectName} ${file.path}`,
        action: () => openFileInProject(file.projectId),
      });
    }

    return items;
  }, [
    projects,
    sessions,
    globalFileIndex,
    theme,
    setTheme,
    handleSelectProject,
    openSessionInDashboard,
    openFileInProject,
    handleQuickCreateSession,
    handleTerminateSession,
    confirm,
    toast,
  ]);

  const paletteResults = useMemo(() => {
    return paletteItems
      .filter((item) => matchesQuery(item, paletteQuery))
      .slice(0, 40);
  }, [paletteItems, paletteQuery]);

  useEffect(() => {
    if (!paletteOpen) return;
    setPaletteCursor(0);
    const id = window.setTimeout(() => {
      paletteInputRef.current?.focus();
      paletteInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [paletteOpen]);

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(target?.isContentEditable);

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (!paletteOpen || isEditable) return;

      if (event.key === "Escape") {
        event.preventDefault();
        setPaletteOpen(false);
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setPaletteCursor((prev) =>
          Math.min(prev + 1, Math.max(0, paletteResults.length - 1)),
        );
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        setPaletteCursor((prev) => Math.max(0, prev - 1));
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        const selected = paletteResults[paletteCursor];
        selected?.action();
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [paletteCursor, paletteOpen, paletteResults]);

  const startLeftPanelResize = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!layoutSplitRef.current) return;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const container = layoutSplitRef.current;
        if (!container) return;

        const rect = container.getBoundingClientRect();
        const maxWidth = Math.min(
          LEFT_PANEL_MAX_WIDTH,
          Math.max(LEFT_PANEL_MIN_WIDTH, rect.width - 320),
        );
        const nextWidth = Math.min(
          maxWidth,
          Math.max(LEFT_PANEL_MIN_WIDTH, moveEvent.clientX - rect.left),
        );

        setLeftPanelWidth(nextWidth);
      };

      const onMouseUp = () => {
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    },
    [LEFT_PANEL_MAX_WIDTH, LEFT_PANEL_MIN_WIDTH],
  );

  return (
    <div className="flex min-h-[100dvh] flex-col overflow-y-auto bg-orbit-bg-primary pb-12 text-orbit-text-primary md:h-[100dvh] md:overflow-hidden md:pb-0">
      {/* Interceptor Banner */}
      <InterceptorBanner
        pendingCount={pendingApprovals.length}
        latestCommand={latestApproval?.command}
        onClick={() => setShowInterceptorModal(true)}
      />

      {/* Interceptor Modal */}
      {showInterceptorModal && latestApproval && (
        <InterceptorModal
          approval={latestApproval}
          onApprove={() => {
            approve(latestApproval.id);
            setShowInterceptorModal(false);
          }}
          onDeny={() => {
            deny(latestApproval.id);
            setShowInterceptorModal(false);
          }}
        />
      )}

      {/* Fetch error banner */}
      {fetchError && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-400">
          {fetchError}
          <button
            onClick={() => {
              setFetchError(null);
              fetchProjects();
              fetchSessions();
            }}
            className="ml-2 underline"
          >
            Retry
          </button>
        </div>
      )}

      {/* Top Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-orbit-border-subtle px-3 py-1 sm:px-4">
        <h1 className="text-sm font-bold tracking-wide text-orbit-text-primary">
          Agent Orbit
        </h1>
        <div className="relative flex flex-wrap items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => setTheme(warmThemeActive ? "default" : "warm")}
            className={`flex h-6 items-center gap-1.5 rounded border px-2 text-[11px] font-medium transition ${
              warmThemeActive
                ? "border-amber-600/50 bg-amber-100 text-amber-950 hover:bg-amber-200"
                : "border-neutral-700 bg-neutral-900 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
            }`}
            aria-pressed={warmThemeActive}
            title={
              warmThemeActive
                ? "Switch to dark theme"
                : "Switch to warm light theme"
            }
          >
            <span
              className={`h-2.5 w-2.5 rounded-full border ${
                warmThemeActive
                  ? "border-amber-700 bg-[#ece3ca]"
                  : "border-sky-500 bg-neutral-950"
              }`}
            />
            <span>{warmThemeActive ? "Warm" : "Dark"}</span>
          </button>
          <button
            ref={notifBellRef}
            onClick={() => setShowNotifications((v) => !v)}
            className={`relative flex h-6 w-6 items-center justify-center rounded border transition ${
              showNotifications
                ? "border-neutral-600 bg-neutral-800 text-neutral-200"
                : "border-neutral-700 bg-neutral-900 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
            }`}
            title="Notifications"
          >
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0"
              />
            </svg>
            {notifications.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-black">
                {notifications.length > 99 ? "99+" : notifications.length}
              </span>
            )}
          </button>

          {showNotifications && (
            <div
              ref={notifPanelRef}
              className="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-2">
                <span className="text-xs font-medium text-neutral-300">
                  Notifications
                </span>
                {notifications.length > 0 && (
                  <button
                    onClick={() => setNotifications([])}
                    className="text-[10px] text-neutral-500 hover:text-neutral-300"
                  >
                    Clear all
                  </button>
                )}
              </div>
              <div className="max-h-80 overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-neutral-500">
                    No notifications yet
                  </div>
                ) : (
                  notifications.map((n, i) => {
                    const session = sessions.find((s) => s.id === n.sessionId);
                    const timeAgo = (() => {
                      const diff = Date.now() - new Date(n.timestamp).getTime();
                      if (diff < 60000) return "just now";
                      if (diff < 3600000)
                        return `${Math.floor(diff / 60000)}m ago`;
                      return `${Math.floor(diff / 3600000)}h ago`;
                    })();
                    return (
                      <div
                        key={`${n.sessionId}-${n.timestamp}-${i}`}
                        className="cursor-pointer border-b border-neutral-800/50 px-3 py-2.5 transition last:border-b-0 hover:bg-neutral-800/50"
                        onClick={() => {
                          if (session) {
                            openSessionInDashboard(session);
                          }
                          setShowNotifications(false);
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {session && (
                                <span
                                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor: session.projectColor,
                                  }}
                                />
                              )}
                              <span className="truncate text-xs font-medium text-neutral-200">
                                {n.title}
                              </span>
                            </div>
                            {n.body && (
                              <div className="mt-0.5 truncate text-[11px] text-neutral-400">
                                {n.body}
                              </div>
                            )}
                          </div>
                          <span className="shrink-0 text-[10px] text-neutral-600">
                            {timeAgo}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <div
        ref={layoutSplitRef}
        className="relative flex flex-1 flex-col md:min-h-0 md:flex-row md:overflow-hidden"
      >
        {/* Left Panel — Projects */}
        <div
          className={`flex min-h-[260px] w-full flex-col border-b border-neutral-800 md:min-h-0 md:flex-none md:border-b-0 ${
            isProjectsListCollapsed
              ? "overflow-hidden md:border-r-0"
              : "md:border-r"
          }`}
          style={{
            width: isProjectsListCollapsed ? "0px" : `${leftPanelWidth}px`,
          }}
        >
          <div
            className={`flex min-w-0 items-center gap-2 border-b border-neutral-800 py-3 ${
              isProjectsListCollapsed
                ? "justify-center px-2"
                : "justify-between px-4"
            }`}
          >
            {!isProjectsListCollapsed ? (
              <span className="text-xs font-medium uppercase tracking-wide text-neutral-400">
                Projects
              </span>
            ) : null}
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() => setIsProjectsListCollapsed((prev) => !prev)}
                className="flex h-6 w-6 items-center justify-center rounded border border-neutral-700 bg-neutral-900 text-sm font-semibold text-neutral-200 hover:bg-neutral-800"
                title={
                  isProjectsListCollapsed
                    ? "Expand projects"
                    : "Collapse projects"
                }
              >
                {isProjectsListCollapsed ? "▶" : "◀"}
              </button>
            </div>
          </div>

          {!isProjectsListCollapsed && addProjectMode !== null ? (
            <div className="max-h-[55vh] overflow-y-auto border-b border-neutral-800 p-2">
              <div className="mb-2 flex rounded border border-neutral-700 bg-neutral-900 p-0.5">
                <button
                  onClick={() => setAddProjectMode("local")}
                  className={`flex-1 rounded px-2 py-1 text-xs ${
                    addProjectMode === "local"
                      ? "bg-neutral-700 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Local
                </button>
                <button
                  onClick={() => {
                    setPrefillSshProfileId(null);
                    setSshFormMode("project");
                    setAddProjectMode("ssh");
                  }}
                  className={`flex-1 rounded px-2 py-1 text-xs ${
                    addProjectMode === "ssh"
                      ? "bg-neutral-700 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  SSH
                </button>
                <button
                  onClick={() => setAddProjectMode("docker")}
                  className={`flex-1 rounded px-2 py-1 text-xs ${
                    addProjectMode === "docker"
                      ? "bg-neutral-700 text-neutral-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Docker
                </button>
              </div>
              {addProjectMode === "local" ? (
                <AddProjectForm onCreated={handleProjectCreated} />
              ) : null}
              {addProjectMode === "ssh" ? (
                <AddSshProjectForm
                  onCreated={handleProjectCreated}
                  onSaved={() => {
                    setAddProjectMode(null);
                    setPrefillSshProfileId(null);
                    setSshFormMode("project");
                  }}
                  initialProfileId={prefillSshProfileId}
                  editingProfileId={editingSshProfileId}
                  mode={sshFormMode}
                />
              ) : null}
              {addProjectMode === "docker" ? (
                <AddDockerProjectForm onCreated={handleProjectCreated} />
              ) : null}
            </div>
          ) : null}

          <div
            className={`flex min-h-0 flex-1 flex-col ${selectedProject ? "" : "overflow-y-auto"}`}
          >
            {isProjectsListCollapsed ? (
              <div className="px-2 py-4 text-center text-xs tracking-wide text-neutral-500">
                Projects
              </div>
            ) : (
              <>
                <div className="flex shrink-0 items-center justify-between border-b border-neutral-800 px-3 py-2">
                  <span className="text-xs text-neutral-500">Projects</span>
                  <div className="inline-flex items-center gap-1">
                    <button
                      onClick={() => {
                        setSelectedProject(null);
                        setInlineSessionId(null);
                        setInlineWorkspaceId(null);
                        setProjectFocusTab("sessions");
                        setProjectPaneMode("terminal");
                        setShowHarnessManager(false);
                      }}
                      className="rounded px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                      Home
                    </button>
                    <button
                      onClick={() => {
                        if (addProjectMode === null) {
                          setPrefillSshProfileId(null);
                          setSshFormMode("project");
                        }
                        setAddProjectMode(
                          addProjectMode === null ? "local" : null,
                        );
                      }}
                      className="rounded px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                      {addProjectMode === null ? "+ Project" : "Cancel"}
                    </button>
                  </div>
                </div>

                {selectedProject ? (
                  <div className="flex min-h-0 basis-1/2 flex-col border-b border-neutral-800 px-3 py-2">
                    <div className="mb-2 flex items-center gap-2 text-xs text-neutral-400">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: selectedProject.color }}
                      />
                      {editingProjectName ? (
                        <input
                          autoFocus
                          value={editingProjectNameValue}
                          onChange={(e) =>
                            setEditingProjectNameValue(e.target.value)
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              const trimmed = editingProjectNameValue.trim();
                              if (trimmed && trimmed !== selectedProject.name) {
                                handleRenameProject(
                                  selectedProject.id,
                                  trimmed,
                                );
                              }
                              setEditingProjectName(false);
                            } else if (e.key === "Escape") {
                              setEditingProjectName(false);
                            }
                          }}
                          onBlur={() => {
                            const trimmed = editingProjectNameValue.trim();
                            if (trimmed && trimmed !== selectedProject.name) {
                              handleRenameProject(selectedProject.id, trimmed);
                            }
                            setEditingProjectName(false);
                          }}
                          className="min-w-0 flex-1 rounded border border-neutral-600 bg-neutral-800 px-1 py-0.5 text-xs text-neutral-200 outline-none focus:border-border-focus"
                        />
                      ) : (
                        <span
                          className="cursor-pointer truncate hover:text-neutral-200"
                          onDoubleClick={() => {
                            setEditingProjectName(true);
                            setEditingProjectNameValue(selectedProject.name);
                          }}
                          title="Double-click to rename"
                        >
                          {selectedProject.name}
                        </span>
                      )}
                    </div>

                    <div className="mb-2 inline-flex w-full rounded border border-neutral-700 bg-neutral-900 p-0.5 text-xs">
                      <button
                        onClick={() => {
                          setProjectFocusTab("sessions");
                          setProjectPaneMode("terminal");
                          setShowHarnessManager(false);
                        }}
                        className={`flex-1 rounded px-2 py-1 ${
                          projectFocusTab === "sessions"
                            ? "bg-neutral-700 text-neutral-100"
                            : "text-neutral-400 hover:text-neutral-200"
                        }`}
                      >
                        Sessions
                      </button>
                      <button
                        onClick={() => {
                          setProjectFocusTab("files");
                          setShowHarnessManager(false);
                        }}
                        className={`flex-1 rounded px-2 py-1 ${
                          projectFocusTab === "files"
                            ? "bg-neutral-700 text-neutral-100"
                            : "text-neutral-400 hover:text-neutral-200"
                        }`}
                      >
                        Files
                      </button>
                    </div>

                    {projectFocusTab === "sessions" ? (
                      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded border border-neutral-800 bg-neutral-900/40">
                        <div className="flex items-center gap-1 border-b border-neutral-800 px-2 py-1">
                          <button
                            onClick={() => setSessionViewMode("active")}
                            className={`rounded px-2 py-0.5 text-xs ${
                              sessionViewMode === "active"
                                ? "bg-neutral-700 text-neutral-100"
                                : "text-neutral-500 hover:text-neutral-300"
                            }`}
                          >
                            Active
                          </button>
                          <button
                            onClick={() => setSessionViewMode("all")}
                            className={`rounded px-2 py-0.5 text-xs ${
                              sessionViewMode === "all"
                                ? "bg-neutral-700 text-neutral-100"
                                : "text-neutral-500 hover:text-neutral-300"
                            }`}
                          >
                            All
                          </button>
                        </div>
                        <div className="flex flex-col gap-1.5 border-b border-neutral-800 p-2">
                          <input
                            value={projectSessionName}
                            onChange={(e) =>
                              setProjectSessionName(e.target.value)
                            }
                            placeholder="Session name"
                            className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-300 focus:border-border-focus focus:outline-none"
                          />
                          <div className="flex gap-1.5">
                            <select
                              value={quickSessionAgent}
                              onChange={(e) =>
                                setQuickSessionAgent(
                                  e.target.value as NewSessionAgent,
                                )
                              }
                              className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-300 focus:border-border-focus focus:outline-none"
                            >
                              <option value="terminal">Terminal</option>
                              <option value="claude-code">Claude Code</option>
                              <option value="codex">Codex</option>
                              <option value="opencode">OpenCode</option>
                            </select>
                            {quickSessionAgent === "claude-code" && (
                              <button
                                onClick={() => setSkipPermissions((v) => !v)}
                                className={`shrink-0 rounded border px-2 py-1 text-[10px] font-medium transition ${
                                  skipPermissions
                                    ? "border-amber-500/50 bg-amber-500/15 text-amber-400"
                                    : "border-neutral-700 text-neutral-500 hover:text-neutral-300"
                                }`}
                                title="dangerously-skip-permissions"
                              >
                                YOLO
                              </button>
                            )}
                            <button
                              onClick={() => {
                                void handleCreateSelectedProjectSession();
                              }}
                              disabled={creatingSession}
                              className="shrink-0 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800 hover:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {creatingSession ? "..." : "+ New"}
                            </button>
                          </div>
                        </div>
                        <SessionList
                          sessions={selectedProjectSessions}
                          sessionContexts={sessionContexts}
                          onTerminate={handleTerminateSession}
                          onTerminateAndRestart={handleTerminateAndRestart}
                          onResume={handleResumeSession}
                          onRename={handleRenameSession}
                          onOpenSession={handleOpenSessionFromList}
                        />
                      </div>
                    ) : null}

                    {projectFocusTab === "files" && selectedProject ? (
                      <SidebarFileTree
                        key={selectedProject.id}
                        projectId={selectedProject.id}
                        files={selectedProjectFiles}
                        activePath={
                          viewedFile?.projectId === selectedProject.id
                            ? viewedFile.path
                            : null
                        }
                        initialDir={projectDirMap[selectedProject.id]}
                        recentFiles={recentFiles.filter(
                          (item) => item.projectId === selectedProject.id,
                        )}
                        onFileOpen={openViewedFile}
                        onDirChange={(dir) =>
                          setProjectDirMap((prev) => ({
                            ...prev,
                            [selectedProject.id]: dir,
                          }))
                        }
                      />
                    ) : null}
                  </div>
                ) : null}

                <div
                  className={`shrink-0 ${selectedProject ? "min-h-0 basis-1/2 overflow-y-auto border-t border-neutral-800" : ""}`}
                >
                  <ProjectList
                    projects={projects}
                    selectedId={selectedProject?.id ?? null}
                    onSelect={handleSelectProject}
                    onDelete={handleDeleteProject}
                    onRename={handleRenameProject}
                    onUpdateConfig={handleUpdateProjectConfig}
                    onChangeColor={handleChangeProjectColor}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        {!isProjectsListCollapsed ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize left panel"
            onMouseDown={startLeftPanelResize}
            className="hidden w-1 shrink-0 cursor-col-resize bg-neutral-800 transition-colors hover:bg-cyan-500 md:block"
          />
        ) : null}

        {/* Right Panel — Sessions */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {isProjectsListCollapsed ? (
            <button
              onClick={() => setIsProjectsListCollapsed(false)}
              className="absolute left-0 top-3 z-10 hidden h-8 w-6 items-center justify-center rounded-r border border-l-0 border-neutral-700 bg-neutral-900 text-sm font-semibold text-neutral-200 transition hover:bg-neutral-800 md:flex"
              title="Expand projects"
            >
              ▶
            </button>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {showResumeLoading ? (
              <div className="flex h-full min-h-[320px] items-center justify-center p-6">
                <div className="w-full max-w-lg rounded-xl border border-neutral-800 bg-neutral-950/70 p-6 text-center">
                  <div className="mb-2 text-sm font-medium text-neutral-200">
                    Restoring your last workspace…
                  </div>
                  <div className="text-xs text-neutral-500">
                    Orbit is rebuilding the last project and session context
                    before rendering.
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Workspace — kept mounted (hidden) to preserve tab state */}
                <div
                  className={`flex h-full min-h-0 flex-col overflow-hidden ${
                    selectedProject || inlineSessionId ? "" : "hidden"
                  }`}
                >
                  <div className="min-h-0 flex-1 overflow-hidden p-0">
                    {!inlineSessionId &&
                    !viewedFile &&
                    (selectedProject || inlineSessionId) ? (
                      <div className="flex h-full min-h-[320px] items-center justify-center rounded-xl border border-neutral-800 bg-neutral-950/60 p-6 text-center text-sm text-neutral-500">
                        Select a session or file from the left panel.
                      </div>
                    ) : (
                      <BorderlessWorkspace
                        sessions={sessions}
                        selectedProject={selectedProject}
                        projectPaneMode={projectPaneMode}
                        inlineSessionId={inlineSessionId}
                        inlineWorkspaceId={inlineWorkspaceId}
                        focusRequestId={workspaceFocusRequestId}
                        viewedFile={viewedFile}
                        onCloseFile={() => setViewedFile(null)}
                        onKillSession={handleTerminateSession}
                        killedSessionId={killedSessionId}
                        onEmpty={() => {
                          setInlineSessionId(null);
                          setSelectedProject(null);
                        }}
                      />
                    )}
                  </div>
                </div>
                {/* Home screen */}
                <div
                  className={`space-y-4 overflow-y-auto p-4 ${
                    selectedProject || inlineSessionId ? "hidden" : ""
                  }`}
                >
                  <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
                    <div className="mb-2 text-xs text-neutral-500">
                      Quick Session Launch
                    </div>
                    {projects.length === 0 ? (
                      <p className="text-sm text-neutral-600">
                        Add a project first, then launch sessions here.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_150px_160px_auto]">
                        <input
                          value={quickSessionName}
                          onChange={(e) => setQuickSessionName(e.target.value)}
                          placeholder="Session name (recommended)"
                          className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-300 focus:border-border-focus focus:outline-none"
                        />
                        <select
                          value={quickSessionProjectId}
                          onChange={(e) =>
                            setQuickSessionProjectId(e.target.value)
                          }
                          className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-300 focus:border-border-focus focus:outline-none"
                        >
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>
                              {project.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={quickSessionAgent}
                          onChange={(e) =>
                            setQuickSessionAgent(
                              e.target.value as NewSessionAgent,
                            )
                          }
                          className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-300 focus:border-border-focus focus:outline-none"
                        >
                          <option value="terminal">Terminal</option>
                          <option value="claude-code">Claude Code</option>
                          <option value="codex">Codex</option>
                          <option value="opencode">OpenCode</option>
                        </select>
                        {quickSessionAgent === "claude-code" && (
                          <button
                            onClick={() => setSkipPermissions((v) => !v)}
                            className={`rounded border px-2 py-1.5 text-[10px] font-medium transition ${
                              skipPermissions
                                ? "border-amber-500/50 bg-amber-500/15 text-amber-400"
                                : "border-neutral-700 text-neutral-500 hover:text-neutral-300"
                            }`}
                            title="dangerously-skip-permissions"
                          >
                            YOLO
                          </button>
                        )}
                        <button
                          onClick={handleQuickCreateSession}
                          disabled={creatingSession}
                          className="rounded border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-50"
                        >
                          {creatingSession ? "Starting..." : "Start"}
                        </button>
                      </div>
                    )}
                  </div>

                  <AuditLogPanel
                    sessions={sessions}
                    onNavigateSession={(sessionId) => {
                      const session = sessions.find((s) => s.id === sessionId);
                      if (session) {
                        openSessionInDashboard(session);
                      }
                    }}
                  />

                  <SshVaultPanel
                    onQuickConnect={handleVaultQuickConnect}
                    onNewProject={(profileId) => openSshProjectForm(profileId)}
                    onEditProfile={(profileId) => openSshVaultForm(profileId)}
                    onAddProfile={() => openSshVaultForm()}
                  />

                  <HomeFocusPanel
                    projects={projects}
                    sessions={sessions}
                    recentFiles={recentFiles}
                    onOpenSession={openSessionInDashboard}
                    onOpenRecentFile={openRecentFileShortcut}
                    onSelectProject={handleSelectProject}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {paletteOpen ? (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px]"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="mx-auto mt-[12vh] w-[min(760px,94vw)] rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-neutral-800 p-3">
              <input
                ref={paletteInputRef}
                value={paletteQuery}
                onChange={(event) => setPaletteQuery(event.target.value)}
                placeholder="Search projects, files, sessions (running/error/completed)..."
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 outline-none focus:border-border-focus"
              />
            </div>
            <div className="max-h-[58vh] overflow-y-auto p-2">
              {paletteResults.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-neutral-500">
                  No results
                </p>
              ) : (
                paletteResults.map((item, index) => (
                  <button
                    key={item.id}
                    onClick={item.action}
                    className={`mb-1 flex w-full items-start justify-between rounded px-3 py-2 text-left ${
                      index === paletteCursor
                        ? "bg-neutral-800 text-neutral-100"
                        : "text-neutral-300 hover:bg-neutral-800/70"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm">
                        {item.label}
                      </span>
                      <span className="block truncate text-xs text-neutral-500">
                        {item.description}
                      </span>
                    </span>
                    <span className="ml-2 rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-neutral-500">
                      {item.group}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
