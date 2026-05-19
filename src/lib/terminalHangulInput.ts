import {
  composeCompatibilityHangulJamo,
  containsCompleteHangul,
  containsHangulJamo,
  decomposeCompleteHangulToCompatibilityJamo,
} from "@/lib/hangulJamo";

function hasHangulInput(value: string): boolean {
  return containsHangulJamo(value) || containsCompleteHangul(value);
}

function isFlushBoundary(char: string): boolean {
  return char === "\r" || char === "\n" || char === "\t" || char >= " ";
}

function isCancelControl(char: string): boolean {
  return char < " " && char !== "\r" && char !== "\n" && char !== "\t";
}

function removeLastCodePoint(value: string): string {
  const chars = Array.from(value);
  chars.pop();
  return chars.join("");
}

export class TerminalHangulInputNormalizer {
  private pending = "";

  normalize(data: string): string {
    if (!data) return "";
    if (!this.pending && !hasHangulInput(data)) return data;

    let output = "";

    for (const char of Array.from(data)) {
      if (hasHangulInput(char)) {
        this.pending += decomposeCompleteHangulToCompatibilityJamo(char);
        continue;
      }

      if (char === "\x7f") {
        if (this.pending) {
          this.pending = removeLastCodePoint(this.pending);
          continue;
        }
        output += char;
        continue;
      }

      if (isCancelControl(char)) {
        this.clear();
        output += char;
        continue;
      }

      if (this.pending && isFlushBoundary(char)) {
        output += this.flush();
      }

      output += char;
    }

    return output;
  }

  flush(): string {
    const pending = this.pending;
    this.pending = "";
    return composeCompatibilityHangulJamo(pending);
  }

  clear(): void {
    this.pending = "";
  }
}

export function normalizeTerminalHangulInput(data: string): string {
  const normalizer = new TerminalHangulInputNormalizer();
  return `${normalizer.normalize(data)}${normalizer.flush()}`;
}
