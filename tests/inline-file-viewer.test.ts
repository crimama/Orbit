import assert from "node:assert/strict";
import test from "node:test";
import {
  getInlineFileViewerKind,
  inlineFileViewerContentType,
  inlineFileViewerLabel,
  looksLikeInlinePreviewFile,
} from "../src/lib/inlineFileViewer";

test("classifies inline preview file types by extension", () => {
  assert.equal(getInlineFileViewerKind("docs/report.pdf"), "pdf");
  assert.equal(getInlineFileViewerKind("assets/photo.JPG"), "image");
  assert.equal(getInlineFileViewerKind("public/index.html"), "html");
  assert.equal(getInlineFileViewerKind("src/app.ts"), null);
});

test("resolves preview labels and content types", () => {
  assert.equal(inlineFileViewerLabel("diagram.svg"), "IMG");
  assert.equal(inlineFileViewerLabel("page.htm"), "HTML");
  assert.equal(inlineFileViewerContentType("photo.webp"), "image/webp");
  assert.equal(
    inlineFileViewerContentType("page.html"),
    "text/html; charset=utf-8",
  );
  assert.equal(inlineFileViewerContentType("note.md"), null);
});

test("sniffs preview file signatures before inline serving", () => {
  assert.equal(
    looksLikeInlinePreviewFile("report.pdf", Buffer.from("%PDF-1.7")),
    true,
  );
  assert.equal(
    looksLikeInlinePreviewFile(
      "image.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ),
    true,
  );
  assert.equal(
    looksLikeInlinePreviewFile("page.html", Buffer.from("<!doctype html>")),
    true,
  );
  assert.equal(
    looksLikeInlinePreviewFile("page.html", Buffer.from("plain text")),
    false,
  );
});
