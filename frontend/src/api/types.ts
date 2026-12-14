export type JobStatus =
  | "queued"
  | "fetching_info"
  | "downloading"
  | "converting"
  | "done"
  | "failed"
  | "cancelled";

export interface Job {
  id: string;
  kind: "download" | "trim";
  parent_id: string | null;
  url: string;
  video_id: string | null;
  title: string | null;
  channel: string | null;
  thumbnail: string | null;
  duration: number | null;
  status: JobStatus;
  progress: number;
  error_code: string | null;
  error_message: string | null;
  file_size: number | null;
  bitrate: number | null;
  trim_start: number | null;
  trim_end: number | null;
  ytdlp_version: string | null;
  seen: boolean;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  has_file: boolean;
  audio_url: string | null;
  download_url: string | null;
}

/** Một kết quả tìm kiếm trên YouTube (chưa tải về). */
export interface SearchResult {
  video_id: string;
  title: string;
  channel: string | null;
  thumbnail: string | null;
  duration: number | null;
  url: string;
}

/** Nội dung của link YouTube dán vào ô tìm kiếm: một video hoặc cả danh sách phát. */
export interface LinkResult {
  kind: "video" | "playlist";
  title: string | null;
  /** Số video tối đa server đọc từ danh sách phát (null với video đơn). */
  limit: number | null;
  items: SearchResult[];
}

/** Thứ trình phát cần để phát: bài đã tải (Job) hoặc luồng online (xem `onlineTrack`). */
export type Track = Pick<Job, "id" | "title" | "channel" | "thumbnail" | "duration" | "audio_url">;

export interface JobList {
  items: Job[];
  total: number;
  unseen: number;
}

export const ACTIVE: JobStatus[] = ["queued", "fetching_info", "downloading", "converting"];
export const RUNNING: JobStatus[] = ["fetching_info", "downloading", "converting"];

export const isActive = (s: JobStatus) => ACTIVE.includes(s);
export const isRunning = (s: JobStatus) => RUNNING.includes(s);
