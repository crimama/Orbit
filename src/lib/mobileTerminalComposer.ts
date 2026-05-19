import {
  composeCompatibilityHangulJamo,
  decomposeCompleteHangulToCompatibilityJamo,
} from "@/lib/hangulJamo";

export interface MobileComposerSendPlan {
  payloads: string[];
  clearDraft: boolean;
  refocus: boolean;
}

export function normalizeMobileTerminalDraft(draft: string): string {
  return composeCompatibilityHangulJamo(
    decomposeCompleteHangulToCompatibilityJamo(draft),
  );
}

export function resolveMobileDraftCommit(
  draft: string,
  suffix = "",
): MobileComposerSendPlan {
  const text = normalizeMobileTerminalDraft(draft);
  if (!text && !suffix) {
    return { payloads: [], clearDraft: false, refocus: false };
  }
  return { payloads: [`${text}${suffix}`], clearDraft: true, refocus: true };
}

export function resolveMobileControlInput(
  draft: string,
  data: string,
): MobileComposerSendPlan {
  const text = normalizeMobileTerminalDraft(draft);

  if (text) {
    if (data === "\r" || data === "\t") {
      return { payloads: [`${text}${data}`], clearDraft: true, refocus: true };
    }

    if (data.startsWith("\x1b[")) {
      return { payloads: [text, data], clearDraft: true, refocus: true };
    }

    if (
      data === "\x1b" ||
      data === "\x03" ||
      data === "\x04" ||
      data === "\x1a"
    ) {
      return { payloads: [data], clearDraft: true, refocus: true };
    }

    if (data.length === 1 && data >= " ") {
      return { payloads: [`${text}${data}`], clearDraft: true, refocus: true };
    }
  }

  return { payloads: data ? [data] : [], clearDraft: false, refocus: true };
}
