import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { LinkResult, SearchResult } from "../api/types";
import { MIN_ONLINE_QUERY, normalizeQuery, searchLink } from "./search";

/** Thông tin thêm khi ô tìm kiếm chứa link YouTube thay vì từ khóa. */
export type LinkInfo = Pick<LinkResult, "kind" | "title" | "limit">;

export type YoutubeSearch =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "done"; items: SearchResult[]; link?: LinkInfo; key: string };

/**
 * Tìm trên YouTube sau khi người dùng ngừng gõ `delay` ms. Mỗi lần gõ mới hủy yêu cầu trước,
 * nên kết quả của từ khóa cũ không bao giờ ghi đè kết quả của từ khóa mới.
 * Nếu ô chứa link YouTube (video hoặc danh sách phát) thì đọc nội dung link ngay, không chờ gõ xong.
 */
export function useYoutubeSearch(query: string, enabled: boolean, delay = 500) {
  const [state, setState] = useState<YoutubeSearch>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const link = searchLink(query);
  const q = link ?? normalizeQuery(query);
  const active = enabled && (link !== null || q.length >= MIN_ONLINE_QUERY);

  useEffect(() => {
    if (!active) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "loading" });
    const controller = new AbortController();
    const fail = (e: unknown) => {
      if (controller.signal.aborted) return;
      const message = e instanceof Error ? e.message : "Không tìm được trên YouTube";
      setState({ status: "error", message });
    };
    const run = () => {
      if (link !== null) {
        api
          .resolveLink(link, controller.signal)
          .then((res) => {
            if (controller.signal.aborted) return;
            const { items, ...info } = res;
            setState({ status: "done", items, link: info, key: q });
          })
          .catch(fail);
      } else {
        api
          .searchYoutube(q, controller.signal)
          .then((res) => {
            if (!controller.signal.aborted) setState({ status: "done", items: res.items, key: q });
          })
          .catch(fail);
      }
    };
    const timer = window.setTimeout(run, link !== null ? Math.min(delay, 300) : delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [q, link, active, delay, attempt]);

  // kết quả của ô cũ (từ khóa ↔ link) không được hiện ra dù chỉ một khung hình khi ô đã đổi
  const current: YoutubeSearch =
    state.status === "done" && (!active || state.key !== q) ? { status: active ? "loading" : "idle" } : state;
  return { state: current, retry: () => setAttempt((n) => n + 1) };
}
