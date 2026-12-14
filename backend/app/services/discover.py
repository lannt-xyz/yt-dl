"""Tìm video trên YouTube và lấy nguồn audio để phát trực tiếp (không lưu file).

Hai việc đều gọi yt-dlp (chạy vài giây trên Pi) nên có cache ngắn hạn, gộp các yêu cầu trùng nhau
và giới hạn số tiến trình chạy cùng lúc để không làm nghẽn hàng đợi tải.
"""

from __future__ import annotations

import re
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Generic, TypeVar
from urllib.parse import urlsplit

from urllib3.util import parse_url

from .downloader import Downloader, ResolvedLink, SearchItem, StreamSource

T = TypeVar("T")

SEARCH_TTL = 300.0
SOURCE_TTL = 1200.0  # địa chỉ googlevideo sống nhiều giờ; giữ ngắn để luôn còn hạn
MAX_ENTRIES = 64
MAX_CONCURRENT_YTDLP = 2

# Chỉ chuyển tiếp tới máy chủ media của Google, không bao giờ tới địa chỉ do bên ngoài chỉ định.
ALLOWED_HOST_SUFFIX = ".googlevideo.com"
# nhãn DNS chuẩn (chữ, số, gạch ngang) dưới googlevideo.com; loại host lạ như "a;.googlevideo.com"
_HOST_RE = re.compile(r"^(?:[a-z0-9-]+\.)*googlevideo\.com$")


def is_allowed_media_url(url: str) -> bool:
    """Chỉ https tới ``*.googlevideo.com`` (cổng 443), và hai bộ phân tích URL phải đồng ý về host.

    ``urlsplit`` (kiểm tra) và urllib3 (gửi request thật) xử lý dấu gạch ngược và ``@`` khác nhau,
    nên ``https://evil.com\\@a.googlevideo.com/`` có thể qua kiểm tra mà request lại tới evil.com.
    Vì vậy từ chối ngay mọi URL có ký tự gây nhập nhằng thay vì cố đoán.
    """
    if not url or "\\" in url or any(ord(c) <= 32 or ord(c) == 127 for c in url):
        return False
    authority = url.split("://", 1)[-1].split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if "@" in authority:
        return False
    try:
        parts = urlsplit(url)
        port = parts.port
        other = parse_url(url)
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or port not in (None, 443):
        return False
    if (other.host or "").lower() != host:
        return False
    return bool(_HOST_RE.match(host))


class _TtlCache(Generic[T]):
    """Cache TTL nhỏ; ``get_or_create`` gộp các lần tính trùng khóa (một luồng chạy ``factory``)."""

    def __init__(
        self,
        ttl: float,
        max_entries: int = MAX_ENTRIES,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._ttl = ttl
        self._max = max_entries
        self._clock = clock
        self._data: OrderedDict[object, tuple[float, T]] = OrderedDict()
        self._locks: dict[object, threading.Lock] = {}
        self._guard = threading.Lock()

    def _fresh(self, key: object) -> T | None:
        hit = self._data.get(key)
        if hit and hit[0] > self._clock():
            return hit[1]
        return None

    def invalidate(self, key: object) -> None:
        with self._guard:
            self._data.pop(key, None)

    def get_or_create(self, key: object, factory: Callable[[], T]) -> T:
        with self._guard:
            hit = self._fresh(key)
            if hit is not None:
                return hit
            lock = self._locks.setdefault(key, threading.Lock())
        with lock:
            with self._guard:
                hit = self._fresh(key)
            if hit is not None:
                return hit
            try:
                value = factory()
                with self._guard:
                    self._data[key] = (self._clock() + self._ttl, value)
                    self._data.move_to_end(key)
                    while len(self._data) > self._max:
                        self._data.popitem(last=False)
                return value
            finally:
                # chỉ bỏ khóa sau khi kết quả đã vào cache, để luồng đến sau không chạy lại factory
                with self._guard:
                    self._locks.pop(key, None)


class Discover:
    def __init__(self, downloader: Downloader, clock: Callable[[], float] = time.monotonic):
        self._dl = downloader
        self._slots = threading.BoundedSemaphore(MAX_CONCURRENT_YTDLP)
        self._searches: _TtlCache[list[SearchItem]] = _TtlCache(SEARCH_TTL, clock=clock)
        self._sources: _TtlCache[StreamSource] = _TtlCache(SOURCE_TTL, clock=clock)
        self._links: _TtlCache[ResolvedLink] = _TtlCache(SEARCH_TTL, clock=clock)

    def resolve(self, kind: str, ident: str, limit: int) -> ResolvedLink:
        def run() -> ResolvedLink:
            with self._slots:
                return self._dl.resolve(kind, ident, limit)

        return self._links.get_or_create((kind, ident, limit), run)

    def search(self, query: str, limit: int) -> list[SearchItem]:
        key = (" ".join(query.split()).casefold(), limit)

        def run() -> list[SearchItem]:
            with self._slots:
                return self._dl.search(query, limit)

        return self._searches.get_or_create(key, run)

    def source(self, video_id: str) -> StreamSource:
        def run() -> StreamSource:
            with self._slots:
                src = self._dl.stream_source(video_id)
            if src.url is not None and not is_allowed_media_url(src.url):
                raise ValueError("Địa chỉ luồng không hợp lệ")
            return src

        return self._sources.get_or_create(video_id, run)

    def forget_source(self, video_id: str) -> None:
        """Địa chỉ hết hạn (HTTP 403/404/410): bỏ khỏi cache để lần sau lấy địa chỉ mới."""
        self._sources.invalidate(video_id)
