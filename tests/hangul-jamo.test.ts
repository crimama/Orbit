import assert from "node:assert/strict";
import test from "node:test";
import {
  composeCompatibilityHangulJamo,
  composeCompatibilityHangulJamoStablePrefix,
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

test("commits only stable Korean syllable prefixes during mobile typing", () => {
  assert.deepEqual(composeCompatibilityHangulJamoStablePrefix("ㅇㅖㄹㅡ"), {
    committed: "예",
    pending: "ㄹㅡ",
  });
  assert.deepEqual(
    composeCompatibilityHangulJamoStablePrefix("ㅇㅖㄹㅡㄹㄷㅡ"),
    {
      committed: "예를",
      pending: "ㄷㅡ",
    },
  );
  assert.deepEqual(
    composeCompatibilityHangulJamoStablePrefix("ㅇㅖㄹㅡㄹㄷㅡㄹㅁㅕ"),
    {
      committed: "예를들",
      pending: "ㅁㅕ",
    },
  );
});

test("keeps ambiguous final Korean syllables pending until timeout", () => {
  assert.deepEqual(composeCompatibilityHangulJamoStablePrefix("ㅁㅕㄴ"), {
    committed: "",
    pending: "ㅁㅕㄴ",
  });
  assert.deepEqual(composeCompatibilityHangulJamoStablePrefix("ㄱㅏㅂㅅ"), {
    committed: "",
    pending: "ㄱㅏㅂㅅ",
  });
});
