from __future__ import annotations

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator, Iterator
from typing import Annotated, Any

import requests
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import iterate_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from starlette.background import BackgroundTask

from ..services.discover import Discover, is_allowed_media_url
from ..services.downloader import DownloadError, SearchItem, StreamSource
from ..utils.urls import InvalidUrlError, extract_playlist_id, extract_video_id

router = APIRouter(prefix="/api", tags=["discover"])
log = logging.getLogger("uvicorn.error")

VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")
MIME = {"m4a": "audio/mp4", "mp4": "audio/mp4", "webm": "audio/webm", "mp3": "audio/mpeg"}
CHUNK = 64 * 1024
MAX_REDIRECTS = 3
EXPIRED = {403, 404, 410}


def get_discover(request: Request) -> Discover:
    return request.app.state.discover


Svc = Annotated[Discover, Depends(get_discover)]


def _error(status: int, code: str, message: str) -> HTTPException:
    if status >= 500:  # lý do lỗi nằm trong body 502; ghi vào log để dò lỗi trên máy chủ
        log.warning("discover %s: %s", code, re.sub(r"https?://\S+", "<url>", message))
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _item_out(item: SearchItem) -> dict[str, Any]:
    return {
        "video_id": item.video_id,
        "title": item.title,
        "channel": item.channel,
        "thumbnail": item.thumbnail,
        "duration": item.duration,
        "url": f"https://www.youtube.com/watch?v={item.video_id}",
    }


@router.get("/search")
async def search_youtube(
    svc: Svc,
    q: Annotated[str, Query(min_length=2, max_length=200)],
    limit: Annotated[int, Query(ge=1, le=20)] = 8,
) -> dict[str, Any]:
    query = " ".join(q.split())
    if len(query) < 2:
        raise _error(422, "validation_error", "Từ khóa quá ngắn")
    try:
        items = await asyncio.to_thread(svc.search, query, limit)
    except DownloadError as exc:
        raise _error(502, exc.code, exc.message) from exc
    return {"items": [_item_out(i) for i in items]}


PLAYLIST_LIMIT = 100


@router.get("/resolve")
async def resolve_link(
    svc: Svc, url: Annotated[str, Query(min_length=5, max_length=2000)]
) -> dict[str, Any]:
    """Link YouTube dán vào ô tìm kiếm: một video hoặc cả danh sách phát, dạng kết quả tìm kiếm."""
    playlist_id = extract_playlist_id(url)
    try:
        kind, ident = ("playlist", playlist_id) if playlist_id else ("video", extract_video_id(url))
    except InvalidUrlError as exc:
        raise _error(422, "invalid_url", str(exc)) from exc
    try:
        link = await asyncio.to_thread(svc.resolve, kind, ident, PLAYLIST_LIMIT)
    except DownloadError as exc:
        raise _error(502, exc.code, exc.message) from exc
    except ValueError as exc:
        raise _error(502, "bad_link", "Không đọc được link YouTube này") from exc
    return {
        "kind": link.kind,
        "title": link.title,
        "limit": PLAYLIST_LIMIT if link.kind == "playlist" else None,
        "items": [_item_out(i) for i in link.items],
    }


def _parse_range(header: str | None) -> str | None:
    """Chỉ nhận một khoảng ``bytes=a-b`` hợp lệ; thứ khác bị bỏ qua (trả toàn bộ)."""
    if not header:
        return None
    m = RANGE.match(header.strip())
    if not m or (m.group(1) == "" and m.group(2) == ""):
        return None
    return header.strip()


def _open_upstream(src: StreamSource, range_header: str | None) -> requests.Response:
    """Mở kết nối tới máy chủ media, chỉ theo chuyển hướng tới máy chủ trong danh sách cho phép."""
    assert src.url is not None
    skip = {"range", "host", "accept-encoding"}
    headers = {k: v for k, v in src.headers.items() if k.lower() not in skip}
    headers["Accept-Encoding"] = "identity"  # Content-Length phải là độ dài byte thật của audio
    headers["Range"] = range_header or "bytes=0-"
    url = src.url
    for _ in range(MAX_REDIRECTS + 1):
        resp = requests.get(
            url, headers=headers, stream=True, timeout=(10, 30), allow_redirects=False
        )
        if resp.status_code in (301, 302, 303, 307, 308):
            target = resp.headers.get("Location", "")
            resp.close()
            if not is_allowed_media_url(target):
                raise _error(502, "bad_stream", "Luồng audio chuyển hướng tới địa chỉ không hợp lệ")
            url = target
            continue
        return resp
    raise _error(502, "bad_stream", "Luồng audio chuyển hướng quá nhiều lần")


def _body(resp: requests.Response) -> Iterator[bytes]:
    try:
        yield from resp.iter_content(CHUNK)
    finally:
        resp.close()


@router.get("/stream/{video_id}")
async def stream_audio(video_id: str, request: Request, svc: Svc) -> Any:
    if not VIDEO_ID.fullmatch(video_id):
        raise _error(422, "invalid_id", "ID video không hợp lệ")
    range_header = _parse_range(request.headers.get("range"))

    async def resolve() -> StreamSource:
        try:
            return await asyncio.to_thread(svc.source, video_id)
        except DownloadError as exc:
            raise _error(502, exc.code, exc.message) from exc
        except ValueError as exc:
            raise _error(502, "bad_stream", "Địa chỉ luồng không hợp lệ") from exc

    src = await resolve()
    if src.local_path is not None:  # chỉ có ở chế độ giả lập khi chạy E2E
        return FileResponse(src.local_path, media_type=MIME.get(src.ext, "audio/mpeg"))

    resp: requests.Response | None = None
    for attempt in range(2):
        try:
            resp = await asyncio.to_thread(_open_upstream, src, range_header)
        except requests.RequestException as exc:
            raise _error(502, "network", "Không kết nối được luồng audio YouTube") from exc
        if resp.status_code in EXPIRED and attempt == 0:
            resp.close()
            svc.forget_source(video_id)  # địa chỉ hết hạn → lấy địa chỉ mới một lần
            src = await resolve()
            continue
        break
    assert resp is not None
    if resp.status_code not in (200, 206):
        status = resp.status_code
        resp.close()
        if status == 416:
            raise _error(416, "range_not_satisfiable", "Khoảng byte không hợp lệ")
        raise _error(502, "bad_stream", f"YouTube trả về mã {status}")

    headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
    for name in ("Content-Length", "Content-Range"):
        if name in resp.headers:
            headers[name] = resp.headers[name]
    upstream_type = resp.headers.get("Content-Type", "")
    media_type = (
        upstream_type if upstream_type.startswith("audio/") else MIME.get(src.ext, "audio/mp4")
    )
    return StreamingResponse(
        _aiter(resp),
        status_code=resp.status_code,
        media_type=media_type,
        headers=headers,
        background=BackgroundTask(resp.close),  # đóng kết nối kể cả khi generator chưa kịp chạy
    )


async def _aiter(resp: requests.Response) -> AsyncIterator[bytes]:
    try:
        async for chunk in iterate_in_threadpool(_body(resp)):
            yield chunk
    finally:
        with contextlib.suppress(Exception):
            resp.close()
