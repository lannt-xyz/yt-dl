import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Track } from "../api/types";
import { useToast } from "./toast";

interface PlayerApi {
  current: Track | null;
  playing: boolean;
  /** Đang chờ dữ liệu (bấm phát một bài online mất vài giây để bắt đầu). */
  loading: boolean;
  time: number;
  duration: number;
  /** `playlist`: danh sách đang hiển thị; hết bài thì tự phát bài kế tiếp trong danh sách này. */
  toggle: (job: Track, playlist?: Track[]) => void;
  /** Luôn phát `job` từ đầu (kể cả khi đang phát chính bài đó), kèm danh sách phát. */
  playFrom: (job: Track, playlist: Track[]) => void;
  next: () => void;
  prev: () => void;
  hasNext: boolean;
  hasPrev: boolean;
  pause: () => void;
  seek: (seconds: number) => void;
  close: () => void;
}

const PlayerContext = createContext<PlayerApi | null>(null);

/** Một thẻ <audio> dùng chung; play() luôn được gọi từ thao tác chạm (yêu cầu của iOS). */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [current, setCurrent] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playlist, setPlaylist] = useState<Track[]>([]);
  const playlistRef = useRef<Track[]>([]);
  const currentRef = useRef<Track | null>(null);

  const index = current ? playlist.findIndex((j) => j.id === current.id) : -1;
  const hasNext = index >= 0 && index < playlist.length - 1;
  const hasPrev = index > 0;

  const safePlay = useCallback((audio: HTMLAudioElement) => {
    audio.play().catch((e: unknown) => {
      // đổi bài nhanh làm lần play() trước bị hủy (AbortError): bài mới đã tự quản trạng thái của nó
      if ((e as { name?: string } | null)?.name === "AbortError") return;
      // bị chặn (NotAllowedError trên iOS) hoặc nguồn hỏng: không được để spinner quay mãi
      setLoading(false);
      setPlaying(false);
    });
  }, []);

  /** Phát một bài (luôn gọi từ thao tác chạm hoặc từ sự kiện `ended` của chính thẻ audio đang phát). */
  const load = useCallback((job: Track) => {
    const audio = audioRef.current;
    if (!audio || !job.audio_url) return;
    audio.dataset.jobId = job.id;
    audio.src = job.audio_url;
    currentRef.current = job;
    setCurrent(job);
    setTime(0);
    setDuration(job.duration ?? 0);
    setLoading(true);
    safePlay(audio);
  }, [safePlay]);

  const step = useCallback(
    (delta: 1 | -1) => {
      const list = playlistRef.current;
      const cur = currentRef.current;
      if (!cur) return false;
      const i = list.findIndex((j) => j.id === cur.id);
      const target = i >= 0 ? list[i + delta] : undefined;
      if (!target) return false;
      load(target);
      return true;
    },
    [load],
  );

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "metadata";
    audioRef.current = audio;
    const sync = () => {
      setTime(audio.currentTime);
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    };
    audio.addEventListener("timeupdate", sync);
    audio.addEventListener("loadedmetadata", sync);
    audio.addEventListener("play", () => setPlaying(true));
    audio.addEventListener("waiting", () => setLoading(true));
    let probedSrc: string | null = null;
    audio.addEventListener("playing", () => {
      probedSrc = null; // phát được rồi: lần lỗi sau (cùng src) được hỏi lại lý do
      setLoading(false);
    });
    audio.addEventListener("canplay", () => setLoading(false));
    audio.addEventListener("error", () => {
      const src = audio.getAttribute("src");
      if (!src) return; // đóng trình phát: bỏ src nên cũng phát sinh lỗi
      setLoading(false);
      setPlaying(false);
      const fallback = "Thử lại sau ít phút, hoặc tải về rồi nghe.";
      const notify = (reason?: string) =>
        toastRef.current.push({
          tone: "error",
          title: "Không phát được bài này",
          text: reason ? `${reason} ${fallback}` : fallback,
        });
      if (!src.includes("/api/stream/") || probedSrc === src) return notify();
      // thẻ <audio> không cho đọc body lỗi: hỏi lại 1 byte để lấy lý do server trả về.
      // Chỉ hỏi một lần cho mỗi src (mỗi lần hỏi là một lượt yt-dlp trên Pi) và có thời hạn.
      probedSrc = src;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      fetch(src, { headers: { Range: "bytes=0-0" }, signal: ctl.signal })
        .then(async (r) => (r.ok ? undefined : (await r.json())?.detail?.message))
        .catch(() => undefined)
        .then((reason) => {
          clearTimeout(timer);
          // đã đổi bài hoặc đóng trình phát trong lúc chờ: không báo lỗi của bài cũ
          if (audio.getAttribute("src") !== src) return;
          const clean =
            typeof reason === "string" ? reason.replace(/https?:\/\/\S+/g, "…").slice(0, 160) : "";
          notify(clean || undefined);
        });
    });
    audio.addEventListener("pause", () => {
      setPlaying(false);
      setLoading(false); // tạm dừng khi đang đệm: không để spinner quay mãi
    });
    audio.addEventListener("ended", () => {
      setLoading(false);
      // tự chuyển bài như một trình nghe nhạc; hết danh sách thì dừng
      if (!step(1)) setPlaying(false);
    });
    return () => {
      audio.pause();
      audio.src = "";
    };
  }, []);

  const toggle = useCallback(
    (job: Track, list?: Track[]) => {
      const audio = audioRef.current;
      if (!audio || !job.audio_url) return;
      if (list) {
        const playable = list.filter((j) => j.audio_url);
        playlistRef.current = playable;
        setPlaylist(playable);
      } else if (!playlistRef.current.some((j) => j.id === job.id)) {
        playlistRef.current = [job];
        setPlaylist([job]);
      }
      if (audio.dataset.jobId === job.id) {
        if (audio.paused) safePlay(audio);
        else audio.pause();
        return;
      }
      load(job);
    },
    [load, safePlay],
  );

  const playFrom = useCallback(
    (job: Track, list: Track[]) => {
      if (!job.audio_url) return;
      const playable = list.filter((j) => j.audio_url);
      playlistRef.current = playable;
      setPlaylist(playable);
      load(job);
    },
    [load],
  );

  const prev = useCallback(() => {
    const audio = audioRef.current;
    // như các app nghe nhạc: đã nghe quá 3 giây thì về đầu bài trước, chưa thì lùi bài
    if (audio && audio.currentTime > 3) audio.currentTime = 0;
    else if (!step(-1) && audio) audio.currentTime = 0;
  }, [step]);

  const next = useCallback(() => {
    step(1);
  }, [step]);

  // Tên bài, kênh, ảnh bìa và nút điều khiển trên màn hình khóa / tai nghe
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    if (!current) {
      ms.metadata = null;
      return;
    }
    ms.metadata = new MediaMetadata({
      title: current.title ?? "Không có tiêu đề",
      artist: current.channel ?? "",
      artwork: current.thumbnail ? [{ src: current.thumbnail }] : [],
    });
  }, [current]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        /* trình duyệt không hỗ trợ action này */
      }
    };
    // sau khi đóng trình phát (không còn bài) thì bỏ qua, tránh play() trên thẻ audio không có nguồn
    set("play", () => {
      if (currentRef.current && audioRef.current) safePlay(audioRef.current);
    });
    set("pause", () => audioRef.current?.pause());
    set("nexttrack", hasNext ? next : null);
    set("previoustrack", prev);
    set("seekto", (d) => {
      if (audioRef.current && d.seekTime != null) audioRef.current.currentTime = d.seekTime;
    });
    return () => {
      (["play", "pause", "nexttrack", "previoustrack", "seekto"] as MediaSessionAction[]).forEach((a) =>
        set(a, null),
      );
    };
  }, [hasNext, next, prev, safePlay]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = current ? (playing ? "playing" : "paused") : "none";
  }, [current, playing]);

  const value = useMemo<PlayerApi>(
    () => ({
      current,
      playing,
      loading,
      time,
      duration,
      toggle,
      playFrom,
      next,
      prev,
      hasNext,
      hasPrev,
      pause: () => audioRef.current?.pause(),
      seek: (s) => {
        if (audioRef.current) audioRef.current.currentTime = s;
      },
      close: () => {
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
          audio.removeAttribute("src");
          delete audio.dataset.jobId;
        }
        currentRef.current = null;
        setLoading(false);
        setCurrent(null);
      },
    }),
    [current, playing, loading, time, duration, toggle, playFrom, next, prev, hasNext, hasPrev],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerApi {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer phải nằm trong PlayerProvider");
  return ctx;
}
