"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  ApiResponse,
  AttentionItemInfo,
  AttentionStatus,
} from "@/lib/types";

const REFRESH_INTERVAL_MS = 15_000;

export function useAttentionQueue() {
  const [items, setItems] = useState<AttentionItemInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [openResponse, acknowledgedResponse] = await Promise.all([
        fetch("/api/attention?status=open&limit=50", { cache: "no-store" }),
        fetch("/api/attention?status=acknowledged&limit=50", {
          cache: "no-store",
        }),
      ]);
      if (!openResponse.ok || !acknowledgedResponse.ok) {
        throw new Error("Attention queue could not be refreshed");
      }
      const open = (await openResponse.json()) as ApiResponse<
        AttentionItemInfo[]
      >;
      const acknowledged = (await acknowledgedResponse.json()) as ApiResponse<
        AttentionItemInfo[]
      >;
      if ("data" in open && "data" in acknowledged) {
        setItems(
          [...open.data, ...acknowledged.data].sort(
            (a, b) =>
              new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
          ),
        );
      }
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Refresh failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    const handleFocus = () => void refresh();
    window.addEventListener("focus", handleFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [refresh]);

  const updateStatus = useCallback(
    async (id: string, status: AttentionStatus) => {
      try {
        const response = await fetch(`/api/attention/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status }),
        });
        if (!response.ok) {
          throw new Error("Attention status could not be saved");
        }
        const json = (await response.json()) as ApiResponse<AttentionItemInfo>;
        if (!("data" in json)) return;
        setItems((previous) =>
          status === "resolved"
            ? previous.filter((item) => item.id !== id)
            : previous.map((item) => (item.id === id ? json.data : item)),
        );
        setError(null);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Update failed");
        throw reason;
      }
    },
    [],
  );

  return { items, loading, error, refresh, updateStatus };
}
