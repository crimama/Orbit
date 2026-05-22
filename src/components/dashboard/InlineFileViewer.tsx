"use client";

import { useMemo, useState } from "react";
import {
  getInlineFileViewerKind,
  inlineFileViewerLabel,
} from "@/lib/inlineFileViewer";

interface InlineFileViewerProps {
  projectId: string;
  filePath: string;
}

function fileName(filePath: string): string {
  return filePath.split("/").filter(Boolean).pop() || filePath || "Preview";
}

export default function InlineFileViewer({
  projectId,
  filePath,
}: InlineFileViewerProps) {
  const [version, setVersion] = useState(0);
  const kind = getInlineFileViewerKind(filePath) ?? "pdf";
  const label = inlineFileViewerLabel(filePath);
  const src = useMemo(() => {
    const query = new URLSearchParams({ path: filePath, v: String(version) });
    return `/api/projects/${projectId}/files/view?${query.toString()}`;
  }, [filePath, projectId, version]);
  const downloadHref = useMemo(() => {
    const query = new URLSearchParams({ path: filePath });
    return `/api/projects/${projectId}/files/download?${query.toString()}`;
  }, [filePath, projectId]);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-neutral-950">
      <div className="flex min-h-10 items-center gap-2 border-b border-neutral-800 bg-neutral-900 px-3 text-xs">
        <span className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-semibold text-sky-200">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-neutral-200">
          {fileName(filePath)}
        </span>
        <button
          type="button"
          onClick={() => setVersion((value) => value + 1)}
          className="rounded border border-neutral-700 px-2 py-1 text-neutral-300 hover:bg-neutral-800"
        >
          Reload
        </button>
        <a
          href={downloadHref}
          className="rounded border border-neutral-700 px-2 py-1 text-neutral-300 hover:bg-neutral-800"
        >
          Download
        </a>
      </div>
      {kind === "image" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.08)_1px,transparent_0)] bg-[length:18px_18px] p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={src}
            src={src}
            alt={fileName(filePath)}
            className="max-h-full max-w-full object-contain"
          />
        </div>
      ) : (
        <iframe
          key={src}
          src={src}
          title={fileName(filePath)}
          sandbox={kind === "html" ? "" : undefined}
          referrerPolicy={kind === "html" ? "no-referrer" : undefined}
          className="min-h-0 flex-1 bg-neutral-900"
        />
      )}
    </div>
  );
}
