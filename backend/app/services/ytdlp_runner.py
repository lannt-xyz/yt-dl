"""Chạy BÊN TRONG venv của yt-dlp (python của venv đó), không phụ thuộc gói ``app``.

Giao thức: ``python ytdlp_runner.py '<json yêu cầu>'`` → in mỗi sự kiện một dòng JSON ra stdout:
  {"type":"version","version":"..."}
  {"type":"info","video_id","title","channel","thumbnail","duration"}
  {"type":"results","items":[{"video_id","title","channel","thumbnail","duration"}, ...]}
  {"type":"stream","url","headers","ext","filesize"}
  {"type":"progress","stage":"downloading|converting","percent":0..100}
  {"type":"done","path":"..."}
  {"type":"error","message":"..."}        (kèm exit code 1)
Mọi thứ khác yt-dlp in ra đều bị chặn để stdout chỉ chứa các dòng JSON này.
"""

from __future__ import annotations

import json
import re
import shutil
import sys
from collections.abc import Callable
from typing import Any

Emit = Callable[[dict[str, Any]], None]


class _Quiet:
    """Logger của yt-dlp nuốt hết đầu ra."""

    def debug(self, msg: str) -> None: ...
    def info(self, msg: str) -> None: ...
    def warning(self, msg: str) -> None: ...
    def error(self, msg: str) -> None: ...


def _base_opts(ffmpeg_location: str | None) -> dict[str, Any]:
    opts: dict[str, Any] = {
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "logger": _Quiet(),
        "socket_timeout": 30,
        "retries": 3,
    }
    if ffmpeg_location:
        opts["ffmpeg_location"] = ffmpeg_location
    # yt-dlp mặc định chỉ dùng Deno giải challenge JS của YouTube; máy chỉ có Node thì bật Node.
    if not shutil.which("deno") and shutil.which("node"):
        opts["js_runtimes"] = {"node": {}}
    return opts


def run_version(emit: Emit) -> None:
    import yt_dlp.version

    emit({"type": "version", "version": yt_dlp.version.__version__})


def run_info(req: dict[str, Any], emit: Emit) -> None:
    import yt_dlp

    with yt_dlp.YoutubeDL({**_base_opts(req.get("ffmpeg")), "skip_download": True}) as ydl:
        info = ydl.extract_info(req["url"], download=False)
    if not info:
        raise RuntimeError("Video unavailable: không lấy được thông tin")
    emit(
        {
            "type": "info",
            "video_id": info.get("id") or "",
            "title": info.get("title") or "Không có tiêu đề",
            "channel": info.get("channel") or info.get("uploader"),
            "thumbnail": info.get("thumbnail"),
            "duration": float(info["duration"]) if info.get("duration") else None,
        }
    )


_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def _flat_item(entry: dict[str, Any], vid: str) -> dict[str, Any]:
    thumbs = [t.get("url") for t in entry.get("thumbnails") or [] if t.get("url")]
    return {
        "video_id": vid,
        "title": entry.get("title") or "Không có tiêu đề",
        "channel": entry.get("channel") or entry.get("uploader"),
        "thumbnail": entry.get("thumbnail")
        or (thumbs[-1] if thumbs else f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg"),
        "duration": float(entry["duration"]) if entry.get("duration") else None,
    }


_UNPLAYABLE_TITLES = {"[private video]", "[deleted video]"}
_PLAYLIST_ID = re.compile(r"^[A-Za-z0-9_-]{10,80}$")


def run_resolve(req: dict[str, Any], emit: Emit) -> None:
    """Đọc link YouTube dán vào: một video (đủ metadata) hoặc các video trong danh sách phát."""
    import yt_dlp

    kind, ident = req.get("kind"), str(req.get("id") or "")
    limit = max(1, min(int(req.get("limit", 100)), 200))
    if kind == "video" and _VIDEO_ID.fullmatch(ident):
        opts = {**_base_opts(req.get("ffmpeg")), "skip_download": True}
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={ident}", download=False)
        if not info:
            raise RuntimeError("Video unavailable: không lấy được thông tin")
        emit({"type": "resolved", "title": None, "items": [_flat_item(info, ident)]})
        return
    if kind == "playlist" and _PLAYLIST_ID.fullmatch(ident):
        opts = {
            **_base_opts(req.get("ffmpeg")),
            "noplaylist": False,
            "skip_download": True,
            "extract_flat": "in_playlist",
            "playlistend": limit,
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(
                f"https://www.youtube.com/playlist?list={ident}", download=False
            )
        items = []
        for entry in (info or {}).get("entries") or []:
            vid = (entry or {}).get("id") or ""
            title = str(entry.get("title") or "") if entry else ""
            if _VIDEO_ID.fullmatch(vid) and title.lower() not in _UNPLAYABLE_TITLES:
                items.append(_flat_item(entry, vid))
        emit({"type": "resolved", "title": (info or {}).get("title"), "items": items[:limit]})
        return
    raise ValueError("Link YouTube không hợp lệ")


def run_search(req: dict[str, Any], emit: Emit) -> None:
    """Tìm video trên YouTube (``ytsearchN:``), chỉ lấy metadata nhanh của từng kết quả."""
    import yt_dlp

    limit = max(1, min(int(req.get("limit", 8)), 25))
    opts = {
        **_base_opts(req.get("ffmpeg")),
        "noplaylist": False,
        "skip_download": True,
        "extract_flat": "in_playlist",
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{limit}:{req['query']}", download=False)
    items: list[dict[str, Any]] = []
    for entry in (info or {}).get("entries") or []:
        vid = (entry or {}).get("id") or ""
        if not _VIDEO_ID.fullmatch(vid):  # bỏ kênh / danh sách phát lẫn trong kết quả
            continue
        items.append(_flat_item(entry, vid))
    emit({"type": "results", "items": items})


def run_stream(req: dict[str, Any], emit: Emit) -> None:
    """Lấy địa chỉ audio trực tiếp (m4a nếu có, vì iOS/Safari phát được) để server chuyển tiếp."""
    import yt_dlp

    opts = {
        **_base_opts(req.get("ffmpeg")),
        "skip_download": True,
        "format": "bestaudio[ext=m4a]/bestaudio/best",
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(req["url"], download=False)
    if not info:
        raise RuntimeError("Video unavailable: không lấy được thông tin")
    fmt = info if info.get("url") else ((info.get("requested_formats") or [{}])[0])
    if not fmt.get("url"):
        raise RuntimeError("Requested format is not available")
    if fmt.get("protocol") not in (
        None,
        "https",
        "http",
    ):  # m3u8/dash không chuyển tiếp theo Range được
        raise RuntimeError(
            f"Unsupported URL: định dạng {fmt.get('protocol')} không phát trực tiếp được"
        )
    emit(
        {
            "type": "stream",
            "url": fmt["url"],
            "headers": fmt.get("http_headers") or info.get("http_headers") or {},
            "ext": fmt.get("ext") or "m4a",
            "filesize": fmt.get("filesize") or fmt.get("filesize_approx"),
        }
    )


def run_download(req: dict[str, Any], emit: Emit) -> None:
    import yt_dlp

    out_base = req["out_base"]

    def progress_hook(d: dict[str, Any]) -> None:
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            if total:
                pct = min(99.0, d["downloaded_bytes"] / total * 100)
                emit({"type": "progress", "stage": "downloading", "percent": pct})
        elif d.get("status") == "finished":
            emit({"type": "progress", "stage": "downloading", "percent": 100.0})

    def pp_hook(d: dict[str, Any]) -> None:
        if d.get("postprocessor") == "ExtractAudio":
            pct = 100.0 if d.get("status") == "finished" else 0.0
            emit({"type": "progress", "stage": "converting", "percent": pct})

    opts = {
        **_base_opts(req.get("ffmpeg")),
        "format": "bestaudio/best",
        "outtmpl": f"{out_base}.%(ext)s",
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": str(req.get("bitrate", 192)),
            }
        ],
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [pp_hook],
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        ydl.download([req["url"]])
    emit({"type": "done", "path": f"{out_base}.mp3"})


def main(argv: list[str]) -> int:
    def emit(event: dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    try:
        req = json.loads(argv[1])
        cmd = req["cmd"]
        if cmd == "version":
            run_version(emit)
        elif cmd == "info":
            run_info(req, emit)
        elif cmd == "download":
            run_download(req, emit)
        elif cmd == "resolve":
            run_resolve(req, emit)
        elif cmd == "search":
            run_search(req, emit)
        elif cmd == "stream":
            run_stream(req, emit)
        else:
            raise ValueError(f"Lệnh không hợp lệ: {cmd}")
    except Exception as exc:  # báo lỗi gọn cho tiến trình cha, không in traceback ra stdout
        emit({"type": "error", "message": str(exc)})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
