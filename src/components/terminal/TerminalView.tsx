"use client";

import {
  useEffect,
  useRef,
  useCallback,
  useState,
  type CompositionEvent as ReactCompositionEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import pako from "pako";
import type { OrbitSocket } from "@/lib/socketClient";
import { useTheme } from "@/lib/hooks/useTheme";
import { useSocket } from "@/lib/useSocket";
import { useToast } from "@/hooks/useToast";
import {
  getTerminalTheme,
  TERMINAL_FONT_FAMILY,
} from "@/lib/terminalAppearance";
import {
  composeCompatibilityHangulJamo,
  containsCompleteHangul,
  containsHangulJamo,
  decomposeCompleteHangulToCompatibilityJamo,
} from "@/lib/hangulJamo";

interface TerminalViewProps {
  sessionId: string;
  socket?: OrbitSocket;
  connected?: boolean;
  onExit?: (exitCode: number) => void;
  onInputReady?: (sendInput: ((data: string) => void) | null) => void;
  fontSize?: number;
  disableStdin?: boolean;
  bufferImeInput?: boolean;
  resizeSignal?: number;
  mobileViewport?: boolean;
  mobileInputShim?: boolean;
}

const TOUCH_TAP_THRESHOLD_PX = 10;
const MOBILE_TOUCH_TAP_THRESHOLD_PX = 6;
const IME_DUPLICATE_SUPPRESS_MS = 120;
const MOBILE_IME_DEBUG_STORAGE_KEY = "orbit:mobile-ime-debug";
const SKELETON_BARS = [44, 72, 58, 80, 36];

type WebglState = "idle" | "active" | "fallback";

function shouldBufferMobileHangulText(
  rawValue: string,
  normalizedValue: string,
): boolean {
  return (
    containsHangulJamo(rawValue) ||
    containsHangulJamo(normalizedValue) ||
    containsCompleteHangul(rawValue) ||
    containsCompleteHangul(normalizedValue)
  );
}

function hasMobileHangulInput(value: string): boolean {
  return containsHangulJamo(value) || containsCompleteHangul(value);
}

function debugMobileIme(event: string, details: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  try {
    if (window.localStorage.getItem(MOBILE_IME_DEBUG_STORAGE_KEY) !== "1") {
      return;
    }
  } catch {
    return;
  }
  console.debug("[MobileIME]", event, details);
}

function normalizeMobileHangulText(value: string): string {
  return composeCompatibilityHangulJamo(
    decomposeCompleteHangulToCompatibilityJamo(value),
  );
}

function shouldCommitPendingBeforeMobileControl(data: string): boolean {
  return (
    data === "\r" ||
    data === "\t" ||
    data.startsWith("\x1b[") ||
    (data.length === 1 && data >= " ")
  );
}

export default function TerminalView({
  sessionId,
  socket,
  connected,
  onExit,
  onInputReady,
  fontSize = 14,
  disableStdin = false,
  bufferImeInput = false,
  resizeSignal = 0,
  mobileViewport = false,
  mobileInputShim = false,
}: TerminalViewProps) {
  const { socket: fallbackSocket, connected: fallbackConnected } = useSocket();
  const { theme } = useTheme();
  const activeSocket = socket ?? fallbackSocket;
  const activeConnected = connected ?? fallbackConnected;
  const [ready, setReady] = useState(false);
  const [webglState, setWebglState] = useState<WebglState>("idle");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const toast = useToast();
  const [selectionText, setSelectionText] = useState("");
  const [selectionCoords, setSelectionCoords] = useState<{ x: number; y: number } | null>(null);
  const [lastErrorEvent, setLastErrorEvent] = useState<import("@/lib/types").SessionEvent | null>(null);
  const searchAddonRef = useRef<import("@xterm/addon-search").SearchAddon | null>(null);
  const [mobilePendingPreview, setMobilePendingPreview] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<import("@xterm/xterm").Terminal | null>(null);
  const fitAddonRef = useRef<import("@xterm/addon-fit").FitAddon | null>(null);
  const webglAddonRef = useRef<{ dispose(): void } | null>(null);
  const attachedRef = useRef(false);
  const chunksRef = useRef<string[]>([]);
  const scrollbackInfoRef = useRef<{ totalLines: number; hasMore: boolean; offset: number }>({
    totalLines: 0,
    hasMore: false,
    offset: 0,
  });
  const hasReceivedInitialRef = useRef(false);
  const isLoadingScrollbackRef = useRef(false);
  const onExitRef = useRef(onExit);
  const fontSizeRef = useRef(fontSize);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const prevConnectedRef = useRef(activeConnected);

  const handleMouseUpOrTouchEnd = (e: React.MouseEvent | React.TouchEvent) => {
    const term = termRef.current;
    if (!term) return;
    const text = term.getSelection().trim();
    if (text) {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();

      let clientX = 0;
      let clientY = 0;
      if ("changedTouches" in e) {
        const touch = e.changedTouches[0] || e.touches[0];
        clientX = touch?.clientX ?? 0;
        clientY = touch?.clientY ?? 0;
      } else {
        clientX = (e as React.MouseEvent).clientX;
        clientY = (e as React.MouseEvent).clientY;
      }

      setSelectionCoords({
        x: clientX - rect.left,
        y: clientY - rect.top - 40,
      });
    } else {
      setSelectionCoords(null);
    }
  };
  const mobileInputRef = useRef<HTMLTextAreaElement>(null);
  const mobileInputSendRef = useRef<((data: string) => void) | null>(null);
  const mobileInputComposingRef = useRef(false);
  const mobileCompositionDraftRef = useRef("");
  const mobilePendingTextRef = useRef("");
  const mobilePendingTimerRef = useRef<number | null>(null);
  const mobileSuppressRef = useRef<{ value: string; until: number }>({
    value: "",
    until: 0,
  });
  const shouldUseMobileInputShim = mobileViewport && mobileInputShim;

  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);

  useEffect(() => {
    fontSizeRef.current = fontSize;
  }, [fontSize]);

  const handleResize = useCallback(() => {
    const container = containerRef.current;
    if (!fitAddonRef.current || !termRef.current || !container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    fitAddonRef.current.fit();
    if (activeSocket && attachedRef.current) {
      activeSocket.emit("terminal-resize", {
        cols: termRef.current.cols,
        rows: termRef.current.rows,
      });
    }
  }, [activeSocket]);

  const schedulePostAttachResize = useCallback(() => {
    if (typeof window === "undefined") {
      handleResize();
      return;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        handleResize();
      });
    });
  }, [handleResize]);

  const resetMobileInput = useCallback(() => {
    const input = mobileInputRef.current;
    if (!input || mobileInputComposingRef.current) return;
    input.value = "";
    try {
      input.setSelectionRange(0, 0);
    } catch {
      // Hidden mobile textareas can reject selection changes in some browsers.
    }
  }, []);

  const restoreMobileInputDraft = useCallback(() => {
    const input = mobileInputRef.current;
    const pending = mobilePendingTextRef.current;
    if (!input || !pending || input.value) return;
    input.value = composeCompatibilityHangulJamo(pending);
    try {
      input.setSelectionRange(input.value.length, input.value.length);
    } catch {
      // Hidden mobile textareas can reject selection changes in some browsers.
    }
  }, []);

  const handleMobileInputFocus = useCallback(() => {
    if (mobilePendingTextRef.current) {
      restoreMobileInputDraft();
      return;
    }
    resetMobileInput();
  }, [resetMobileInput, restoreMobileInputDraft]);

  const focusMobileInput = useCallback(() => {
    if (!shouldUseMobileInputShim) return;
    if (mobilePendingTextRef.current) {
      restoreMobileInputDraft();
    } else {
      resetMobileInput();
    }
    mobileInputRef.current?.focus({ preventScroll: true });
  }, [resetMobileInput, restoreMobileInputDraft, shouldUseMobileInputShim]);

  const sendMobileInput = useCallback(
    (data: string) => {
      if (!data) return;
      mobileInputSendRef.current?.(data);
      window.setTimeout(resetMobileInput, 0);
    },
    [resetMobileInput],
  );

  const shouldSuppressMobileInput = useCallback((data: string) => {
    const suppress = mobileSuppressRef.current;
    return Boolean(
      data && data === suppress.value && Date.now() < suppress.until,
    );
  }, []);

  const markMobileInputCommitted = useCallback((data: string) => {
    mobileSuppressRef.current = {
      value: data,
      until: Date.now() + IME_DUPLICATE_SUPPRESS_MS,
    };
  }, []);

  const clearMobilePendingText = useCallback((reason: string) => {
    if (mobilePendingTimerRef.current != null) {
      window.clearTimeout(mobilePendingTimerRef.current);
      mobilePendingTimerRef.current = null;
    }
    if (mobilePendingTextRef.current) {
      debugMobileIme("pending-clear", {
        reason,
        value: mobilePendingTextRef.current,
      });
    }
    mobilePendingTextRef.current = "";
    setMobilePendingPreview("");
  }, []);

  const flushMobilePendingText = useCallback(
    (reason: string) => {
      if (mobilePendingTimerRef.current != null) {
        window.clearTimeout(mobilePendingTimerRef.current);
        mobilePendingTimerRef.current = null;
      }

      const pending = mobilePendingTextRef.current;
      if (!pending) return false;

      const composed = composeCompatibilityHangulJamo(pending);
      debugMobileIme("pending-flush", {
        reason,
        pending,
        composed,
      });
      mobilePendingTextRef.current = "";
      setMobilePendingPreview("");
      if (!composed) {
        resetMobileInput();
        return false;
      }

      markMobileInputCommitted(composed);
      sendMobileInput(composed);
      return true;
    },
    [markMobileInputCommitted, resetMobileInput, sendMobileInput],
  );

  const bufferMobileHangulText = useCallback((data: string, source: string) => {
    const pendingFragment = decomposeCompleteHangulToCompatibilityJamo(data);
    mobilePendingTextRef.current = `${mobilePendingTextRef.current}${pendingFragment}`;
    setMobilePendingPreview(
      composeCompatibilityHangulJamo(mobilePendingTextRef.current),
    );
    debugMobileIme("pending-buffer", {
      source,
      data,
      pendingFragment,
      pending: mobilePendingTextRef.current,
    });

    if (mobilePendingTimerRef.current != null) {
      window.clearTimeout(mobilePendingTimerRef.current);
      mobilePendingTimerRef.current = null;
    }
  }, []);

  const replaceMobileHangulDraft = useCallback(
    (draft: string, source: string) => {
      const pendingFragment = decomposeCompleteHangulToCompatibilityJamo(draft);
      mobilePendingTextRef.current = pendingFragment;
      setMobilePendingPreview(composeCompatibilityHangulJamo(pendingFragment));
      debugMobileIme("pending-replace", {
        source,
        draft,
        pendingFragment,
        pending: mobilePendingTextRef.current,
      });

      if (mobilePendingTimerRef.current != null) {
        window.clearTimeout(mobilePendingTimerRef.current);
        mobilePendingTimerRef.current = null;
      }
    },
    [],
  );

  const sendMobileTextData = useCallback(
    (data: string, source: string) => {
      if (!data) return "ignored";

      let sent = false;
      let buffered = false;

      for (const char of Array.from(data)) {
        const normalizedChar = normalizeMobileHangulText(char);

        if (shouldBufferMobileHangulText(char, normalizedChar)) {
          bufferMobileHangulText(char, source);
          buffered = true;
          continue;
        }

        flushMobilePendingText(`${source}:before-non-hangul`);

        debugMobileIme("send-text", {
          source,
          data: char,
          normalizedData: normalizedChar,
          rawJamo: containsHangulJamo(char),
          completeHangul: containsCompleteHangul(normalizedChar),
        });
        sendMobileInput(normalizedChar);
        sent = true;
      }

      resetMobileInput();
      return buffered && !sent ? "buffered" : "sent";
    },
    [
      bufferMobileHangulText,
      flushMobilePendingText,
      resetMobileInput,
      sendMobileInput,
    ],
  );

  const handleMobileCompositionStart = useCallback(() => {
    mobileInputComposingRef.current = true;
    mobileCompositionDraftRef.current = "";
    debugMobileIme("compositionstart", {});
  }, []);

  const handleMobileCompositionUpdate = useCallback(
    (event: ReactCompositionEvent<HTMLTextAreaElement>) => {
      mobileCompositionDraftRef.current = event.data;
      if (hasMobileHangulInput(event.currentTarget.value)) {
        replaceMobileHangulDraft(
          event.currentTarget.value,
          "compositionupdate",
        );
      }
      debugMobileIme("compositionupdate", {
        data: event.data,
        value: event.currentTarget.value,
      });
    },
    [replaceMobileHangulDraft],
  );

  const handleMobileCompositionEnd = useCallback(
    (event: ReactCompositionEvent<HTMLTextAreaElement>) => {
      const input = event.currentTarget;
      const draft = mobileCompositionDraftRef.current;
      const composedText = input.value || event.data || draft;
      mobileInputComposingRef.current = false;
      mobileCompositionDraftRef.current = "";
      if (!composedText) return;

      debugMobileIme("compositionend", {
        data: event.data,
        draft,
        composedText,
      });
      if (hasMobileHangulInput(composedText)) {
        replaceMobileHangulDraft(composedText, "compositionend");
        return;
      }
      sendMobileTextData(composedText, "compositionend");
    },
    [replaceMobileHangulDraft, sendMobileTextData],
  );

  const handleMobileBeforeInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      const nativeEvent = event.nativeEvent as InputEvent;
      debugMobileIme("beforeinput", {
        inputType: nativeEvent.inputType,
        data: nativeEvent.data,
        isComposing: nativeEvent.isComposing,
        value: event.currentTarget.value,
      });

      if (
        mobileInputComposingRef.current ||
        nativeEvent.isComposing ||
        nativeEvent.inputType === "insertCompositionText"
      ) {
        return;
      }

      if (nativeEvent.inputType === "insertLineBreak") {
        event.preventDefault();
        flushMobilePendingText("linebreak");
        sendMobileInput("\r");
        return;
      }

      if (nativeEvent.inputType === "deleteContentBackward") {
        if (
          mobilePendingTextRef.current &&
          hasMobileHangulInput(event.currentTarget.value)
        ) {
          return;
        }
        event.preventDefault();
        if (mobilePendingTextRef.current) {
          clearMobilePendingText("backspace-pending");
          resetMobileInput();
          return;
        }
        sendMobileInput("\x7f");
        return;
      }

      if (nativeEvent.inputType === "deleteContentForward") {
        event.preventDefault();
        flushMobilePendingText("delete-forward");
        sendMobileInput("\x1b[3~");
        return;
      }

      if (nativeEvent.inputType === "insertFromPaste") {
        flushMobilePendingText("paste");
        const data = nativeEvent.data || event.currentTarget.value;
        if (!data) return;
        event.preventDefault();
        sendMobileInput(normalizeMobileHangulText(data));
        return;
      }

      if (nativeEvent.inputType === "insertText") {
        const data = nativeEvent.data ?? "";
        if (shouldSuppressMobileInput(data)) {
          event.preventDefault();
          resetMobileInput();
          return;
        }
        if (
          data &&
          mobilePendingTextRef.current &&
          !hasMobileHangulInput(data)
        ) {
          event.preventDefault();
          flushMobilePendingText("insert-text-boundary");
          sendMobileInput(normalizeMobileHangulText(data));
          resetMobileInput();
          return;
        }
      }
    },
    [
      clearMobilePendingText,
      flushMobilePendingText,
      resetMobileInput,
      sendMobileInput,
      shouldSuppressMobileInput,
    ],
  );

  const handleMobileInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      if (mobileInputComposingRef.current) return;
      const nativeEvent = event.nativeEvent as InputEvent;
      const value = event.currentTarget.value;
      const data = nativeEvent.data || value;
      debugMobileIme("input", {
        inputType: nativeEvent.inputType,
        data: nativeEvent.data,
        value,
      });
      if (value && hasMobileHangulInput(value)) {
        replaceMobileHangulDraft(value, "input");
        return;
      }
      if (!data) {
        resetMobileInput();
        return;
      }
      if (shouldSuppressMobileInput(data)) {
        resetMobileInput();
        return;
      }
      sendMobileTextData(data, "input");
    },
    [
      replaceMobileHangulDraft,
      resetMobileInput,
      sendMobileTextData,
      shouldSuppressMobileInput,
    ],
  );

  const handleMobileKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (mobileInputComposingRef.current || event.nativeEvent.isComposing) {
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        flushMobilePendingText("keydown-enter");
        sendMobileInput("\r");
      } else if (event.key === "Backspace") {
        const mobileValue = mobileInputRef.current?.value ?? "";
        if (mobilePendingTextRef.current && hasMobileHangulInput(mobileValue)) {
          return;
        }
        event.preventDefault();
        if (mobilePendingTextRef.current) {
          clearMobilePendingText("keydown-backspace-pending");
          resetMobileInput();
          return;
        }
        sendMobileInput("\x7f");
      } else if (event.key === "Tab") {
        event.preventDefault();
        flushMobilePendingText("keydown-tab");
        sendMobileInput("\t");
      } else if (event.key === "Escape") {
        event.preventDefault();
        flushMobilePendingText("keydown-escape");
        sendMobileInput("\x1b");
      }
    },
    [
      clearMobilePendingText,
      flushMobilePendingText,
      resetMobileInput,
      sendMobileInput,
    ],
  );

  useEffect(() => {
    return () => {
      if (mobilePendingTimerRef.current != null) {
        window.clearTimeout(mobilePendingTimerRef.current);
        mobilePendingTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!containerRef.current || !activeSocket) return;
    const socket = activeSocket;

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let termDataDisposable: { dispose(): void } | null = null;
    let detachTouchHandlers: (() => void) | null = null;
    let detachImeHandlers: (() => void) | null = null;
    let detachWebglLossListener: (() => void) | null = null;
    let scrollDisposable: { dispose(): void } | null = null;
    let selectionDisposable: { dispose(): void } | null = null;
    let imeComposing = false;
    let imeDraft = "";
    let lastImeCommit = "";
    let lastImeCommitAt = 0;
    let helperTextarea: HTMLTextAreaElement | null = null;

    setReady(false);
    setWebglState("idle");

    const onSessionReady = (sid: string) => {
      if (sid === sessionId) setReady(true);
    };
    socket.on("session-ready", onSessionReady);

    // OSC 777 notify → browser Notification
    const onSessionNotify = (n: {
      sessionId: string;
      title: string;
      body: string;
    }) => {
      if (n.sessionId !== sessionId) return;
      if (
        document.hidden &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        new Notification(n.title, { body: n.body, icon: "/icon-192x192.png" });
      }
    };
    const triggerScrollbackLoad = () => {
      if (isLoadingScrollbackRef.current || !scrollbackInfoRef.current.hasMore) {
        return;
      }
      isLoadingScrollbackRef.current = true;

      const term = termRef.current;
      if (!term) {
        isLoadingScrollbackRef.current = false;
        return;
      }

      socket.emit(
        "request-scrollback",
        {
          sessionId,
          offset: scrollbackInfoRef.current.offset,
          limit: 500,
        },
        (res) => {
          if (res.ok && res.chunk) {
            const linesAdded = res.chunk.split("\n").length;
            chunksRef.current.unshift(res.chunk);
            scrollbackInfoRef.current.offset += linesAdded;
            scrollbackInfoRef.current.hasMore = res.hasMore;

            term.reset();
            const fullHistory = chunksRef.current.join("\n");

            term.write(fullHistory, () => {
              term.scrollLines(linesAdded);
              isLoadingScrollbackRef.current = false;
            });
          } else {
            isLoadingScrollbackRef.current = false;
          }
        }
      );
    };

    const onScrollbackInfo = (info: {
      sessionId: string;
      totalLines: number;
      hasMore: boolean;
    }) => {
      if (info.sessionId !== sessionId) return;
      scrollbackInfoRef.current = {
        totalLines: info.totalLines,
        hasMore: info.hasMore,
        offset: 0,
      };
      chunksRef.current = [];
      hasReceivedInitialRef.current = false;
    };
    socket.on("scrollback-info", onScrollbackInfo);

    const onSessionEvent = (event: import("@/lib/types").SessionEvent) => {
      if (event.sessionId !== sessionId) return;
      if (event.type === "error") {
        setLastErrorEvent(event);
      }
    };
    socket.on("session-event", onSessionEvent);

    socket.on("session-notify", onSessionNotify);

    // Fallback: force ready after 5s
    const readyFallback = setTimeout(() => setReady(true), 5_000);

    const handleInitialData = (data: string) => {
      hasReceivedInitialRef.current = true;
      chunksRef.current = [data];
      scrollbackInfoRef.current.offset = data.split("\n").length;
      termRef.current?.write(data);
    };

    const onTerminalData = (data: string) => {
      if (!hasReceivedInitialRef.current) {
        handleInitialData(data);
      } else {
        termRef.current?.write(data);
      }
    };

    const onCompressedData = (data: Buffer) => {
      const inflated = pako.inflate(new Uint8Array(data), { to: "string" });
      if (!hasReceivedInitialRef.current) {
        handleInitialData(inflated);
      } else {
        termRef.current?.write(inflated);
      }
    };

    const onSessionExit = (sid: string, exitCode: number) => {
      // Ignore exit events for other sessions on shared socket.
      if (sid !== sessionId) return;
      termRef.current?.write(
        `\r\n\x1b[33m[Session exited: ${exitCode}]\x1b[0m\r\n`,
      );
      attachedRef.current = false;
      onExitRef.current?.(exitCode);
    };

    const sendInput = (data: string) => {
      socket.emit("terminal-data", data);
    };
    mobileInputSendRef.current = sendInput;

    const resetHelperTextarea = () => {
      const helper = helperTextarea;
      if (!helper || imeComposing) return;
      helper.value = "";
      try {
        helper.setSelectionRange(0, 0);
      } catch {
        // Some mobile browsers reject selection operations while the helper is hidden.
      }
    };

    const sendInputFromMobileControl = (data: string) => {
      if (shouldCommitPendingBeforeMobileControl(data)) {
        flushMobilePendingText("mobile-control");
      } else if (mobilePendingTextRef.current) {
        clearMobilePendingText("mobile-control-cancel");
      }
      resetHelperTextarea();
      resetMobileInput();
      imeComposing = false;
      imeDraft = "";
      sendInput(data);
      window.setTimeout(resetHelperTextarea, 0);
      window.setTimeout(resetMobileInput, 0);
    };

    const shouldSuppressInputData = (data: string) => {
      if (!bufferImeInput) return false;
      if (imeComposing) return true;
      if (!lastImeCommit) return false;
      const recentlyCommitted = Date.now() - lastImeCommitAt;
      if (recentlyCommitted > IME_DUPLICATE_SUPPRESS_MS) return false;
      return data === lastImeCommit || containsHangulJamo(data);
    };

    const getArrowSequence = (
      term: import("@xterm/xterm").Terminal,
      direction: "up" | "down" | "left" | "right",
    ) => {
      const applicationCursorKeysMode = (
        term as import("@xterm/xterm").Terminal & {
          modes?: { applicationCursorKeysMode?: boolean };
        }
      ).modes?.applicationCursorKeysMode;

      if (applicationCursorKeysMode) {
        switch (direction) {
          case "up":
            return "\x1bOA";
          case "down":
            return "\x1bOB";
          case "right":
            return "\x1bOC";
          case "left":
            return "\x1bOD";
        }
      }

      switch (direction) {
        case "up":
          return "\x1b[A";
        case "down":
          return "\x1b[B";
        case "right":
          return "\x1b[C";
        case "left":
          return "\x1b[D";
      }
    };

    const moveCursorToTouch = (clientX: number, clientY: number) => {
      const term = termRef.current;
      const container = containerRef.current;
      if (!term || !container || disableStdin || shouldUseMobileInputShim)
        return;

      const canvas =
        container.querySelector(".xterm-screen canvas") ??
        term.element?.querySelector("canvas");
      const rect =
        canvas?.getBoundingClientRect() ??
        term.element?.getBoundingClientRect() ??
        container.getBoundingClientRect();

      const cellWidth = rect.width / Math.max(term.cols, 1);
      const cellHeight = rect.height / Math.max(term.rows, 1);
      if (
        !Number.isFinite(cellWidth) ||
        !Number.isFinite(cellHeight) ||
        cellWidth <= 0 ||
        cellHeight <= 0
      ) {
        return;
      }

      const targetCol = Math.max(
        0,
        Math.min(term.cols - 1, Math.floor((clientX - rect.left) / cellWidth)),
      );
      const targetRow = Math.max(
        0,
        Math.min(term.rows - 1, Math.floor((clientY - rect.top) / cellHeight)),
      );

      const buffer = term.buffer.active;
      const deltaRow = targetRow - buffer.cursorY;
      const deltaCol = targetCol - buffer.cursorX;

      if (deltaRow === 0 && deltaCol === 0) {
        term.focus();
        return;
      }

      const payload =
        getArrowSequence(term, deltaRow < 0 ? "up" : "down").repeat(
          Math.abs(deltaRow),
        ) +
        getArrowSequence(term, deltaCol < 0 ? "left" : "right").repeat(
          Math.abs(deltaCol),
        );

      term.focus();
      sendInput(payload);
    };

    const bindTouchCursorMove = () => {
      const term = termRef.current;
      const container = containerRef.current;
      const target = term?.element ?? container;
      if (!target) return;

      const onTouchStart = (event: TouchEvent) => {
        if (event.touches.length !== 1) {
          touchStartRef.current = null;
          return;
        }

        const touch = event.touches[0];
        touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      };

      const onTouchEnd = (event: TouchEvent) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;

        if (!start || event.changedTouches.length !== 1) return;

        const touch = event.changedTouches[0];
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;

        if (
          Math.abs(dx) >
            (mobileViewport
              ? MOBILE_TOUCH_TAP_THRESHOLD_PX
              : TOUCH_TAP_THRESHOLD_PX) ||
          Math.abs(dy) >
            (mobileViewport
              ? MOBILE_TOUCH_TAP_THRESHOLD_PX
              : TOUCH_TAP_THRESHOLD_PX)
        ) {
          return;
        }

        if (shouldUseMobileInputShim) {
          focusMobileInput();
          return;
        }

        moveCursorToTouch(touch.clientX, touch.clientY);
      };

      target.addEventListener("touchstart", onTouchStart, { passive: true });
      target.addEventListener("touchend", onTouchEnd, { passive: true });

      return () => {
        target.removeEventListener("touchstart", onTouchStart);
        target.removeEventListener("touchend", onTouchEnd);
      };
    };

    const bindImeCompositionBuffer = (
      term: import("@xterm/xterm").Terminal,
    ) => {
      if (!bufferImeInput) return null;
      const helper = term.element?.querySelector<HTMLTextAreaElement>(
        ".xterm-helper-textarea",
      );
      if (!helper) return null;
      helperTextarea = helper;
      helper.autocapitalize = "none";
      helper.autocomplete = "off";
      helper.setAttribute("autocorrect", "off");
      helper.spellcheck = false;

      const onCompositionStart = () => {
        imeComposing = true;
        imeDraft = "";
      };

      const onCompositionUpdate = (event: globalThis.CompositionEvent) => {
        imeDraft = event.data;
      };

      const onCompositionEnd = (event: globalThis.CompositionEvent) => {
        const composedText = event.data || imeDraft || helper.value;
        imeComposing = false;
        imeDraft = "";
        helper.value = "";
        try {
          helper.setSelectionRange(0, 0);
        } catch {
          // Hidden mobile textarea selection can fail on some browsers.
        }
        if (!composedText) return;

        lastImeCommit = composedText;
        lastImeCommitAt = Date.now();
        sendInput(composedText);
        window.setTimeout(resetHelperTextarea, 0);
      };

      const onBeforeInput = (event: InputEvent) => {
        if (event.inputType === "insertCompositionText") {
          imeComposing = true;
          return;
        }
        if (!imeComposing) {
          window.setTimeout(resetHelperTextarea, 0);
        }
      };

      const onInput = () => {
        if (!imeComposing) {
          window.setTimeout(resetHelperTextarea, 0);
        }
      };

      const onFocus = () => {
        window.setTimeout(resetHelperTextarea, 0);
      };

      const onBlur = () => {
        imeComposing = false;
        imeDraft = "";
        resetHelperTextarea();
      };

      helper.addEventListener("focus", onFocus, true);
      helper.addEventListener("blur", onBlur, true);
      helper.addEventListener("beforeinput", onBeforeInput, true);
      helper.addEventListener("input", onInput, true);
      helper.addEventListener("compositionstart", onCompositionStart, true);
      helper.addEventListener("compositionupdate", onCompositionUpdate, true);
      helper.addEventListener("compositionend", onCompositionEnd, true);

      return () => {
        helper.removeEventListener("focus", onFocus, true);
        helper.removeEventListener("blur", onBlur, true);
        helper.removeEventListener("beforeinput", onBeforeInput, true);
        helper.removeEventListener("input", onInput, true);
        helper.removeEventListener(
          "compositionstart",
          onCompositionStart,
          true,
        );
        helper.removeEventListener(
          "compositionupdate",
          onCompositionUpdate,
          true,
        );
        helper.removeEventListener("compositionend", onCompositionEnd, true);
        helperTextarea = null;
      };
    };

    const enableCanvasFallback = (reason: string) => {
      if (webglAddonRef.current) {
        webglAddonRef.current.dispose();
        webglAddonRef.current = null;
      }

      detachWebglLossListener?.();
      detachWebglLossListener = null;
      setWebglState("fallback");
      console.warn("[TerminalView] WebGL fallback active", {
        sessionId,
        reason,
      });
    };

    const initWebgl = async (term: import("@xterm/xterm").Terminal) => {
      try {
        const { WebglAddon } = await import("@xterm/addon-webgl");
        if (disposed) return;

        const addon = new WebglAddon();
        term.loadAddon(addon);
        webglAddonRef.current = addon;
        setWebglState("active");
        console.info("[TerminalView] WebGL renderer active", { sessionId });

        const canvas =
          containerRef.current?.querySelector(".xterm-screen canvas") ??
          term.element?.querySelector("canvas");

        if (canvas instanceof HTMLCanvasElement) {
          const onContextLost = (event: Event) => {
            event.preventDefault();
            enableCanvasFallback("webglcontextlost");
          };

          canvas.addEventListener("webglcontextlost", onContextLost, false);
          detachWebglLossListener = () => {
            canvas.removeEventListener(
              "webglcontextlost",
              onContextLost,
              false,
            );
          };
        }
      } catch (error) {
        console.warn(
          "[TerminalView] WebGL renderer unavailable, using canvas fallback",
          {
            sessionId,
            error,
          },
        );
        setWebglState("fallback");
      }
    };

    async function init() {
      const { Terminal } = await import("@xterm/xterm");
      const { FitAddon } = await import("@xterm/addon-fit");

      if (disposed || !containerRef.current) return;

      const { SearchAddon } = await import("@xterm/addon-search");
      const term = new Terminal({
        cursorBlink: true,
        scrollback: 50_000,
        fontSize: fontSizeRef.current,
        lineHeight: 1.45,
        fontWeight: "500",
        fontWeightBold: "700",
        fontFamily: TERMINAL_FONT_FAMILY,
        minimumContrastRatio: 4.5,
        theme: getTerminalTheme(theme),
        allowProposedApi: true,
        disableStdin: disableStdin || shouldUseMobileInputShim,
      });

      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);

      const searchAddon = new SearchAddon();
      term.loadAddon(searchAddon);
      searchAddonRef.current = searchAddon;

      term.attachCustomKeyEventHandler((event) => {
        if (event.ctrlKey && event.key === "f") {
          event.preventDefault();
          if (event.type === "keydown") {
            setSearchOpen((prev) => !prev);
          }
          return false;
        }
        return true;
      });

      term.open(containerRef.current!);
      fitAddon.fit();

      termRef.current = term;
      fitAddonRef.current = fitAddon;
      void initWebgl(term);

      scrollDisposable = term.onScroll(() => {
        const buffer = term.buffer.active;
        if (buffer.viewportY === 0) {
          triggerScrollbackLoad();
        }
      });

      selectionDisposable = term.onSelectionChange(() => {
        const text = term.getSelection().trim();
        setSelectionText(text);
        if (!text) {
          setSelectionCoords(null);
        }
      });

      // Attach to session with retry (PTY may still be initializing)
      const tryAttach = (attempt: number) => {
        if (disposed) return;
        if (attachedRef.current) return;
        if (!socket.connected) {
          // Socket not connected yet — wait and retry
          if (attempt < 10) {
            setTimeout(() => tryAttach(attempt), 500);
          }
          return;
        }
        socket.emit("session-attach", sessionId, (res) => {
          if (disposed) return;
          if (res.ok) {
            attachedRef.current = true;
            schedulePostAttachResize();
          } else if (attempt < 3) {
            setTimeout(() => tryAttach(attempt + 1), 1000);
          } else {
            term.write(`\r\n\x1b[31mFailed to attach: ${res.error}\x1b[0m\r\n`);
          }
        });
      };
      tryAttach(0);

      // Socket → Terminal
      socket.on("terminal-data", onTerminalData);
      socket.on("terminal-data-compressed", onCompressedData);

      // Terminal → Socket
      termDataDisposable = term.onData((data: string) => {
        if (shouldSuppressInputData(data)) return;
        sendInput(data);
      });

      onInputReady?.(
        bufferImeInput || shouldUseMobileInputShim
          ? sendInputFromMobileControl
          : sendInput,
      );

      // Session exit
      socket.on("session-exit", onSessionExit);

      // Resize
      resizeObserver = new ResizeObserver(() => {
        handleResize();
      });
      resizeObserver.observe(containerRef.current!);

      detachTouchHandlers = bindTouchCursorMove() ?? null;
      detachImeHandlers = bindImeCompositionBuffer(term) ?? null;
    }

    init();

    return () => {
      disposed = true;
      attachedRef.current = false;
      clearTimeout(readyFallback);
      resizeObserver?.disconnect();
      termDataDisposable?.dispose();
      detachTouchHandlers?.();
      detachTouchHandlers = null;
      detachImeHandlers?.();
      detachImeHandlers = null;
      detachWebglLossListener?.();
      detachWebglLossListener = null;
      webglAddonRef.current?.dispose();
      webglAddonRef.current = null;

      socket.off("terminal-data", onTerminalData);
      socket.off("terminal-data-compressed", onCompressedData);
      socket.off("session-exit", onSessionExit);
      socket.off("session-ready", onSessionReady);
      socket.off("session-notify", onSessionNotify);
      socket.off("session-event", onSessionEvent);
      socket.off("scrollback-info", onScrollbackInfo);
      scrollDisposable?.dispose();
      selectionDisposable?.dispose();
      socket.emit("session-detach");
      onInputReady?.(null);
      mobileInputSendRef.current = null;

      searchAddonRef.current = null;
      termRef.current?.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeConnected intentionally excluded to avoid terminal teardown on reconnect
  }, [
    sessionId,
    activeSocket,
    handleResize,
    schedulePostAttachResize,
    onInputReady,
    disableStdin,
    bufferImeInput,
    mobileViewport,
    mobileInputShim,
    shouldUseMobileInputShim,
    focusMobileInput,
    clearMobilePendingText,
    flushMobilePendingText,
    resetMobileInput,
  ]);

  // Re-attach session on socket reconnect without destroying the terminal
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = activeConnected;

    if (
      !wasConnected &&
      activeConnected &&
      activeSocket &&
      termRef.current &&
      !attachedRef.current
    ) {
      activeSocket.emit("session-attach", sessionId, (res) => {
        if (res.ok) {
          attachedRef.current = true;
          schedulePostAttachResize();
        }
      });
    }
  }, [activeConnected, activeSocket, schedulePostAttachResize, sessionId]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.fontSize = fontSize;
    handleResize();
  }, [fontSize, handleResize]);

  useEffect(() => {
    schedulePostAttachResize();
  }, [resizeSignal, schedulePostAttachResize]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme = getTerminalTheme(theme);
  }, [theme]);

  return (
    <div
      className={`relative h-full w-full bg-slate-950 ${mobileViewport ? "mobile-terminal-view" : ""}`}
      onClick={shouldUseMobileInputShim ? focusMobileInput : undefined}
      style={{
        backgroundColor: "var(--terminal-bg)",
        color: "var(--terminal-fg)",
        fontFamily: "var(--terminal-font-family)",
        fontSize: `${fontSize}px`,
      }}
    >
      {lastErrorEvent && (
        <div className="absolute bottom-4 left-4 right-4 z-30 flex items-center justify-between gap-3 rounded-lg border border-red-500/50 bg-red-950/95 px-3 py-2 text-xs text-red-200 shadow-2xl backdrop-blur-md transition-all duration-300">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="shrink-0 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 font-bold text-[10px] text-white">!</span>
            <span className="font-semibold text-red-400 shrink-0">Error detected:</span>
            <span className="truncate font-mono bg-red-950/50 px-1.5 py-0.5 rounded text-red-300">{lastErrorEvent.summary}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("orbit-ai-debug", {
                    detail: {
                      sessionId,
                      errorSummary: lastErrorEvent.summary,
                      errorRaw: lastErrorEvent.raw,
                    },
                  })
                );
                setLastErrorEvent(null);
              }}
              className="rounded bg-sky-600 hover:bg-sky-500 px-2.5 py-1 font-medium text-white transition-colors"
            >
              AI Debug
            </button>
            <button
              onClick={() => setLastErrorEvent(null)}
              className="rounded bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-slate-300 transition-colors"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {searchOpen && (
        <div className="absolute right-4 top-4 z-30 flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/90 p-2 text-sm shadow-xl backdrop-blur-md">
          <input
            type="text"
            placeholder="Search log..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              searchAddonRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (e.shiftKey) {
                  searchAddonRef.current?.findPrevious(searchQuery);
                } else {
                  searchAddonRef.current?.findNext(searchQuery);
                }
              } else if (e.key === "Escape") {
                setSearchOpen(false);
                termRef.current?.focus();
              }
            }}
            className="w-40 rounded border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            autoFocus
          />
          <button
            onClick={() => searchAddonRef.current?.findPrevious(searchQuery)}
            className="rounded bg-slate-900 px-2 py-1 font-mono text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
            title="Search Previous (Shift+Enter)"
          >
            Prev
          </button>
          <button
            onClick={() => searchAddonRef.current?.findNext(searchQuery)}
            className="rounded bg-slate-900 px-2 py-1 font-mono text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
            title="Search Next (Enter)"
          >
            Next
          </button>
          <button
            onClick={() => {
              setSearchOpen(false);
              termRef.current?.focus();
            }}
            className="rounded px-1.5 py-1 text-slate-400 hover:bg-slate-900 hover:text-white"
          >
            &times;
          </button>
        </div>
      )}
      {selectionCoords && selectionText && (
        <div
          className="absolute z-35 flex items-center gap-1 rounded bg-slate-900 border border-slate-700 px-1.5 py-1 shadow-lg text-[11px] text-white"
          style={{
            left: `${Math.max(10, Math.min(selectionCoords.x, (containerRef.current?.clientWidth ?? 0) - 130))}px`,
            top: `${Math.max(10, selectionCoords.y)}px`,
          }}
        >
          <button
            onClick={() => {
              navigator.clipboard.writeText(selectionText);
              toast.success("Copied to clipboard!");
              termRef.current?.clearSelection();
              setSelectionCoords(null);
            }}
            className="rounded hover:bg-slate-800 px-2 py-0.5"
          >
            Copy
          </button>
          <div className="w-[1px] h-3 bg-slate-700" />
          <button
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent("orbit-ai-debug", {
                  detail: {
                    sessionId,
                    errorSummary: "Selected Log Summary",
                    errorRaw: selectionText,
                  },
                })
              );
              termRef.current?.clearSelection();
              setSelectionCoords(null);
            }}
            className="rounded hover:bg-slate-800 px-2 py-0.5 text-sky-400"
          >
            AI Summarize
          </button>
        </div>
      )}
      <div
        ref={containerRef}
        className="h-full w-full"
        onMouseUp={handleMouseUpOrTouchEnd}
        onTouchEnd={handleMouseUpOrTouchEnd}
      />
      {shouldUseMobileInputShim ? (
        <textarea
          ref={mobileInputRef}
          aria-label="Mobile terminal input"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          rows={1}
          onFocus={handleMobileInputFocus}
          onBlur={resetMobileInput}
          onBeforeInput={handleMobileBeforeInput}
          onInput={handleMobileInput}
          onKeyDown={handleMobileKeyDown}
          onCompositionStart={handleMobileCompositionStart}
          onCompositionUpdate={handleMobileCompositionUpdate}
          onCompositionEnd={handleMobileCompositionEnd}
          className="mobile-terminal-ime-sink"
        />
      ) : null}
      {shouldUseMobileInputShim && mobilePendingPreview ? (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-start">
          <span className="max-w-full truncate rounded-md border border-sky-400/40 bg-slate-950/90 px-2.5 py-1 font-mono text-sm text-sky-100 shadow-lg shadow-slate-950/30">
            {mobilePendingPreview}
          </span>
        </div>
      ) : null}
      {!ready && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center"
          style={{
            backgroundColor: "var(--terminal-bg)",
            color: "var(--terminal-fg)",
            fontFamily: "var(--terminal-font-family)",
          }}
        >
          <div className="flex w-full max-w-sm flex-col gap-4 px-6">
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/50 p-4 shadow-[0_0_0_1px_rgba(15,23,42,0.3)]">
              <div className="mb-4 flex items-center gap-2 text-[10px] uppercase tracking-[0.28em] text-slate-500">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    webglState === "active" ? "bg-emerald-400" : "bg-sky-400"
                  }`}
                />
                <span>
                  {webglState === "active"
                    ? "WebGL active"
                    : "Preparing session"}
                </span>
              </div>
              <div className="space-y-3">
                {SKELETON_BARS.map((width, index) => (
                  <div
                    key={width}
                    className="h-3 overflow-hidden rounded-full bg-slate-900"
                  >
                    <div
                      className="h-full animate-pulse rounded-full bg-gradient-to-r from-sky-500/20 via-sky-400/70 to-cyan-300/20"
                      style={{
                        width: `${width}%`,
                        animationDelay: `${index * 120}ms`,
                        animationDuration: "1.2s",
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
            <span className="text-center text-xs text-slate-500">
              Restoring terminal renderer and session stream…
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
