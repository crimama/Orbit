import assert from "node:assert/strict";
import test from "node:test";
import {
  composeCompatibilityHangulJamo,
  containsHangulJamo,
} from "../src/lib/hangulJamo";

test("composes mobile Korean jamo fragments into complete syllables", () => {
  assert.equal(
    composeCompatibilityHangulJamo("ㅇㅖㄹㅡㄹㄷㅡㄹㅁㅕㄴ"),
    "예를들면",
  );
});

test("composes compound vowels and final consonants", () => {
  assert.equal(composeCompatibilityHangulJamo("ㄱㅘㄴㄱㅖ"), "관계");
});

test("leaves incomplete jamo detectable for the mobile input buffer", () => {
  const incomplete = composeCompatibilityHangulJamo("ㄷ");
  assert.equal(incomplete, "ㄷ");
  assert.equal(containsHangulJamo(incomplete), true);
});
