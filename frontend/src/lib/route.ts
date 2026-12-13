import type { Tab } from "../components/BottomNav";

/**
 * Màn hình chính là thư viện để nghe nhạc ("history"). Chỉ mở thẳng tab Tải về khi có
 * `?tab=download` hoặc khi được mở kèm link cần tải (`?url=` / `?text=` từ Shortcut, bookmarklet).
 */
export function tabFromSearch(search: string): Tab {
  const params = new URLSearchParams(search);
  if (params.get("tab") === "download") return "download";
  if (params.get("tab") !== "history" && (params.has("url") || params.has("text"))) return "download";
  return "history";
}

/** Lấy phần query từ đường dẫn tương đối mà service worker gửi sang ("/?tab=history&job=x"). */
export function searchOf(url: string): string {
  const i = url.indexOf("?");
  return i === -1 ? "" : url.slice(i);
}
