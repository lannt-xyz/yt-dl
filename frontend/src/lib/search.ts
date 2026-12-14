import { type Job, type SearchResult, type Track, isActive } from "../api/types";
import { extractYoutubeUrl } from "./youtube";

/** Một kết quả YouTube thành "bài" để trình phát phát trực tiếp qua `/api/stream/<id>`. */
export function onlineTrack(r: SearchResult): Track {
  return {
    id: `yt:${r.video_id}`,
    title: r.title,
    channel: r.channel,
    thumbnail: r.thumbnail,
    duration: r.duration,
    audio_url: `/api/stream/${r.video_id}`,
  };
}

/** Từ khóa đủ dài để tìm trên YouTube (tránh gọi mạng cho 1 ký tự). */
export const MIN_ONLINE_QUERY = 2;

export function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ");
}

/** Link YouTube trong ô tìm kiếm (dán link, hoặc cả câu chia sẻ có link); null nếu là từ khóa thường. */
export function searchLink(query: string): string | null {
  return extractYoutubeUrl(normalizeQuery(query));
}

export type VideoState =
  | { kind: "downloaded"; job: Job }
  | { kind: "downloading"; job: Job }
  | { kind: "none" };

/**
 * Trạng thái của từng video trong hệ thống: đã tải (có file) thắng đang tải, đang tải thắng chưa có.
 * Bản cắt (`trim`) không tính vì chúng là file khác với video gốc.
 */
export function videoStates(jobs: Job[]): Map<string, VideoState> {
  const map = new Map<string, VideoState>();
  for (const job of jobs) {
    if (job.kind !== "download" || !job.video_id) continue;
    const prev = map.get(job.video_id);
    if (job.status === "done" && job.has_file && job.audio_url) {
      map.set(job.video_id, { kind: "downloaded", job });
    } else if (isActive(job.status) && prev?.kind !== "downloaded") {
      map.set(job.video_id, { kind: "downloading", job });
    }
  }
  return map;
}
