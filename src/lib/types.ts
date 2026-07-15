// --- Socket.io Event Contracts ---

export interface ServerToClientEvents {
  "terminal-data": (data: string) => void;
  "terminal-data-compressed": (data: Buffer) => void;
  "session-update": (session: SessionInfo) => void;
  "session-list": (sessions: SessionInfo[]) => void;
  "session-exit": (sessionId: string, exitCode: number) => void;
  // Phase 2: SSH
  "ssh-status": (status: SshConnectionStatus) => void;
  // Phase 3: Skill Graph
  "graph-state": (state: GraphState) => void;
  "skill-trace": (trace: SkillTrace) => void;
  // Bootstrap ready signal
  "session-ready": (sessionId: string) => void;
  // Phase 4: Interceptor
  "interceptor-pending": (approval: PendingApproval) => void;
  "interceptor-resolved": (approvalId: string, approved: boolean) => void;
  "interceptor-warn": (warning: InterceptorWarning) => void;
  "interceptor-mode-changed": (mode: InterceptorMode) => void;
  "session-mode-changed": (
    sessionId: string,
    mode: InterceptorMode | null,
  ) => void;
  // Observability
  "session-event": (event: SessionEvent) => void;
  "session-metrics": (snapshot: SessionMetricsSnapshot) => void;
  // OSC 777 notifications
  "session-notify": (notification: SessionNotification) => void;
  "session-context": (ctx: SessionContext) => void;
  // Multi-agent coordination
  "task-update": (task: AgentTaskInfo) => void;
  "file-lock-change": (event: FileLockEvent) => void;
}

export interface ClientToServerEvents {
  "dashboard-join": () => void;
  "terminal-data": (data: string) => void;
  "terminal-resize": (size: { cols: number; rows: number }) => void;
  "session-attach": (
    sessionId: string,
    callback: (res: { ok: boolean; error?: string }) => void,
  ) => void;
  "session-detach": () => void;
  "session-list": (
    projectId: string | null,
    callback: (sessions: SessionInfo[]) => void,
  ) => void;
  // Phase 2: SSH
  "ssh-connect": (
    configId: string,
    callback: (res: { ok: boolean; error?: string }) => void,
  ) => void;
  "ssh-disconnect": (configId: string) => void;
  "ssh-status-request": (
    configId: string,
    callback: (status: SshConnectionStatus) => void,
  ) => void;
  // Phase 3: Skill Graph
  "graph-subscribe": (
    projectId: string,
    callback: (state: GraphState) => void,
  ) => void;
  "graph-unsubscribe": (projectId: string) => void;
  // Phase 4: Interceptor
  "interceptor-approve": (approvalId: string) => void;
  "interceptor-deny": (approvalId: string) => void;
  "set-interceptor-mode": (
    mode: InterceptorMode,
    callback: (res: { ok: boolean; mode: InterceptorMode }) => void,
  ) => void;
  "set-session-mode": (
    sessionId: string,
    mode: InterceptorMode | null,
    callback: (res: { ok: boolean }) => void,
  ) => void;
  "get-session-mode": (
    sessionId: string,
    callback: (mode: InterceptorMode | null) => void,
  ) => void;
  // Observability
  "metrics-subscribe": (
    sessionId: string,
    callback: (snapshot: SessionMetricsSnapshot) => void,
  ) => void;
  "metrics-unsubscribe": (sessionId: string) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  attachedSessionId: string | null;
  subscribedGraphProjectId?: string | null;
  subscribedMetricsSessionId?: string | null;
}

// --- OSC 777 Notifications ---

export interface SessionNotification {
  sessionId: string;
  title: string;
  body: string;
  timestamp: string;
}

export interface SessionContext {
  sessionId: string;
  cwd?: string;
  gitBranch?: string;
}

// --- Session Info (API response) ---

export type SessionStatus = "active" | "paused" | "terminated";

export interface SessionInfo {
  id: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  name: string | null;
  agentType: string;
  sessionRef: string;
  status: SessionStatus;
  lastContext: string | null;
  createdAt: string;
  updatedAt: string;
  source?: "orbit" | "claude-history";
}

// --- Project Info (API response) ---

export type ProjectType = "LOCAL" | "SSH" | "DOCKER";

export type ProjectHarnessProvider =
  | "oh-my-opencode"
  | "claude-code"
  | "codex"
  | "terminal";

export interface ProjectHarnessConfigInfo {
  id: string;
  projectId: string;
  enabled: boolean;
  provider: ProjectHarnessProvider;
  profileName: string | null;
  autoApproveSafe: boolean;
  maxParallel: number;
  config: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectInfo {
  id: string;
  name: string;
  type: ProjectType;
  color: string;
  path: string;
  sshConfigId?: string | null;
  sshLabel?: string | null;
  sshHost?: string | null;
  dockerContainer?: string | null;
  sessionCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertProjectHarnessRequest {
  enabled?: boolean;
  provider?: ProjectHarnessProvider;
  profileName?: string | null;
  autoApproveSafe?: boolean;
  maxParallel?: number;
  config?: string;
}

export interface ContextResourceItem {
  uri: string;
  title: string;
  description: string;
}

export interface ProjectContextResource {
  uri: string;
  project: ProjectInfo;
  activeSessions: number;
  harnessEnabled: boolean;
  next: ContextResourceItem[];
}

export interface SessionContextResource {
  uri: string;
  session: SessionInfo;
  projectPath: string;
  next: ContextResourceItem[];
}

export type ChatMessageRole = "user" | "assistant";

export interface SessionChatMessageInfo {
  id: string;
  sessionId: string;
  role: ChatMessageRole;
  text: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReplaceSessionChatMessagesRequest {
  messages: Array<{
    role: ChatMessageRole;
    text: string;
  }>;
}

export interface WorkspaceLayoutInfo {
  id: string;
  projectId: string | null;
  name: string;
  tree: string;
  activePaneId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWorkspaceLayoutRequest {
  name: string;
  tree: string;
  activePaneId?: string | null;
}

export interface UpdateWorkspaceLayoutRequest {
  name?: string;
  tree?: string;
  activePaneId?: string | null;
}

// --- API Request/Response ---

export interface CreateProjectRequest {
  name: string;
  type: ProjectType;
  color?: string;
  path: string;
  sshConfigId?: string;
  dockerContainer?: string;
}

export interface CreateSessionRequest {
  projectId: string;
  agentType: string;
  name?: string;
  cols?: number;
  rows?: number;
  resumeSessionRef?: string;
  dangerouslySkipPermissions?: boolean;
}

export interface ApiResponse<T> {
  data: T;
}

export interface ApiError {
  error: string;
}

// --- Filesystem Browse ---

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface BrowseResponse {
  current: string;
  parent: string | null;
  entries: DirEntry[];
}

export interface ProjectFileEntryInfo {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number | null;
  mtimeMs: number | null;
}

export interface ProjectFileListResponse {
  current: string;
  parent: string | null;
  entries: ProjectFileEntryInfo[];
}

export interface ProjectFileSearchResponse {
  query: string;
  root: string;
  entries: ProjectFileEntryInfo[];
  truncated: boolean;
  visited: number;
}

export interface ProjectFileReadResponse {
  path: string;
  content: string | null;
  isBinary: boolean;
  size: number;
  mtimeMs: number;
  encoding: "utf8" | "binary";
}

export interface ProjectFileWriteRequest {
  content: string;
  expectedMtimeMs?: number | null;
  create?: boolean;
}

export interface ProjectFileWriteResponse {
  ok: true;
  mtimeMs: number;
  size: number;
}

export interface ProjectFileMkdirRequest {
  path: string;
}

export interface ProjectFileRenameRequest {
  from: string;
  to: string;
}

export interface ProjectFileDeleteRequest {
  path: string;
  recursive?: boolean;
}

export interface ProjectFileCopyRequest {
  from: string;
  to: string;
  overwrite?: boolean;
  destProjectId?: string;
}

export interface ProjectFileMoveRequest {
  from: string;
  to: string;
  overwrite?: boolean;
  destProjectId?: string;
}

export interface ProjectFileUploadedItem {
  name: string;
  path: string;
  size: number;
}

export interface ProjectFileUploadResponse {
  uploaded: ProjectFileUploadedItem[];
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  status: string;
}

export interface ProjectAgentInfo {
  id: string;
  projectId: string;
  name: string;
  agentType: "terminal" | "claude-code" | "codex" | "opencode";
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectAgentRequest {
  projectId: string;
  name: string;
  agentType: "terminal" | "claude-code" | "codex" | "opencode";
}

// --- Phase 2: SSH & PWA ---

export interface SshConfigInfo {
  id: string;
  label?: string | null;
  tags?: string | null;
  host: string;
  port: number;
  username: string;
  authMethod: "key" | "password";
  keyPath: string | null;
  defaultPath?: string | null;
  defaultDockerContainer?: string | null;
  proxyConfigId?: string | null;
  createdAt: string;
}

export type SshConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export interface SshConnectionStatus {
  configId: string;
  state: SshConnectionState;
  error?: string;
}

export interface CreateSshConfigRequest {
  label?: string;
  tags?: string;
  host: string;
  port?: number;
  username: string;
  authMethod: "key" | "password";
  keyPath?: string;
  password?: string;
  defaultPath?: string;
  defaultDockerContainer?: string;
  proxyConfigId?: string | null;
}

// --- Phase 3: Skill Graph ---

export type SkillNodeStatus = "idle" | "running" | "success" | "error";

export interface SkillNodeInfo {
  id: string;
  projectId: string | null;
  name: string;
  description: string | null;
  mcpEndpoint: string | null;
  config: string;
  posX: number;
  posY: number;
  nodeType: string;
  status?: SkillNodeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SkillEdgeInfo {
  id: string;
  sourceId: string;
  targetId: string;
  label: string | null;
  animated: boolean;
  createdAt: string;
}

export interface GraphState {
  projectId: string;
  nodes: SkillNodeInfo[];
  edges: SkillEdgeInfo[];
  readOnly?: boolean;
  source?: "db" | "skill_graph_fs";
}

export interface SkillTrace {
  skillId: string;
  projectId: string;
  status: SkillNodeStatus;
  timestamp: string;
}

export interface CreateSkillRequest {
  projectId: string;
  name: string;
  description?: string;
  mcpEndpoint?: string;
  nodeType?: string;
  posX?: number;
  posY?: number;
}

export interface UpdateSkillRequest {
  name?: string;
  description?: string;
  mcpEndpoint?: string;
  config?: string;
  posX?: number;
  posY?: number;
  nodeType?: string;
}

export interface CreateSkillEdgeRequest {
  sourceId: string;
  targetId: string;
  label?: string;
  animated?: boolean;
}

// --- Phase 4: Interceptor & Delta ---

export type InterceptorSeverity = "warn" | "block" | "allow";

export type InterceptorMode = "blacklist" | "allowlist" | "hybrid" | "yolo";

export interface InterceptorRuleInfo {
  id: string;
  pattern: string;
  description: string;
  severity: InterceptorSeverity;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PendingApproval {
  id: string;
  sessionId: string;
  command: string;
  matchedRule: InterceptorRuleInfo;
  timestamp: string;
}

export interface InterceptorWarning {
  sessionId: string;
  command: string;
  matchedRule: InterceptorRuleInfo;
  timestamp: string;
}

export interface CreateInterceptorRuleRequest {
  pattern: string;
  description: string;
  severity?: InterceptorSeverity;
  enabled?: boolean;
}

// --- Observability ---

export type SessionEventType =
  | "file_edit"
  | "command_run"
  | "test_result"
  | "error"
  | "tool_call"
  | "info";

export interface SessionEvent {
  id: string;
  sessionId: string;
  type: SessionEventType;
  summary: string;
  raw: string;
  timestamp: string;
}

export interface SessionMetrics {
  sessionId: string;
  eventCounts: Record<SessionEventType, number>;
  totalEvents: number;
  errorRate: number;
  activeDurationMs: number;
  lastActivityAt: string;
  startedAt: string;
}

export interface SessionMetricsSnapshot {
  metrics: SessionMetrics;
  recentEvents: SessionEvent[];
}

// --- Token/Cost Tracking ---

export interface SessionTokenInfo {
  sessionId: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number;
  model?: string;
}

// --- Audit Log ---

export type AuditEventType =
  | "interceptor_approve"
  | "interceptor_deny"
  | "session_create"
  | "session_terminate"
  | "session_fork"
  | "session_event_error"
  | "session_event_tool"
  | "session_event_command"
  | "interceptor_pending"
  | "ssh_connect"
  | "ssh_disconnect"
  | "mode_change";

export interface AuditLogInfo {
  id: string;
  sessionId: string | null;
  projectId: string | null;
  projectName: string | null;
  projectColor: string | null;
  eventType: AuditEventType;
  action: string;
  detail: string | null;
  createdAt: string;
}

// --- Session Checkpoint ---

export interface SessionCheckpointInfo {
  id: string;
  sessionId: string;
  name: string;
  cwd: string | null;
  metadata: string | null;
  createdAt: string;
}

// --- Multi-Agent Coordination ---

export type AgentTaskStatus = "pending" | "in_progress" | "done" | "blocked";

export interface AgentTaskInfo {
  id: string;
  projectId: string;
  sessionId: string | null;
  title: string;
  description: string | null;
  status: AgentTaskStatus;
  priority: number;
  assignee: string | null;
  deps: string | null;
  files: string | null;
  result: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FileLockInfo {
  id: string;
  projectId: string;
  filePath: string;
  sessionId: string;
  lineRange: string;
  description: string | null;
  createdAt: string;
}

export type FileLockEvent =
  | { type: "acquired"; lock: FileLockInfo }
  | { type: "released"; projectId: string; filePath: string };

// --- Agent Run Ledger ---

export type AgentRunStatus = "running" | "completed" | "failed" | "cancelled";

export type ExecutionContextKind = "local" | "ssh" | "docker" | "git-worktree";

export interface ExecutionContextSnapshot {
  kind: ExecutionContextKind;
  path: string;
  sshConfigId: string | null;
  dockerContainer: string | null;
  worktreePath?: string | null;
  branch?: string | null;
}

export type AgentRunEventType =
  | "run-created"
  | "run-updated"
  | "terminal-input"
  | "terminal-output"
  | "session-ready"
  | "session-exit"
  | "system";

export interface AgentRunInfo {
  id: string;
  projectId: string;
  sessionId: string | null;
  taskId: string | null;
  runRef: string;
  agentType: string;
  title: string | null;
  status: AgentRunStatus;
  attempt: number;
  contextSnapshot: ExecutionContextSnapshot;
  metadata: Record<string, unknown>;
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
  eventCount: number;
}

export interface AgentRunEventInfo {
  id: string;
  runId: string;
  seq: number;
  cursor: string;
  globalSeq: number;
  globalCursor: string;
  type: AgentRunEventType;
  source: string | null;
  payload: unknown;
  createdAt: string;
}

export interface CreateAgentRunRequest {
  projectId: string;
  sessionId?: string | null;
  taskId?: string | null;
  runRef?: string;
  agentType: string;
  title?: string | null;
  contextSnapshot?: ExecutionContextSnapshot;
  metadata?: Record<string, unknown>;
}

export interface UpdateAgentRunRequest {
  title?: string | null;
  status?: AgentRunStatus;
  metadata?: Record<string, unknown>;
}

export interface ListAgentRunsOptions {
  projectId?: string;
  sessionId?: string;
  taskId?: string;
  status?: AgentRunStatus;
  limit?: number;
}

export interface ListAgentRunEventsOptions {
  after?: string;
  limit?: number;
  type?: AgentRunEventType;
}

export interface ListGlobalAgentRunEventsOptions extends ListAgentRunEventsOptions {
  projectId?: string;
  sessionId?: string;
}

// --- Operator Attention Inbox ---

export type AttentionSeverity = "info" | "warning" | "error";
export type AttentionStatus = "open" | "acknowledged" | "resolved";

export interface AttentionItemInfo {
  id: string;
  projectId: string;
  sessionId: string | null;
  runId: string | null;
  sourceType: string;
  sourceId: string;
  kind: string;
  severity: AttentionSeverity;
  status: AttentionStatus;
  title: string;
  body: string | null;
  metadata: Record<string, unknown>;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RaiseAttentionRequest {
  projectId: string;
  sessionId?: string | null;
  runId?: string | null;
  sourceType: string;
  sourceId: string;
  kind: string;
  severity?: AttentionSeverity;
  title: string;
  body?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ListAttentionOptions {
  projectId?: string;
  sessionId?: string;
  runId?: string;
  status?: AttentionStatus;
  limit?: number;
}
