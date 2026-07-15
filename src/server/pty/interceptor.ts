import { randomUUID } from "crypto";
import {
  getActiveRules,
  getInterceptorMode,
} from "@/server/pty/interceptorRules";
import { INTERCEPTOR_AUTO_DENY_MS } from "@/lib/constants";
import { auditLogger } from "@/server/audit/auditLogger";
import { attentionManager } from "@/server/attention/attentionManager";
import type {
  PendingApproval,
  InterceptorWarning,
  InterceptorRuleInfo,
  InterceptorMode,
} from "@/lib/types";

interface HeldApproval extends PendingApproval {
  heldData: string;
  timer: ReturnType<typeof setTimeout>;
}

type PendingCallback = (approval: PendingApproval) => void;
type WarnCallback = (warning: InterceptorWarning) => void;

/** Maximum input buffer size per session (64KB) — oversized pastes bypass rule checking */
const MAX_INPUT_BUFFER = 64 * 1024;

/** Allowlist deny rule — auto-block when command not in allowlist */
const ALLOWLIST_DENY_RULE: InterceptorRuleInfo = {
  id: "allowlist-deny",
  pattern: "*",
  description: "Command not in allowlist",
  severity: "block",
  enabled: true,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

/** Convert held approval to public shape */
function toPublicApproval(held: HeldApproval): PendingApproval {
  return {
    id: held.id,
    sessionId: held.sessionId,
    command: held.command,
    matchedRule: held.matchedRule,
    timestamp: held.timestamp,
  };
}

class CommandInterceptor {
  /** Per-session input accumulator — collects keystrokes until Enter */
  private inputBuffers = new Map<string, string>();

  /** Approvals waiting for user decision */
  private pendingApprovals = new Map<string, HeldApproval>();

  /** Per-session interceptor mode override (takes priority over global) */
  private sessionModes = new Map<string, InterceptorMode>();

  /** Cached active rules + mode (refreshed every CACHE_TTL_MS) */
  private cachedRules: InterceptorRuleInfo[] | null = null;
  private cachedMode: InterceptorMode | null = null;
  private cacheTimestamp = 0;
  private modeCacheTimestamp = 0;
  private static readonly CACHE_TTL_MS = 10_000;

  /** Compiled regex cache — pattern → RegExp */
  private compiledRegexes = new Map<string, RegExp>();

  /**
   * Intercept terminal input data for a session.
   * Returns true if the data should be forwarded to the PTY.
   * Returns false if the command was blocked (pending approval).
   *
   * Mode behavior:
   *   blacklist — only block/warn rules checked (original behavior)
   *   allowlist — allow match → pass, no match → auto-block
   *   hybrid    — allow match → pass, block/warn check, no match → pass
   */
  async intercept(
    sessionId: string,
    data: string,
    onPending: PendingCallback,
    onWarn: WarnCallback,
  ): Promise<boolean> {
    // Ctrl+C (\x03), Ctrl+D (\x04), Ctrl+Z (\x1a) — clear buffer
    if (data.includes("\x03") || data.includes("\x04") || data.includes("\x1a")) {
      this.inputBuffers.delete(sessionId);
      return true;
    }

    // Accumulate input
    let buffer = this.inputBuffers.get(sessionId) ?? "";
    buffer += data;

    // Buffer size cap — oversized pastes bypass rule checking
    if (Buffer.byteLength(buffer, "utf-8") > MAX_INPUT_BUFFER) {
      this.inputBuffers.set(sessionId, "");
      return true;
    }

    this.inputBuffers.set(sessionId, buffer);

    // Check for Enter key (\r or \n)
    if (!data.includes("\r") && !data.includes("\n")) {
      return true; // No command submitted yet — forward input normally
    }

    // Extract command from buffer (strip trailing newline chars)
    const command = buffer.replace(/[\r\n]+$/, "").trim();
    this.inputBuffers.set(sessionId, "");

    if (!command) {
      return true; // Empty command — forward normally
    }

    // Get active rules + effective mode (session override > global)
    const rules = await this.getActiveRulesCached();
    const mode = this.sessionModes.get(sessionId) ?? await this.getModeCached();

    // --- Mode: yolo — bypass all interception, approve everything ---
    if (mode === "yolo") {
      return true;
    }

    // Classify rules
    const allowRules = rules.filter((r) => r.severity === "allow");
    const blockWarnRules = rules.filter(
      (r) => r.severity === "block" || r.severity === "warn",
    );

    // Guard against ReDoS: truncate long commands
    const testInput = command.length > 1000 ? command.slice(0, 1000) : command;

    // --- Mode: blacklist — original behavior (allow rules ignored) ---
    if (mode === "blacklist") {
      return this.checkBlockWarn(
        sessionId,
        data,
        testInput,
        command,
        blockWarnRules,
        onPending,
        onWarn,
      );
    }

    // --- Mode: allowlist — allow match → pass, no match → auto-block ---
    if (mode === "allowlist") {
      if (this.matchesAny(testInput, allowRules)) {
        return true; // Safe command — pass immediately
      }
      // Not in allowlist → create auto-block pending approval
      return this.createBlock(
        sessionId,
        data,
        command,
        ALLOWLIST_DENY_RULE,
        onPending,
      );
    }

    // --- Mode: hybrid (default) — allow → block/warn → pass ---
    if (this.matchesAny(testInput, allowRules)) {
      return true; // Safe command — pass immediately
    }

    return this.checkBlockWarn(
      sessionId,
      data,
      testInput,
      command,
      blockWarnRules,
      onPending,
      onWarn,
    );
  }

  /**
   * Resolve a pending approval.
   * Returns the held data if approved, null if denied.
   */
  async resolve(
    approvalId: string,
    approved: boolean,
  ): Promise<{ sessionId: string; data: string } | null> {
    const held = this.pendingApprovals.get(approvalId);
    if (!held) return null;

    clearTimeout(held.timer);
    this.pendingApprovals.delete(approvalId);

    await auditLogger.log({
      eventType: approved ? "interceptor_approve" : "interceptor_deny",
      action: `${approved ? "Approved" : "Denied"}: ${held.command}`,
      sessionId: held.sessionId,
      detail: { approvalId, command: held.command, rule: held.matchedRule },
    });
    await attentionManager
      .resolveSource("approval", approvalId, "approval-required")
      .catch((error) => {
        console.error("[Attention] Failed to resolve approval:", error);
      });

    if (approved) {
      return { sessionId: held.sessionId, data: held.heldData };
    }

    return null;
  }

  /**
   * List all currently pending approvals.
   */
  getPending(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map(toPublicApproval);
  }

  getPendingById(approvalId: string): PendingApproval | null {
    const held = this.pendingApprovals.get(approvalId);
    return held ? toPublicApproval(held) : null;
  }

  /**
   * Cancel all pending approvals for a session (auto-deny).
   * Used when a session is detached to prevent orphaned approvals.
   */
  cancelPendingApprovals(sessionId: string): void {
    Array.from(this.pendingApprovals.entries()).forEach(([id, held]) => {
      if (held.sessionId === sessionId) {
        clearTimeout(held.timer);
        this.pendingApprovals.delete(id);
        void attentionManager
          .resolveSource("approval", id, "approval-required")
          .catch((error) => {
            console.error("[Attention] Failed to resolve approval:", error);
          });
      }
    });
  }

  /**
   * Approve all pending approvals (used when mode changes to yolo).
   */
  approveAllPending(): Array<{ sessionId: string; data: string }> {
    const results: Array<{ sessionId: string; data: string }> = [];
    Array.from(this.pendingApprovals.entries()).forEach(([id, held]) => {
      clearTimeout(held.timer);
      results.push({ sessionId: held.sessionId, data: held.heldData });
      this.pendingApprovals.delete(id);
      void attentionManager
        .resolveSource("approval", id, "approval-required")
        .catch((error) => {
          console.error("[Attention] Failed to resolve approval:", error);
        });
    });
    return results;
  }

  /**
   * Clear the input buffer for a session (e.g., on detach).
   */
  clearBuffer(sessionId: string): void {
    this.inputBuffers.delete(sessionId);
    this.sessionModes.delete(sessionId);
  }

  // --- Per-session mode management ---

  setSessionMode(sessionId: string, mode: InterceptorMode | null): void {
    if (mode === null) {
      this.sessionModes.delete(sessionId);
    } else {
      this.sessionModes.set(sessionId, mode);
    }
  }

  getSessionMode(sessionId: string): InterceptorMode | null {
    return this.sessionModes.get(sessionId) ?? null;
  }

  /** Set global mode directly (bypasses DB cache).
   *  When switching to yolo, auto-approves all pending approvals and returns them. */
  setGlobalModeDirect(mode: InterceptorMode): Array<{ sessionId: string; data: string }> {
    this.cachedMode = mode;
    this.modeCacheTimestamp = Date.now();
    if (mode === "yolo") {
      return this.approveAllPending();
    }
    return [];
  }

  // --- Private helpers ---

  /** Compile and cache a regex pattern */
  private compileRegex(pattern: string): RegExp {
    if (this.compiledRegexes.has(pattern)) {
      return this.compiledRegexes.get(pattern)!;
    }
    const regex = new RegExp(pattern);
    this.compiledRegexes.set(pattern, regex);
    return regex;
  }

  /** Test if command matches any rule in the list */
  private matchesAny(
    testInput: string,
    rules: InterceptorRuleInfo[],
  ): boolean {
    for (const rule of rules) {
      try {
        if (this.compileRegex(rule.pattern).test(testInput)) return true;
      } catch {
        continue;
      }
    }
    return false;
  }

  /** Run block/warn rules against a command */
  private async checkBlockWarn(
    sessionId: string,
    data: string,
    testInput: string,
    command: string,
    rules: InterceptorRuleInfo[],
    onPending: PendingCallback,
    onWarn: WarnCallback,
  ): Promise<boolean> {
    for (const rule of rules) {
      let matches = false;
      try {
        matches = this.compileRegex(rule.pattern).test(testInput);
      } catch {
        continue;
      }

      if (!matches) continue;

      if (rule.severity === "block") {
        return this.createBlock(sessionId, data, command, rule, onPending);
      }

      if (rule.severity === "warn") {
        onWarn({
          sessionId,
          command,
          matchedRule: rule,
          timestamp: new Date().toISOString(),
        });
        return true;
      }
    }

    return true; // No match — forward normally
  }

  /** Create a block pending approval and return false */
  private async createBlock(
    sessionId: string,
    data: string,
    command: string,
    rule: InterceptorRuleInfo,
    onPending: PendingCallback,
  ): Promise<false> {
    const approval: PendingApproval = {
      id: randomUUID(),
      sessionId,
      command,
      matchedRule: rule,
      timestamp: new Date().toISOString(),
    };

    await attentionManager.raiseForApproval(approval).catch((error) => {
      console.error("[Attention] Failed to record pending approval:", error);
    });

    const timer = setTimeout(() => {
      void this.resolve(approval.id, false);
    }, INTERCEPTOR_AUTO_DENY_MS);
    this.pendingApprovals.set(approval.id, {
      ...approval,
      heldData: data,
      timer,
    });

    onPending(approval);

    void auditLogger.log({
      eventType: "interceptor_pending",
      action: `Permission requested: ${command}`,
      sessionId,
      detail: { rule: rule.description, command },
    });

    return false;
  }

  /** Invalidate the cache (e.g., after mode or rule change). */
  invalidateCache(): void {
    this.cachedRules = null;
    this.cachedMode = null;
    this.cacheTimestamp = 0;
    this.modeCacheTimestamp = 0;
    this.compiledRegexes.clear();
  }

  // --- Caching ---

  private isCacheValid(timestamp: number): boolean {
    return Date.now() - timestamp < CommandInterceptor.CACHE_TTL_MS;
  }

  private async getActiveRulesCached(): Promise<InterceptorRuleInfo[]> {
    if (this.cachedRules && this.isCacheValid(this.cacheTimestamp)) {
      return this.cachedRules;
    }

    this.cachedRules = await getActiveRules();
    this.cacheTimestamp = Date.now();
    return this.cachedRules;
  }

  private async getModeCached(): Promise<InterceptorMode> {
    if (this.cachedMode && this.isCacheValid(this.modeCacheTimestamp)) {
      return this.cachedMode;
    }

    this.cachedMode = await getInterceptorMode();
    this.modeCacheTimestamp = Date.now();
    return this.cachedMode;
  }
}

export const commandInterceptor = new CommandInterceptor();
