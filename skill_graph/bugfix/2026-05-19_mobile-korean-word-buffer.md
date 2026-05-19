# Mobile Korean terminal word buffering

## Problem

Mobile terminal input could split Korean IME output into a mix of complete Hangul syllables and compatibility jamo. The previous stable-prefix strategy committed some intermediate syllables to the PTY before the next jamo arrived, so phrases such as `안녕하세요 지금은 어떤가요` could become fragmented.

## Fix

- Buffer raw Hangul jamo in the mobile terminal shim until an explicit boundary.
- Flush and compose pending jamo on spaces, line breaks, control keys, paste, complete Hangul input, or non-Hangul input.
- Prefer the textarea value over `InputEvent.data` only when the value contains complete Hangul and the event data is raw jamo, which covers mobile IME cases where the browser exposes a better committed value.

## Verification

- `npx tsx --test tests/hangul-jamo.test.ts`
- `npx tsc --noEmit`
- `npm run lint`
- `DATABASE_URL=file:/tmp/orbit-mobile-korean-word-buffer-build.db npm run build`
