import {
  ArrowDownToLine,
  ClipboardPaste,
  Cloud,
  Download,
  Headphones,
  Inbox,
  ListMusic,
  Loader2,
  Play,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { type Job, isActive } from "../api/types";
import { activeJobs, foldText, matchesQuery } from "../lib/jobs";
import { MIN_ONLINE_QUERY, normalizeQuery, onlineTrack, searchLink, videoStates } from "../lib/search";
import { useYoutubeSearch } from "../lib/useYoutubeSearch";
import { useJobs } from "../state/jobs";
import { usePlayer } from "../state/player";
import { useToast } from "../state/toast";
import { JobCard } from "./JobCard";
import { OnlineResultCard, SourceBadge } from "./OnlineResultCard";
import { Chip } from "./ui";

function Empty({ icon, title, hint }: { icon: React.ReactNode; title: string; hint?: string }) {
  return (
    <div className="grid place-items-center rounded-2xl border border-dashed border-line px-6 py-10 text-center">
      <div className="mb-3 grid size-12 place-items-center rounded-full bg-surface-2 text-muted">{icon}</div>
      <p className="font-medium">{title}</p>
      {hint && <p className="mt-1 max-w-xs text-sm text-muted">{hint}</p>}
    </div>
  );
}

function SectionTitle({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <h2 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold tracking-wide text-muted uppercase">
      {children}
      {count ? (
        <span className="rounded-full bg-accent px-2 py-0.5 text-xs text-accent-ink tabular-nums">{count}</span>
      ) : null}
    </h2>
  );
}

export function QueueSection() {
  const { jobs, loaded } = useJobs();
  const queue = useMemo(() => activeJobs(jobs), [jobs]);

  if (!loaded) return <SkeletonList rows={1} />;
  if (queue.length === 0) return null;
  return (
    <section aria-label="Hàng đợi">
      <SectionTitle count={queue.length}>Hàng đợi</SectionTitle>
      <ul className="flex flex-col gap-3">
        {queue.map((job) => (
          <li key={job.id}>
            <JobCard job={job} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function SkeletonList({ rows }: { rows: number }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Đang tải">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex animate-pulse gap-3 rounded-2xl border border-line bg-surface p-3">
          <div className="aspect-video w-24 rounded-lg bg-surface-2 sm:w-32" />
          <div className="flex-1 space-y-2 pt-1">
            <div className="h-4 w-3/4 rounded bg-surface-2" />
            <div className="h-3 w-1/2 rounded bg-surface-2" />
          </div>
        </div>
      ))}
    </div>
  );
}

type Filter = "all" | "done" | "failed";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "Tất cả" },
  { key: "done", label: "Hoàn tất" },
  { key: "failed", label: "Lỗi" },
];

function filterJobs(jobs: Job[], filter: Filter, query: string): Job[] {
  return jobs.filter((j) => {
    if (isActive(j.status)) return false;
    if (filter === "done" && j.status !== "done") return false;
    if (filter === "failed" && j.status !== "failed" && j.status !== "cancelled") return false;
    return matchesQuery(j, query);
  });
}

function GroupTitle({
  icon,
  children,
  badge,
  count,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  badge: React.ReactNode;
  count?: number;
}) {
  return (
    <h3 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold tracking-wide text-muted uppercase">
      {icon}
      {children}
      {badge}
      {count ? <span className="text-xs font-medium normal-case tabular-nums">({count})</span> : null}
    </h3>
  );
}

/** Kết quả tìm kiếm gộp: nhóm "Trong thư viện" (đã tải) rồi nhóm "Trên YouTube" (online). */
function SearchResults({
  items,
  youtube,
  states,
  online,
  emptyFiltered,
  isLink,
}: {
  items: Job[];
  youtube: ReturnType<typeof useYoutubeSearch>;
  states: ReturnType<typeof videoStates>;
  online: boolean;
  emptyFiltered: boolean;
  isLink: boolean;
}) {
  const { submit } = useJobs();
  const toast = useToast();
  const [bulkBusy, setBulkBusy] = useState(false);
  const results = useMemo(
    () => (youtube.state.status === "done" ? youtube.state.items : []),
    [youtube.state],
  );
  // video đã có file thì chỉ xuất hiện ở nhóm "Đã tải", không lặp lại ở nhóm Online
  const onlineItems = useMemo(
    () => results.filter((r) => states.get(r.video_id)?.kind !== "downloaded"),
    [results, states],
  );
  const playlist = useMemo(() => onlineItems.map(onlineTrack), [onlineItems]);
  const linkInfo = youtube.state.status === "done" ? youtube.state.link : undefined;
  const isPlaylist = linkInfo?.kind === "playlist";
  // video chưa có file và chưa nằm trong hàng đợi: những gì "Tải tất cả" sẽ thêm
  const todo = useMemo(() => onlineItems.filter((r) => states.get(r.video_id)?.kind !== "downloading"), [onlineItems, states]);
  const truncated = isPlaylist && linkInfo?.limit != null && results.length >= linkInfo.limit;

  const downloadAll = async () => {
    setBulkBusy(true);
    let added = 0;
    let failed = 0;
    for (const r of todo) {
      const res = await submit(r.url);
      if (res.kind === "created") added += 1;
      else if (res.kind === "error") {
        failed += todo.length - todo.indexOf(r); // lỗi (hết phiên, server sập…): dừng, không gửi tiếp
        break;
      }
    }
    setBulkBusy(false);
    toast.push({
      tone: failed > 0 ? "error" : "info",
      title: added > 0 ? `Đã thêm ${added} bài vào hàng đợi` : "Không có bài nào được thêm",
      text: failed > 0 ? `${failed} bài không thêm được.` : added > 0 ? "Sẽ báo cho bạn khi tải xong." : undefined,
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Trong thư viện">
        <GroupTitle icon={<Headphones className="size-4" />} badge={<SourceBadge kind="downloaded" />} count={items.length}>
          Trong thư viện
        </GroupTitle>
        {items.length === 0 ? (
          <p className="px-1 text-sm text-muted">
            {emptyFiltered ? "Không có bài nào khớp bộ lọc này." : "Chưa có bài nào đã tải khớp từ khóa."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {items.map((job) => (
              <li key={job.id}>
                <JobCard job={job} playlist={items} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Trên YouTube">
        <GroupTitle icon={<Cloud className="size-4" />} badge={<SourceBadge kind="online" />} count={onlineItems.length}>
          {isPlaylist ? "Danh sách phát" : "Trên YouTube"}
        </GroupTitle>
        {isPlaylist && (
          <div className="mb-3 flex items-center justify-between gap-3 px-1">
            <p className="min-w-0 truncate text-sm font-medium">{linkInfo?.title ?? "Danh sách phát"}</p>
            {todo.length > 0 && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void downloadAll()}
                className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-line px-3 text-sm font-semibold hover:bg-surface-2 disabled:opacity-60"
              >
                {bulkBusy ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />}
                Tải tất cả ({todo.length})
              </button>
            )}
          </div>
        )}
        {truncated && (
          <p className="mb-3 px-1 text-xs text-muted">Chỉ hiện {linkInfo?.limit} video đầu tiên của danh sách.</p>
        )}
        {!online ? (
          <p className="px-1 text-sm text-muted">Đang offline nên chỉ tìm được trong thư viện.</p>
        ) : youtube.state.status === "error" ? (
          <div role="alert" className="flex items-start gap-3 rounded-xl bg-bad/10 p-3 text-sm text-bad">
            <p className="min-w-0 flex-1 break-words">{youtube.state.message}</p>
            <button
              type="button"
              onClick={youtube.retry}
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-lg border border-bad/40 px-3 font-semibold"
            >
              <RotateCcw className="size-4" /> Thử lại
            </button>
          </div>
        ) : youtube.state.status !== "done" ? (
          <p role="status" className="flex items-center gap-2 px-1 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Đang tìm trên YouTube…
          </p>
        ) : onlineItems.length === 0 ? (
          <p className="px-1 text-sm text-muted">
            {results.length > 0
              ? "Mọi kết quả đều đã có trong thư viện."
              : isLink
                ? "Link này không có video nào nghe được."
                : "YouTube không có kết quả nào."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {onlineItems.map((r) => {
              const st = states.get(r.video_id);
              return (
                <li key={r.video_id}>
                  <OnlineResultCard
                    result={r}
                    downloading={st?.kind === "downloading" ? st.job : undefined}
                    playlist={playlist}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Thư viện để nghe nhạc (tìm kiếm + lọc + phát tất cả). Khi hiển thị sẽ tự đánh dấu đã xem. */
export function HistorySection({
  visible = true,
  onGoDownload,
}: {
  visible?: boolean;
  /** Chuyển sang màn hình tải / cắt (chỉ cần trên điện thoại, nơi hai màn hình tách riêng). */
  onGoDownload?: () => void;
}) {
  const player = usePlayer();
  const toast = useToast();
  const { jobs, loaded, online, unseen, markSeen } = useJobs();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  // Clipboard API chỉ có trên trang https/localhost; thiếu thì ẩn nút, vẫn dán tay được
  const canPaste = typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";
  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setQuery(text);
      else toast.push({ tone: "info", title: "Clipboard đang trống" });
    } catch {
      toast.push({ tone: "error", title: "Không đọc được clipboard", text: "Hãy cho phép dán, hoặc dán tay vào ô." });
    }
  };
  const deferred = useDeferredValue(query);
  // gõ từ 2 ký tự trở lên: tìm cả trong thư viện lẫn trên YouTube
  // dán link YouTube (video hoặc danh sách phát) cũng là tìm kiếm: hiện đúng các video trong link
  const link = useMemo(() => searchLink(deferred), [deferred]);
  const searching = link !== null || foldText(normalizeQuery(deferred)).length >= MIN_ONLINE_QUERY;
  const youtube = useYoutubeSearch(deferred, online);
  const states = useMemo(() => videoStates(jobs), [jobs]);
  const filtered = useMemo(() => {
    if (link === null) return filterJobs(jobs, filter, deferred);
    const ids =
      youtube.state.status === "done" ? new Set(youtube.state.items.map((r) => r.video_id)) : new Set<string>();
    return filterJobs(jobs, filter, "").filter((j) => j.kind === "download" && j.video_id && ids.has(j.video_id));
  }, [jobs, filter, deferred, link, youtube.state]);
  // Video YouTube đã có file trên máy chủ thì thuộc nhóm "Đã tải", dù tiêu đề không chứa đúng từ khóa
  const items = useMemo(() => {
    if (!searching || link !== null || filter !== "all" || youtube.state.status !== "done") return filtered;
    const have = new Set(filtered.map((j) => j.id));
    const extra = youtube.state.items.flatMap((r) => {
      const st = states.get(r.video_id);
      return st?.kind === "downloaded" && !have.has(st.job.id) ? [st.job] : [];
    });
    return [...filtered, ...extra];
  }, [searching, link, filter, youtube.state, filtered, states]);
  const playable = useMemo(() => items.filter((j) => j.audio_url), [items]);

  useEffect(() => {
    if (!visible || unseen === 0) return;
    const t = window.setTimeout(() => void markSeen(), 1500);
    return () => window.clearTimeout(t);
  }, [visible, unseen, markSeen]);

  return (
    <section aria-label="Thư viện">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="px-1 text-sm font-semibold tracking-wide text-muted uppercase">Thư viện</h2>
        <div className="flex items-center gap-2">
          {playable.length > 0 && (
            <button
              type="button"
              onClick={() => player.playFrom(playable[0], items)}
              className="flex h-11 items-center gap-1.5 rounded-xl bg-accent-soft px-3 text-sm font-semibold text-accent"
            >
              <Play className="size-4" /> Phát tất cả
            </button>
          )}
          {onGoDownload && (
            <button
              type="button"
              onClick={onGoDownload}
              className="flex h-11 items-center gap-1.5 rounded-xl border border-line px-3 text-sm font-semibold lg:hidden"
            >
              <Download className="size-4" /> Tải / cắt
            </button>
          )}
        </div>
      </div>
      <div className="mb-3 flex items-center gap-1 rounded-xl border border-line bg-surface pr-1 pl-3 focus-within:border-accent">
        <Search className="size-5 shrink-0 text-muted" />
        <input
          type="search"
          placeholder="Tìm bài hoặc dán link YouTube…"
          aria-label="Tìm kiếm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-12 min-w-0 flex-1 bg-transparent px-1 outline-none placeholder:text-muted/70 [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <button
            type="button"
            aria-label="Xóa tìm kiếm"
            onClick={() => setQuery("")}
            className="grid size-11 place-items-center rounded-lg text-muted hover:bg-surface-2"
          >
            <X className="size-4" />
          </button>
        ) : (
          canPaste && (
            <button
              type="button"
              aria-label="Dán từ clipboard"
              onClick={() => void paste()}
              className="flex h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-accent hover:bg-surface-2"
            >
              <ClipboardPaste className="size-4" /> Dán
            </button>
          )
        )}
      </div>
      <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
        {FILTERS.map((f) => (
          <Chip key={f.key} active={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </Chip>
        ))}
      </div>

      {!loaded ? (
        <SkeletonList rows={3} />
      ) : searching ? (
        <SearchResults
          items={items}
          youtube={youtube}
          states={states}
          online={online}
          emptyFiltered={filter !== "all"}
          isLink={link !== null}
        />
      ) : items.length === 0 ? (
        query || filter !== "all" ? (
          <Empty icon={<Search className="size-6" />} title="Không có kết quả" hint="Thử từ khóa hoặc bộ lọc khác." />
        ) : (
          <Empty
            icon={<Inbox className="size-6" />}
            title="Thư viện đang trống"
            hint="Gõ tên bài hoặc dán link YouTube vào ô tìm kiếm rồi bấm Tải về. Các bản đã tải sẽ xuất hiện ở đây."
          />
        )
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((job) => (
            <li key={job.id}>
              <JobCard job={job} playlist={items} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Vài mục gần đây, dùng trên tab "Tải về" của điện thoại. */
export function RecentSection({ onSeeAll }: { onSeeAll: () => void }) {
  const { jobs, loaded } = useJobs();
  const recent = useMemo(() => jobs.filter((j) => !isActive(j.status)).slice(0, 3), [jobs]);
  if (!loaded || recent.length === 0) {
    return loaded ? (
      <Empty
        icon={<ListMusic className="size-6" />}
        title="Sẵn sàng tải"
        hint="Tìm bài hoặc dán link YouTube ở tab Thư viện rồi bấm Tải về trên kết quả. Có thể thêm nhiều bài liên tiếp, app sẽ tải lần lượt."
      />
    ) : null;
  }
  return (
    <section aria-label="Gần đây">
      <div className="mb-3 flex items-center justify-between px-1">
        <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">Gần đây</h2>
        <button type="button" onClick={onSeeAll} className="h-9 px-2 text-sm font-semibold text-accent">
          Xem tất cả
        </button>
      </div>
      <ul className="flex flex-col gap-3">
        {recent.map((job) => (
          <li key={job.id}>
            <JobCard job={job} playlist={recent} />
          </li>
        ))}
      </ul>
    </section>
  );
}
