import { ArrowDownToLine, Cloud, Loader2, Pause, Play } from "lucide-react";
import { memo, useState } from "react";
import type { Job, SearchResult, Track } from "../api/types";
import { formatDuration } from "../lib/format";
import { onlineTrack } from "../lib/search";
import { useJobs } from "../state/jobs";
import { usePlayer } from "../state/player";
import { useToast } from "../state/toast";
import { Thumb } from "./JobCard";
import { IconButton } from "./ui";

/** Chip nhận diện nguồn: "Online" (chưa có trên máy chủ) hoặc "Đã tải" (có file, nghe offline được). */
export function SourceBadge({ kind }: { kind: "online" | "downloaded" }) {
  return kind === "online" ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent">
      <Cloud className="size-3" aria-hidden /> Online
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-ok/15 px-2 py-0.5 text-xs font-semibold text-ok">
      Đã tải
    </span>
  );
}

interface Props {
  result: SearchResult;
  /** Job đang tải video này (nếu có) để hiện tiến độ thay cho nút Tải về. */
  downloading?: Job;
  /** Danh sách bài online đang hiển thị; hết bài thì tự phát bài kế tiếp trong danh sách này. */
  playlist: Track[];
}

export const OnlineResultCard = memo(function OnlineResultCard({ result, downloading, playlist }: Props) {
  const player = usePlayer();
  const { submit } = useJobs();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const track = onlineTrack(result);
  const isCurrent = player.current?.id === track.id;
  const playingThis = isCurrent && player.playing;
  const loadingThis = isCurrent && player.loading;

  const download = async () => {
    setBusy(true);
    const res = await submit(result.url);
    setBusy(false);
    if (res.kind === "created") {
      toast.push({ tone: "info", title: "Đã thêm vào hàng đợi", text: "Sẽ báo cho bạn khi tải xong." });
    } else if (res.kind === "already_queued") {
      toast.push({ tone: "info", title: "Video này đang trong hàng đợi" });
    } else if (res.kind === "duplicate") {
      toast.push({ tone: "info", title: "Video này đã có trong thư viện" });
    } else {
      toast.push({ tone: "error", title: "Không thêm được", text: res.message });
    }
  };

  const pct = downloading ? Math.round(downloading.progress) : 0;
  return (
    <article className="rounded-2xl border border-dashed border-line bg-surface p-3">
      <div className="flex gap-3">
        <Thumb job={result} />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[15px] leading-snug font-semibold">{result.title}</h3>
          <p className="mt-1 truncate text-xs text-muted">
            {[result.channel, result.duration != null ? formatDuration(result.duration) : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="mt-1.5">
            <SourceBadge kind="online" />
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1">
        <IconButton
          label={playingThis ? "Tạm dừng bài online" : "Nghe online"}
          tone="accent"
          onClick={() => player.toggle(track, playlist)}
        >
          {loadingThis ? (
            <Loader2 className="size-5 animate-spin" />
          ) : playingThis ? (
            <Pause className="size-5" />
          ) : (
            <Play className="size-5" />
          )}
        </IconButton>
        {downloading ? (
          <span role="status" className="px-3 text-sm font-semibold text-accent tabular-nums">
            {downloading.status === "queued" ? "Đang chờ tải" : `Đang tải ${pct}%`}
          </span>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void download()}
            className="flex h-11 items-center gap-1.5 rounded-xl border border-line px-3 text-sm font-semibold hover:bg-surface-2 disabled:opacity-60"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />}
            Tải về
          </button>
        )}
      </div>
    </article>
  );
});
