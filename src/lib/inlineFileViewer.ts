export type InlineFileViewerKind = "pdf" | "image" | "html";

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function lowerPath(filePath: string | null | undefined): string {
  return (filePath ?? "").trim().toLowerCase();
}

function fileExtension(filePath: string | null | undefined): string {
  const normalized = lowerPath(filePath);
  const dotIndex = normalized.lastIndexOf(".");
  return dotIndex >= 0 ? normalized.slice(dotIndex) : "";
}

export function getInlineFileViewerKind(
  filePath: string | null | undefined,
): InlineFileViewerKind | null {
  const ext = fileExtension(filePath);
  if (ext === ".pdf") return "pdf";
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext in IMAGE_CONTENT_TYPES) return "image";
  return null;
}

export function isInlinePreviewPath(
  filePath: string | null | undefined,
): boolean {
  return getInlineFileViewerKind(filePath) !== null;
}

export function inlineFileViewerLabel(
  filePath: string | null | undefined,
): string {
  const kind = getInlineFileViewerKind(filePath);
  if (kind === "pdf") return "PDF";
  if (kind === "html") return "HTML";
  if (kind === "image") return "IMG";
  return "FILE";
}

export function inlineFileViewerContentType(filePath: string): string | null {
  const ext = fileExtension(filePath);
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".html" || ext === ".htm") return "text/html; charset=utf-8";
  return IMAGE_CONTENT_TYPES[ext] ?? null;
}

function asciiPrefix(bytes: Uint8Array, length: number): string {
  let value = "";
  const end = Math.min(bytes.length, length);
  for (let index = 0; index < end; index += 1) {
    value += String.fromCharCode(bytes[index] ?? 0);
  }
  return value;
}

function hasPrefix(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

function startsWithHtml(bytes: Uint8Array): boolean {
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  return (
    text.startsWith("<!doctype html") ||
    text.startsWith("<html") ||
    text.startsWith("<head") ||
    text.startsWith("<body") ||
    text.startsWith("<meta") ||
    text.startsWith("<title")
  );
}

function startsWithSvg(bytes: Uint8Array): boolean {
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  return (
    text.startsWith("<svg") ||
    (text.startsWith("<?xml") && text.includes("<svg"))
  );
}

export function looksLikeInlinePreviewFile(
  filePath: string,
  bytes: Uint8Array,
): boolean {
  const ext = fileExtension(filePath);
  if (ext === ".pdf") return asciiPrefix(bytes, 5) === "%PDF-";
  if (ext === ".html" || ext === ".htm") return startsWithHtml(bytes);
  if (ext === ".svg") return startsWithSvg(bytes);
  if (ext === ".png") {
    return hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    return hasPrefix(bytes, [0xff, 0xd8, 0xff]);
  }
  if (ext === ".gif") {
    const prefix = asciiPrefix(bytes, 6);
    return prefix === "GIF87a" || prefix === "GIF89a";
  }
  if (ext === ".webp") {
    return (
      asciiPrefix(bytes, 4) === "RIFF" &&
      asciiPrefix(bytes.subarray(8), 4) === "WEBP"
    );
  }
  return false;
}
