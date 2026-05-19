export function containsHangulJamo(value: string): boolean {
  return /[\u1100-\u11ff\u3130-\u318f]/.test(value);
}

export function containsCompleteHangul(value: string): boolean {
  return /[\uac00-\ud7a3]/.test(value);
}

export interface IncrementalHangulComposition {
  committed: string;
  pending: string;
}

const HANGUL_LEADS = [
  "ㄱ",
  "ㄲ",
  "ㄴ",
  "ㄷ",
  "ㄸ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅃ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅉ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
] as const;

const HANGUL_VOWELS = [
  "ㅏ",
  "ㅐ",
  "ㅑ",
  "ㅒ",
  "ㅓ",
  "ㅔ",
  "ㅕ",
  "ㅖ",
  "ㅗ",
  "ㅘ",
  "ㅙ",
  "ㅚ",
  "ㅛ",
  "ㅜ",
  "ㅝ",
  "ㅞ",
  "ㅟ",
  "ㅠ",
  "ㅡ",
  "ㅢ",
  "ㅣ",
] as const;

const HANGUL_TAILS = [
  "",
  "ㄱ",
  "ㄲ",
  "ㄳ",
  "ㄴ",
  "ㄵ",
  "ㄶ",
  "ㄷ",
  "ㄹ",
  "ㄺ",
  "ㄻ",
  "ㄼ",
  "ㄽ",
  "ㄾ",
  "ㄿ",
  "ㅀ",
  "ㅁ",
  "ㅂ",
  "ㅄ",
  "ㅅ",
  "ㅆ",
  "ㅇ",
  "ㅈ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
] as const;

const HANGUL_COMPOUND_VOWELS = new Map<string, string>([
  ["ㅗㅏ", "ㅘ"],
  ["ㅗㅐ", "ㅙ"],
  ["ㅗㅣ", "ㅚ"],
  ["ㅜㅓ", "ㅝ"],
  ["ㅜㅔ", "ㅞ"],
  ["ㅜㅣ", "ㅟ"],
  ["ㅡㅣ", "ㅢ"],
]);

const HANGUL_COMPOUND_TAILS = new Map<string, string>([
  ["ㄱㅅ", "ㄳ"],
  ["ㄴㅈ", "ㄵ"],
  ["ㄴㅎ", "ㄶ"],
  ["ㄹㄱ", "ㄺ"],
  ["ㄹㅁ", "ㄻ"],
  ["ㄹㅂ", "ㄼ"],
  ["ㄹㅅ", "ㄽ"],
  ["ㄹㅌ", "ㄾ"],
  ["ㄹㅍ", "ㄿ"],
  ["ㄹㅎ", "ㅀ"],
  ["ㅂㅅ", "ㅄ"],
]);

const HANGUL_LEAD_INDEX = new Map<string, number>(
  HANGUL_LEADS.map((value, index) => [value, index]),
);
const HANGUL_VOWEL_INDEX = new Map<string, number>(
  HANGUL_VOWELS.map((value, index) => [value, index]),
);
const HANGUL_TAIL_INDEX = new Map<string, number>(
  HANGUL_TAILS.map((value, index) => [value, index]),
);
const HANGUL_SYLLABLE_BASE = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const HANGUL_VOWEL_COUNT = HANGUL_VOWELS.length;
const HANGUL_TAIL_COUNT = HANGUL_TAILS.length;

function composeHangulSyllable(lead: string, vowel: string, tail = ""): string {
  const leadIndex = HANGUL_LEAD_INDEX.get(lead);
  const vowelIndex = HANGUL_VOWEL_INDEX.get(vowel);
  const tailIndex = HANGUL_TAIL_INDEX.get(tail);
  if (leadIndex == null || vowelIndex == null || tailIndex == null) {
    return `${lead}${vowel}${tail}`;
  }
  return String.fromCharCode(
    0xac00 + (leadIndex * 21 + vowelIndex) * 28 + tailIndex,
  );
}

function readHangulVowel(
  chars: string[],
  index: number,
): { value: string; length: number } | null {
  const first = chars[index];
  const second = chars[index + 1];
  if (!first || !HANGUL_VOWEL_INDEX.has(first)) return null;
  if (second) {
    const compound = HANGUL_COMPOUND_VOWELS.get(`${first}${second}`);
    if (compound) return { value: compound, length: 2 };
  }
  return { value: first, length: 1 };
}

function startsHangulSyllable(chars: string[], index: number): boolean {
  const lead = chars[index];
  if (!lead || !HANGUL_LEAD_INDEX.has(lead)) return false;
  return Boolean(readHangulVowel(chars, index + 1));
}

export function composeCompatibilityHangulJamo(value: string): string {
  if (!containsHangulJamo(value)) return value;

  const chars = Array.from(value);
  let output = "";
  let index = 0;

  while (index < chars.length) {
    const lead = chars[index];
    const vowel = readHangulVowel(chars, index + 1);

    if (!lead || !HANGUL_LEAD_INDEX.has(lead) || !vowel) {
      output += chars[index] ?? "";
      index += 1;
      continue;
    }

    let tail = "";
    let tailLength = 0;
    const tailStart = index + 1 + vowel.length;
    const firstTail = chars[tailStart];

    if (firstTail && HANGUL_TAIL_INDEX.has(firstTail)) {
      const nextStartsSyllable = Boolean(readHangulVowel(chars, tailStart + 1));
      if (!nextStartsSyllable) {
        const secondTail = chars[tailStart + 1];
        const compoundTail =
          secondTail && HANGUL_COMPOUND_TAILS.get(`${firstTail}${secondTail}`);
        const compoundIsFinal =
          compoundTail && !readHangulVowel(chars, tailStart + 2);

        if (compoundTail && compoundIsFinal) {
          tail = compoundTail;
          tailLength = 2;
        } else {
          tail = firstTail;
          tailLength = 1;
        }
      }
    }

    output += composeHangulSyllable(lead, vowel.value, tail);
    index += 1 + vowel.length + tailLength;
  }

  return output;
}

function decomposeCompleteHangulSyllable(char: string): string {
  const codePoint = char.codePointAt(0);
  if (
    codePoint == null ||
    codePoint < HANGUL_SYLLABLE_BASE ||
    codePoint > HANGUL_SYLLABLE_END
  ) {
    return char;
  }

  const offset = codePoint - HANGUL_SYLLABLE_BASE;
  const syllableBlockSize = HANGUL_VOWEL_COUNT * HANGUL_TAIL_COUNT;
  const leadIndex = Math.floor(offset / syllableBlockSize);
  const vowelIndex = Math.floor(
    (offset % syllableBlockSize) / HANGUL_TAIL_COUNT,
  );
  const tailIndex = offset % HANGUL_TAIL_COUNT;
  const lead = HANGUL_LEADS[leadIndex];
  const vowel = HANGUL_VOWELS[vowelIndex];
  const tail = HANGUL_TAILS[tailIndex] ?? "";

  if (!lead || !vowel) return char;
  return `${lead}${vowel}${tail}`;
}

export function decomposeCompleteHangulToCompatibilityJamo(
  value: string,
): string {
  if (!containsCompleteHangul(value)) return value;
  return Array.from(value).map(decomposeCompleteHangulSyllable).join("");
}

export function composeCompatibilityHangulJamoStablePrefix(
  value: string,
): IncrementalHangulComposition {
  if (!containsHangulJamo(value)) {
    return { committed: value, pending: "" };
  }

  const chars = Array.from(value);
  let committed = "";
  let index = 0;

  while (index < chars.length) {
    const lead = chars[index];

    if (!lead || !HANGUL_LEAD_INDEX.has(lead)) {
      if (containsHangulJamo(lead ?? "")) break;
      committed += lead ?? "";
      index += 1;
      continue;
    }

    const vowel = readHangulVowel(chars, index + 1);
    if (!vowel) break;

    const tailStart = index + 1 + vowel.length;
    const firstTail = chars[tailStart];

    if (!firstTail) break;

    if (!HANGUL_TAIL_INDEX.has(firstTail)) {
      committed += composeHangulSyllable(lead, vowel.value);
      index = tailStart;
      continue;
    }

    if (startsHangulSyllable(chars, tailStart)) {
      committed += composeHangulSyllable(lead, vowel.value);
      index = tailStart;
      continue;
    }

    const secondTail = chars[tailStart + 1];
    if (!secondTail) break;

    if (startsHangulSyllable(chars, tailStart + 1)) {
      committed += composeHangulSyllable(lead, vowel.value, firstTail);
      index = tailStart + 1;
      continue;
    }

    const compoundTail = HANGUL_COMPOUND_TAILS.get(`${firstTail}${secondTail}`);
    if (compoundTail) {
      const afterCompoundTail = tailStart + 2;
      const next = chars[afterCompoundTail];
      if (!next) break;

      committed += composeHangulSyllable(lead, vowel.value, compoundTail);
      index = afterCompoundTail;
      continue;
    }

    committed += composeHangulSyllable(lead, vowel.value, firstTail);
    index = tailStart + 1;
  }

  return {
    committed,
    pending: chars.slice(index).join(""),
  };
}
