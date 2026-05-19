# Mobile Korean terminal word buffering

## Problem

Mobile terminal input could split Korean IME output into a mix of complete Hangul syllables and compatibility jamo. The previous stable-prefix strategy committed some intermediate syllables to the PTY before the next jamo arrived, so phrases such as `안녕하세요 지금은 어떤가요` could become fragmented.

## Fix

- Buffer raw Hangul jamo in the mobile terminal shim until an explicit boundary.
- Decompose complete Hangul syllables back to compatibility jamo before buffering, so premature mobile commits such as `직ㅡㅁ으ㄴ` can reflow to `지금은`.
- Treat the hidden textarea draft as the authoritative current Korean token and replace pending jamo from that draft instead of appending every mobile IME event delta.
- Flush and compose pending jamo on spaces, line breaks, control keys, paste, or non-Hangul input.
- Prefer the textarea value over `InputEvent.data` only when no pending jamo would be duplicated by that value.
- Show a small pending Korean preview while the token is buffered, then send the composed text to the PTY at the boundary.
- For the mobile shell, use a visible native textarea composer and disable direct xterm stdin. This lets the browser finish Korean IME composition normally and sends only the committed command text to the PTY.
- Move native composer send decisions into a pure helper so Korean draft + Enter/Tab/virtual-key/control behavior is directly regression-tested.
- Keep the visible mobile textarea uncontrolled. Mobile Korean IMEs can be disrupted when React rewrites `value` during composition; Orbit now reads the DOM value only at send/control boundaries and clears it only after sending.
- Normalize mobile composer drafts by decomposing complete Hangul syllables before recomposing compatibility jamo. This repairs mixed strings such as `안ㄴㅕㅇ하ㅅㅔㅇㅛ 직ㅡㅁ으ㄴ 어ㄸㅓㄴ강ㅛ` into `안녕하세요 지금은 어떤가요` before the PTY receives them.
- When `TerminalView` is mounted for mobile shell input with `disableStdin`, do not forward xterm's internal `onData` events to the PTY. The native mobile composer remains the only text input path, so xterm helper textarea IME fragments cannot bypass composer normalization.
- Serve `/m` with no-store headers so mobile browsers are less likely to keep an older client bundle while testing IME fixes.
- Add a server-side terminal Hangul input guard before PTY writes. It buffers Hangul syllable/jamo fragments across socket frames until a word/control boundary, then decomposes and recomposes them so stale clients or alternate mobile paths cannot send `안ㄴㅕㅇ하ㅅㅔㅇㅛ 직ㅡㅁ으ㄴ 어ㄸㅓㄴ강ㅛ` through unchanged.
- Apply the same normalizer to `/api/sessions/[id]/command` and mobile chat mode user commands, covering both terminal and chat-style mobile entry points.
- Remove the separate mobile chat-mode terminal path. Mobile sessions in the main workspace now use the same `MobileTerminalShell` as `/m`, so Korean input stays on the terminal-focused native composer path instead of a chat-style window.

## Verification

- `npx tsx --test tests/hangul-jamo.test.ts`
- `npx tsc --noEmit`
- `npm run lint`
- `DATABASE_URL=file:/tmp/orbit-mobile-korean-word-buffer-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-korean-complete-buffer-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-ime-draft-authoritative-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-native-ime-composer-build.db npm run build`
- `npx tsx --test tests/mobile-terminal-composer.test.ts`
- `DATABASE_URL=file:/tmp/orbit-mobile-composer-send-model-build.db npm run build`
- `npx tsx --test tests/mobile-terminal-composer.test.ts tests/hangul-jamo.test.ts`
- `DATABASE_URL=file:/tmp/orbit-mobile-uncontrolled-ime-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-disable-xterm-input-build.db npm run build`
- `npx tsx --test tests/terminal-hangul-input.test.ts tests/mobile-terminal-composer.test.ts tests/hangul-jamo.test.ts`
- `DATABASE_URL=file:/tmp/orbit-server-hangul-input-guard-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-terminal-no-chat-build.db npm run build`
