import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { SearchResult } from "../api/types";
import { MIN_ONLINE_QUERY, normalizeQuery } from "./search";

export type YoutubeSearch =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; items: SearchResult[] };

/**
 * Tìm trên YouTube sau khi người dùng ngừng gõ `delay` ms. Mỗi lần gõ mới hủy yêu cầu trước,
 * nên kết quả của từ khóa cũ không bao giờ ghi đè kết quả của từ khóa mới.
 */
export function useYoutubeSearch(query: string, enabled: boolean, delay = 500) {
  const [state, setState] = useState<YoutubeSearch>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const q = normalizeQuery(query);
  const active = enabled && q.length >= MIN_ONLINE_QUERY;

  useEffect(() => {
    if (!active) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "loading" });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .searchYoutube(q, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setState({ status: "done", items: res.items });
        })
        .catch((e: unknown) => {
          if (controller.signal.aborted) return;
          const message = e instanceof Error ? e.message : "Không tìm được trên YouTube";
          setState({ status: "error", message });
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, active, delay, attempt]);

  return { state, retry: () => setAttempt((n) => n + 1) };
}
