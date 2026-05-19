"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import TerminalView from "@/components/terminal/TerminalView";
import { composeCompatibilityHangulJamo } from "@/lib/hangulJamo";
import type { OrbitSocket } from "@/lib/socketClient";

interface MobileTerminalShellProps {
  sessionId: string;
  socket: OrbitSocket;
  connected: boolean;
  onExit: () => void;
}

const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 18;

type MobileKey = {
  label: string;
  value: string;
  wide?: boolean;
};

const KEY_GROUPS: Array<Array<MobileKey>> = [
  [
    { label: "Esc", value: "\x1b" },
    { label: "Tab", value: "\t" },
    { label: "Ctrl+C", value: "\x03", wide: true },
    { label: "Ctrl+D", value: "\x04", wide: true },
    { label: "Ctrl+Z", value: "\x1a", wide: true },
    { label: "Enter", value: "\r", wide: true },
  ],
  [
    { label: "↑", value: "\x1b[A" },
    { label: "↓", value: "\x1b[B" },
    { label: "←", value: "\x1b[D" },
    { label: "→", value: "\x1b[C" },
    { label: "/", value: "/" },
    { label: "|", value: "|" },
    { label: "~", value: "~" },
    { label: "`", value: "`" },
    { label: "-", value: "-" },
  ],
];

const COMPACT_KEYS: MobileKey[] = [
  { label: "Esc", value: "\x1b" },
  { label: "Tab", value: "\t" },
  { label: "Ctrl+C", value: "\x03", wide: true },
  { label: "Enter", value: "\r", wide: true },
  { label: "↑", value: "\x1b[A" },
  { label: "↓", value: "\x1b[B" },
  { label: "←", value: "\x1b[D" },
  { label: "→", value: "\x1b[C" },
];

export default function MobileTerminalShell({
  sessionId,
  socket,
  connected,
  onExit,
}: MobileTerminalShellProps) {
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [resizeSignal, setResizeSignal] = useState(0);
  const [fontSize, setFontSize] = useState(12);
  const [inputDraft, setInputDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const sendInputRef = useRef<((data: string) => void) | null>(null);

  const handleInputReady = useCallback(
    (sendInput: ((data: string) => void) | null) => {
      sendInputRef.current = sendInput;
    },
    [],
  );

  const focusInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const clearInputDraft = useCallback(() => {
    setInputDraft("");
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }, []);

  const commitInputDraft = useCallback(
    (suffix = "") => {
      const text = composeCompatibilityHangulJamo(inputDraft);
      if (!text && !suffix) return;
      sendInputRef.current?.(`${text}${suffix}`);
      clearInputDraft();
      focusInput();
    },
    [clearInputDraft, focusInput, inputDraft],
  );

  const sendRawInput = useCallback(
    (data: string) => {
      const text = composeCompatibilityHangulJamo(inputDraft);
      if (text) {
        if (data === "\r" || data === "\t") {
          sendInputRef.current?.(`${text}${data}`);
          clearInputDraft();
          focusInput();
          return;
        }

        if (data.startsWith("\x1b[")) {
          sendInputRef.current?.(text);
          clearInputDraft();
          sendInputRef.current?.(data);
          focusInput();
          return;
        }

        if (data === "\x03" || data === "\x04" || data === "\x1a") {
          clearInputDraft();
          sendInputRef.current?.(data);
          focusInput();
          return;
        }

        if (data.length === 1 && data >= " ") {
          sendInputRef.current?.(`${text}${data}`);
          clearInputDraft();
          focusInput();
          return;
        }
      }

      sendInputRef.current?.(data);
      focusInput();
    },
    [clearInputDraft, focusInput, inputDraft],
  );

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (composingRef.current || event.nativeEvent.isComposing) return;

      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        commitInputDraft("\r");
      } else if (event.key === "Tab") {
        event.preventDefault();
        commitInputDraft("\t");
      } else if (event.key === "Escape") {
        event.preventDefault();
        clearInputDraft();
        sendInputRef.current?.("\x1b");
      }
    },
    [clearInputDraft, commitInputDraft],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    const viewport = window.visualViewport;
    if (!viewport) {
      setKeyboardInset(0);
      return;
    }

    const updateInset = () => {
      const occupied = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop,
      );
      const cappedInset = Math.min(occupied, window.innerHeight * 0.7);
      setKeyboardInset(Math.round(cappedInset));
      setResizeSignal((value) => value + 1);
    };

    updateInset();
    viewport.addEventListener("resize", updateInset);
    viewport.addEventListener("scroll", updateInset);
    window.addEventListener("resize", updateInset);

    return () => {
      viewport.removeEventListener("resize", updateInset);
      viewport.removeEventListener("scroll", updateInset);
      window.removeEventListener("resize", updateInset);
    };
  }, []);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-neutral-950"
      style={keyboardInset > 0 ? { paddingBottom: keyboardInset } : undefined}
    >
      <div className="min-h-0 flex-1 overflow-hidden" onClick={focusInput}>
        <TerminalView
          sessionId={sessionId}
          socket={socket}
          connected={connected}
          onExit={onExit}
          onInputReady={handleInputReady}
          fontSize={fontSize}
          mobileViewport
          disableStdin
          resizeSignal={resizeSignal}
        />
      </div>

      <div className="safe-area-pb border-t border-neutral-800 bg-neutral-900 px-2 py-2">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            commitInputDraft("\r");
          }}
          className="mb-2 flex items-end gap-2"
        >
          <textarea
            ref={inputRef}
            value={inputDraft}
            onChange={(event) => setInputDraft(event.currentTarget.value)}
            onKeyDown={handleInputKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              setInputDraft(event.currentTarget.value);
            }}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            rows={1}
            aria-label="Mobile terminal command input"
            className="max-h-24 min-h-11 flex-1 resize-none rounded-md border border-neutral-700 bg-neutral-950 px-3 py-2 font-mono text-base leading-6 text-neutral-100 outline-none focus:border-sky-500"
          />
          <button
            type="submit"
            aria-label="Send command"
            className="min-h-11 min-w-12 rounded-md bg-sky-600 px-3 text-lg font-semibold text-white active:bg-sky-500 disabled:bg-neutral-800 disabled:text-neutral-500"
            disabled={!inputDraft.trim()}
          >
            ↵
          </button>
        </form>

        <div
          className={`${keyboardInset > 0 ? "" : "mb-2"} flex items-center gap-1.5 overflow-x-auto`}
        >
          {(keyboardInset > 0 ? COMPACT_KEYS : KEY_GROUPS[0]).map((key) => (
            <button
              key={key.label}
              type="button"
              onClick={() => sendRawInput(key.value)}
              className={`min-h-10 shrink-0 rounded-md bg-neutral-800 px-3 text-xs font-medium text-neutral-200 active:bg-neutral-700 ${
                key.wide ? "min-w-16" : "min-w-12"
              }`}
            >
              {key.label}
            </button>
          ))}
          <div className="ml-auto flex shrink-0 items-center gap-1 border-l border-neutral-800 pl-2">
            <button
              type="button"
              aria-label="Decrease terminal font size"
              onClick={() =>
                setFontSize((value) => Math.max(MIN_FONT_SIZE, value - 1))
              }
              className="min-h-10 min-w-10 rounded-md bg-neutral-800 text-sm font-semibold text-neutral-200 active:bg-neutral-700"
            >
              -
            </button>
            <span className="min-w-8 text-center text-xs text-neutral-500">
              {fontSize}
            </span>
            <button
              type="button"
              aria-label="Increase terminal font size"
              onClick={() =>
                setFontSize((value) => Math.min(MAX_FONT_SIZE, value + 1))
              }
              className="min-h-10 min-w-10 rounded-md bg-neutral-800 text-sm font-semibold text-neutral-200 active:bg-neutral-700"
            >
              +
            </button>
          </div>
        </div>

        {keyboardInset === 0 ? (
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {KEY_GROUPS[1].map((key) => (
              <button
                key={key.label}
                type="button"
                onClick={() => sendRawInput(key.value)}
                className="min-h-10 min-w-11 shrink-0 rounded-md bg-neutral-800 px-3 text-sm font-medium text-neutral-200 active:bg-neutral-700"
              >
                {key.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
