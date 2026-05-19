import assert from "node:assert/strict";
import test from "node:test";
import {
  composeCompatibilityHangulJamo,
  composeCompatibilityHangulJamoStablePrefix,
  containsHangulJamo,
} from "../src/lib/hangulJamo";

function composeMobileTerminalStream(raw: string | string[]): string {
  let output = "";
  let pending = "";

  const chunks = Array.isArray(raw) ? raw : Array.from(raw);

  for (const chunk of chunks) {
    if (chunk === " " || chunk === "\n" || chunk === "\r") {
      output += composeCompatibilityHangulJamo(pending);
      pending = "";
      output += chunk;
      continue;
    }

    const normalizedChunk = composeCompatibilityHangulJamo(chunk);
    if (containsHangulJamo(chunk) || containsHangulJamo(normalizedChunk)) {
      pending += chunk;
      continue;
    }

    output += composeCompatibilityHangulJamo(pending);
    pending = "";
    output += normalizedChunk;
  }

  output += composeCompatibilityHangulJamo(pending);
  return output;
}

test("composes mobile Korean jamo fragments into complete syllables", () => {
  assert.equal(
    composeCompatibilityHangulJamo("ㅇㅖㄹㅡㄹㄷㅡㄹㅁㅕㄴ"),
    "예를들면",
  );
});

test("composes reported mobile Korean words only after a boundary", () => {
  assert.equal(composeCompatibilityHangulJamo("ㅈㅣㄱㅡㅁㅇㅡㄴ"), "지금은");
  assert.equal(composeCompatibilityHangulJamo("ㅇㅓㄸㅓㄴㄱㅏㅇㅛ"), "어떤가요");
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

test("keeps ambiguous final Korean syllables pending until an input boundary", () => {
  assert.deepEqual(composeCompatibilityHangulJamoStablePrefix("ㅁㅕㄴ"), {
    committed: "",
    pending: "ㅁㅕㄴ",
  });
  assert.deepEqual(composeCompatibilityHangulJamoStablePrefix("ㄱㅏㅂㅅ"), {
    committed: "",
    pending: "ㄱㅏㅂㅅ",
  });
});

test("keeps Korean syllable boundaries correct for the reported mobile sentence", () => {
  assert.equal(
    composeMobileTerminalStream(
      "ㅇㅏㄴㄴㅕㅇㅎㅏㅅㅔㅇㅛ ㅈㅣㄱㅡㅁㅇㅡㄴ ㅇㅓㄸㅓㄴㄱㅏㅇㅛ",
    ),
    "안녕하세요 지금은 어떤가요",
  );
});

test("keeps mixed complete Hangul and raw jamo mobile chunks in order", () => {
  assert.equal(
    composeMobileTerminalStream([
      "안",
      "ㄴ",
      "ㅕ",
      "ㅇ",
      "하",
      "ㅅ",
      "ㅔ",
      "ㅇ",
      "ㅛ",
      " ",
      "ㅈ",
      "ㅣ",
      "ㄱ",
      "ㅡ",
      "ㅁ",
      "ㅇ",
      "ㅡ",
      "ㄴ",
      " ",
      "어",
      "ㄸ",
      "ㅓ",
      "ㄴ",
      "ㄱ",
      "ㅏ",
      "ㅇ",
      "ㅛ",
    ]),
    "안녕하세요 지금은 어떤가요",
  );
});

test("does not prematurely commit a consonant as a previous syllable tail", () => {
  let pending = "";
  let output = "";

  for (const char of Array.from("ㅈㅣㄱ")) {
    pending += char;
    const stable = composeCompatibilityHangulJamoStablePrefix(pending);
    output += stable.committed;
    pending = stable.pending;
  }

  assert.equal(output, "");
  assert.equal(pending, "ㅈㅣㄱ");

  for (const char of Array.from("ㅡㅁ")) {
    pending += char;
    const stable = composeCompatibilityHangulJamoStablePrefix(pending);
    output += stable.committed;
    pending = stable.pending;
  }

  assert.equal(output, "지");
  assert.equal(composeCompatibilityHangulJamo(pending), "금");
});
