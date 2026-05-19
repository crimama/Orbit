# Mobile Korean terminal word buffering

## Problem

Mobile terminal input could split Korean IME output into a mix of complete Hangul syllables and compatibility jamo. The previous stable-prefix strategy committed some intermediate syllables to the PTY before the next jamo arrived, so phrases such as `안녕하세요 지금은 어떤가요` could become fragmented.

## Fix

- Buffer raw Hangul jamo in the mobile terminal shim until an explicit boundary.
- Decompose complete Hangul syllables back to compatibility jamo before buffering, so premature mobile commits such as `직ㅡㅁ으ㄴ` can reflow to `지금은`.
- Flush and compose pending jamo on spaces, line breaks, control keys, paste, or non-Hangul input.
- Prefer the textarea value over `InputEvent.data` only when no pending jamo would be duplicated by that value.

## Verification

- `npx tsx --test tests/hangul-jamo.test.ts`
- `npx tsc --noEmit`
- `npm run lint`
- `DATABASE_URL=file:/tmp/orbit-mobile-korean-word-buffer-build.db npm run build`
- `DATABASE_URL=file:/tmp/orbit-mobile-korean-complete-buffer-build.db npm run build`
