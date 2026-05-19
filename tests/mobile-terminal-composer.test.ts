import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeMobileTerminalDraft,
  resolveMobileControlInput,
  resolveMobileDraftCommit,
} from "../src/lib/mobileTerminalComposer";

test("keeps browser-composed Korean draft unchanged before sending", () => {
  assert.equal(
    normalizeMobileTerminalDraft("안녕하세요 지금은 어떤가요"),
    "안녕하세요 지금은 어떤가요",
  );
});

test("commits Korean draft with Enter as one PTY payload", () => {
  assert.deepEqual(
    resolveMobileDraftCommit("안녕하세요 지금은 어떤가요", "\r"),
    {
      payloads: ["안녕하세요 지금은 어떤가요\r"],
      clearDraft: true,
      refocus: true,
    },
  );
});

test("commits compatibility jamo draft before Enter", () => {
  assert.deepEqual(resolveMobileDraftCommit("ㅇㅏㄴㄴㅕㅇ", "\r"), {
    payloads: ["안녕\r"],
    clearDraft: true,
    refocus: true,
  });
});

test("repairs mixed complete syllable and jamo Korean draft before sending", () => {
  assert.deepEqual(
    resolveMobileDraftCommit(
      "안ㄴㅕㅇ하ㅅㅔㅇㅛ 직ㅡㅁ으ㄴ 어ㄸㅓㄴ강ㅛ",
      "\r",
    ),
    {
      payloads: ["안녕하세요 지금은 어떤가요\r"],
      clearDraft: true,
      refocus: true,
    },
  );
});

test("appends printable virtual key to current Korean draft", () => {
  assert.deepEqual(resolveMobileControlInput("안녕", "/"), {
    payloads: ["안녕/"],
    clearDraft: true,
    refocus: true,
  });
});

test("sends terminal navigation after committing Korean draft", () => {
  assert.deepEqual(resolveMobileControlInput("안녕", "\x1b[A"), {
    payloads: ["안녕", "\x1b[A"],
    clearDraft: true,
    refocus: true,
  });
});

test("cancels Korean draft for interrupt controls", () => {
  assert.deepEqual(resolveMobileControlInput("안녕", "\x03"), {
    payloads: ["\x03"],
    clearDraft: true,
    refocus: true,
  });
  assert.deepEqual(resolveMobileControlInput("안녕", "\x1b"), {
    payloads: ["\x1b"],
    clearDraft: true,
    refocus: true,
  });
});
