import { useCallback, useEffect, useRef, useState } from "react";
import type { Job } from "../api/types";
import { extractYoutubeUrl, looksLikeYoutubeUrl } from "../lib/youtube";
import { useJobs } from "../state/jobs";
import { usePlayer } from "../state/player";
import { useToast } from "../state/toast";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * Không có giao diện nhập link: chỉ xử lý link được chia sẻ vào app
 * (Share Target của PWA, hoặc mở `/?url=<link>` từ Shortcut/bookmarklet).
 */
export function ShareLink() {
  const { submit } = useJobs();
  const toast = useToast();
  const player = usePlayer();
  const [duplicate, setDuplicate] = useState<{ url: string; job: Job } | null>(null);

  const send = useCallback(
    async (raw: string, force = false) => {
      const url = extractYoutubeUrl(raw) ?? raw.trim();
      if (!looksLikeYoutubeUrl(url)) {
        toast.push({ tone: "error", title: "Đây không phải link YouTube" });
        return;
      }
      const res = await submit(url, { force });
      switch (res.kind) {
        case "created":
          toast.push({ tone: "info", title: "Đã thêm vào hàng đợi", text: "Sẽ báo cho bạn khi tải xong." });
          break;
        case "duplicate":
          setDuplicate({ url, job: res.job });
          break;
        case "already_queued":
          toast.push({ tone: "info", title: "Video này đang trong hàng đợi" });
          break;
        case "error":
          toast.push({ tone: "error", title: res.message });
          break;
      }
    },
    [submit, toast],
  );

  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const params = new URLSearchParams(window.location.search);
    const shared = params.get("url") ?? params.get("text");
    if (!shared) return;
    window.history.replaceState(null, "", window.location.pathname);
    void send(shared);
  }, [send]);

  return (
    <ConfirmDialog
      open={duplicate !== null}
      title="Video này đã được tải"
      confirmLabel="Tải lại bản mới"
      cancelLabel="Đóng"
      secondary={
        duplicate?.job.has_file
          ? {
              label: "Nghe bản đã tải",
              onClick: () => {
                if (duplicate) player.toggle(duplicate.job);
                setDuplicate(null);
              },
            }
          : undefined
      }
      onConfirm={() => {
        const d = duplicate;
        setDuplicate(null);
        if (d) void send(d.url, true);
      }}
      onClose={() => setDuplicate(null)}
    >
      <p className="line-clamp-2 font-medium text-ink">{duplicate?.job.title}</p>
      <p className="mt-1">Bạn muốn nghe lại bản đã có hay tải lại từ đầu?</p>
    </ConfirmDialog>
  );
}
