# Image and HTML File Viewer

## Context

Orbit already used `/api/projects/[id]/files/view` and `PdfViewer` to show PDF
files inline from local, SSH, and Docker projects. Image and HTML files still
fell back to editor/binary handling, so quick visual inspection required a
download or an external browser path.

## Implementation

- Added shared inline preview classification for PDF, image, and HTML files.
- Extended the existing inline file view API to stream:
  - PDF: `application/pdf`
  - Images: `png`, `jpg`, `jpeg`, `gif`, `webp`, `svg`
  - HTML: `html`, `htm`
- Added lightweight signature sniffing before inline serving.
- Kept byte range support for PDF and image viewers.
- Applied `nosniff` plus CSP sandbox headers for HTML/SVG previews.
- Reused the existing workspace/file viewer surface so desktop, project files,
  sidebar files, and mobile file browsing all route previewable assets through
  the same endpoint.

## Security Notes

HTML previews are intentionally sandboxed. The iframe does not grant script,
form, popup, or same-origin privileges, and the API response adds CSP sandbox
headers so project HTML cannot execute with Orbit app authority.

## Verification

- `npx tsx --test tests/inline-file-viewer.test.ts`
- `npx tsc --noEmit`
- `npm run lint`
- `DATABASE_URL=file:/tmp/orbit-image-html-viewer-build.db npm run build`
