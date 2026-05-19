import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeTerminalHangulInput,
  TerminalHangulInputNormalizer,
} from "../src/lib/terminalHangulInput";

test("normalizes the reported mixed Korean sentence in one payload", () => {
  assert.equal(
    normalizeTerminalHangulInput(
      "안ㄴㅕㅇ하ㅅㅔㅇㅛ 직ㅡㅁ으ㄴ 어ㄸㅓㄴ강ㅛ\r",
    ),
    "안녕하세요 지금은 어떤가요\r",
  );
});

test("normalizes incremental mixed Korean chunks at word boundaries", () => {
  const normalizer = new TerminalHangulInputNormalizer();
  assert.equal(normalizer.normalize("안"), "");
  assert.equal(normalizer.normalize("ㄴㅕㅇ하ㅅㅔㅇㅛ "), "안녕하세요 ");
  assert.equal(normalizer.normalize("직ㅡㅁ으ㄴ "), "지금은 ");
  assert.equal(normalizer.normalize("어ㄸㅓㄴ강ㅛ\r"), "어떤가요\r");
});

test("normalizes compatibility jamo split over multiple socket frames", () => {
  const normalizer = new TerminalHangulInputNormalizer();
  assert.equal(normalizer.normalize("ㅇ"), "");
  assert.equal(normalizer.normalize("ㅏ"), "");
  assert.equal(normalizer.normalize("ㄴ"), "");
  assert.equal(normalizer.normalize("ㄴㅕㅇ\r"), "안녕\r");
});

test("keeps non-Hangul terminal controls immediate", () => {
  const normalizer = new TerminalHangulInputNormalizer();
  assert.equal(normalizer.normalize("ls -la\r"), "ls -la\r");
  assert.equal(normalizer.normalize("\x03"), "\x03");
});

test("backspace edits pending Korean jamo before flush", () => {
  const normalizer = new TerminalHangulInputNormalizer();
  assert.equal(normalizer.normalize("ㅇㅏㄴ"), "");
  assert.equal(normalizer.normalize("\x7fㄴㅕㅇ\r"), "아녕\r");
});
