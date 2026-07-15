import { shellQuote } from "@/lib/shellQuote";

export const AGENT_TYPES = {
  CLAUDE: "claude-code",
  TERMINAL: "terminal",
  CODEX: "codex",
  OPENCODE: "opencode",
} as const;

export type SupportedAgentType = (typeof AGENT_TYPES)[keyof typeof AGENT_TYPES];

export interface AgentLaunchOptions {
  resumeSessionRef?: string;
  dangerouslySkipPermissions?: boolean;
}

export interface AgentCommandSpec {
  command: string;
  args: string[];
}

export interface AgentProvider {
  readonly type: SupportedAgentType;
  readonly displayName: string;
  buildLocalCommand(options: AgentLaunchOptions): AgentCommandSpec | null;
  buildContainerCommand(workdir: string, options: AgentLaunchOptions): string;
  buildRemoteCommand(path: string, options: AgentLaunchOptions): string;
}

const READY_MARKER_CMD = "printf '\\033]777;orbit-ready\\007'";
const LOGIN_SHELL = process.env.SHELL?.trim() || "/bin/zsh";

function loginShellScript(script: string): AgentCommandSpec {
  return {
    command: LOGIN_SHELL,
    args: ["-lic", script],
  };
}

function fallbackInteractiveShell(): string {
  return 'exec "${SHELL:-/bin/zsh}" -l';
}

function runAgentOrFallback(
  displayName: string,
  commandCandidates: string[],
  args: string[],
): string {
  const quotedArgs =
    args.length > 0 ? ` ${args.map(shellQuote).join(" ")}` : "";
  const checks = commandCandidates
    .map((command) => {
      const quotedCommand = shellQuote(command);
      return (
        `if command -v ${quotedCommand} >/dev/null 2>&1; then ` +
        `${command}${quotedArgs}; status=$?; ` +
        `echo "[Agent Orbit] ${displayName} exited with status ${"$"}status."; ` +
        `${fallbackInteractiveShell()}; fi`
      );
    })
    .join("; ");

  return (
    `${READY_MARKER_CMD}; ${checks}; ` +
    `echo "[Agent Orbit] ${displayName} was not found in login shell PATH."; ` +
    `echo "[Agent Orbit] Install ${displayName} or add it to your shell profile PATH."; ` +
    fallbackInteractiveShell()
  );
}

function remoteTerminalCdCommand(path: string): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "~" || trimmed === "$HOME") {
    return "cd ~";
  }
  return `cd ${shellQuote(trimmed)} 2>/dev/null || cd ~`;
}

const terminalProvider: AgentProvider = {
  type: AGENT_TYPES.TERMINAL,
  displayName: "Terminal",
  buildLocalCommand: () => null,
  buildContainerCommand: (workdir) => {
    const quotedPath = shellQuote(workdir);
    return `cd ${quotedPath} 2>/dev/null || cd /; ${READY_MARKER_CMD}; exec /bin/bash -il`;
  },
  buildRemoteCommand: (path) =>
    `printf '\\r\\033[2K'; ${remoteTerminalCdCommand(path)}; stty echo 2>/dev/null || true\r`,
};

function createCliProvider(
  type: "codex" | "opencode",
  displayName: string,
): AgentProvider {
  return {
    type,
    displayName,
    buildLocalCommand: () =>
      loginShellScript(runAgentOrFallback(type, [type], [])),
    buildContainerCommand: (workdir) => {
      const quotedPath = shellQuote(workdir);
      return `cd ${quotedPath} 2>/dev/null || cd /; ${READY_MARKER_CMD}; if command -v ${type} >/dev/null 2>&1; then exec ${type}; else echo "[Agent Orbit] ${type} not found in container PATH."; exec /bin/bash -il; fi`;
    },
    buildRemoteCommand: (path) =>
      `cd ${shellQuote(path)} && ${READY_MARKER_CMD} && ${type}\r`,
  };
}

const claudeProvider: AgentProvider = {
  type: AGENT_TYPES.CLAUDE,
  displayName: "Claude",
  buildLocalCommand: (options) => {
    const args: string[] = [];
    if (options.resumeSessionRef?.trim()) {
      args.push("--resume", options.resumeSessionRef.trim());
    }
    if (options.dangerouslySkipPermissions) {
      args.push("--dangerously-skip-permissions");
    }
    return loginShellScript(
      runAgentOrFallback("claude/claude-code", ["claude", "claude-code"], args),
    );
  },
  buildContainerCommand: (workdir, options) => {
    const quotedPath = shellQuote(workdir);
    const resumeArgs = options.resumeSessionRef?.trim()
      ? ` --resume ${shellQuote(options.resumeSessionRef.trim())}`
      : "";
    const claudeCommand =
      `if command -v claude >/dev/null 2>&1; then exec claude${resumeArgs}; ` +
      `elif command -v claude-code >/dev/null 2>&1; then exec claude-code${resumeArgs}; ` +
      `else echo "[Agent Orbit] claude/claude-code not found in container PATH."; exec /bin/sh; fi`;
    return `cd ${quotedPath} 2>/dev/null || cd /; ${READY_MARKER_CMD}; ${claudeCommand}`;
  },
  buildRemoteCommand: (path, options) => {
    const resumeArgs = options.resumeSessionRef?.trim()
      ? ` --resume ${shellQuote(options.resumeSessionRef.trim())}`
      : "";
    const skipFlag = options.dangerouslySkipPermissions
      ? " --dangerously-skip-permissions"
      : "";
    return `cd ${shellQuote(path)} && ${READY_MARKER_CMD} && claude${resumeArgs}${skipFlag}\r`;
  },
};

const PROVIDERS: ReadonlyMap<string, AgentProvider> = new Map([
  [AGENT_TYPES.TERMINAL, terminalProvider],
  [AGENT_TYPES.CODEX, createCliProvider(AGENT_TYPES.CODEX, "Codex")],
  [AGENT_TYPES.OPENCODE, createCliProvider(AGENT_TYPES.OPENCODE, "OpenCode")],
  [AGENT_TYPES.CLAUDE, claudeProvider],
]);

export function getAgentProvider(agentType: string): AgentProvider {
  const provider = PROVIDERS.get(agentType);
  if (!provider) throw new Error(`Unsupported agent type: ${agentType}`);
  return provider;
}

export function buildDockerExecArgs(
  container: string,
  workdir: string,
  agentType: string,
  options: AgentLaunchOptions,
): string[] {
  return [
    "exec",
    "-it",
    container,
    "/bin/bash",
    "-ilc",
    getAgentProvider(agentType).buildContainerCommand(workdir, options),
  ];
}

export function buildRemoteDockerCommand(
  container: string,
  workdir: string,
  agentType: string,
  options: AgentLaunchOptions,
): string {
  const inner = getAgentProvider(agentType).buildContainerCommand(
    workdir,
    options,
  );
  return `docker exec -it ${shellQuote(container.trim())} /bin/bash -ilc ${shellQuote(inner)}\r`;
}
