from __future__ import annotations

import threading
import time

import pytest
import requests
from fastapi.testclient import TestClient

from app.api import discover as discover_api
from app.services.discover import Discover, _TtlCache, is_allowed_media_url
from app.services.downloader import DownloadError, StreamSource
from tests.conftest import VIDEO_A, VIDEO_B, FakeDownloader, make_sine_mp3

GOOD = "https://rr1---sn-abc.googlevideo.com/videoplayback?id=1"


class FakeResp:
    def __init__(self, status=200, body=b"x" * 10, headers=None):
        self.status_code = status
        self.headers = headers or {}
        self._body = body
        self.closed = False

    def iter_content(self, size):
        for i in range(0, len(self._body), 4):
            yield self._body[i : i + 4]

    def close(self):
        self.closed = True


@pytest.fixture
def upstream(monkeypatch):
    """Thay requests.get: ghi lại các lần gọi, trả lần lượt các phản hồi đã xếp sẵn."""

    class Up:
        calls: list[tuple[str, dict]] = []
        queue: list = []

    Up.calls = []
    Up.queue = []

    def fake_get(url, headers=None, stream=None, timeout=None, allow_redirects=None):
        assert allow_redirects is False and stream is True and timeout
        Up.calls.append((url, dict(headers or {})))
        item = (
            Up.queue.pop(0)
            if Up.queue
            else FakeResp(206, headers={"Content-Range": "bytes 0-9/10"})
        )
        if isinstance(item, Exception):
            raise item
        return item

    monkeypatch.setattr(discover_api.requests, "get", fake_get)
    return Up


# ---------- tìm kiếm ----------
def test_search_returns_items_with_url(client: TestClient, fake: FakeDownloader):
    r = client.get("/api/search", params={"q": "  sơn   tùng ", "limit": 2})
    assert r.status_code == 200
    items = r.json()["items"]
    assert [i["video_id"] for i in items] == [VIDEO_A, "9bZkp7q19f0"]
    assert items[0]["title"] == "sơn tùng A"  # khoảng trắng thừa được gọn lại
    assert items[0]["url"] == f"https://www.youtube.com/watch?v={VIDEO_A}"
    assert items[1]["channel"] is None and items[1]["duration"] is None
    assert fake.search_calls == [("sơn tùng", 2)]


def test_search_is_cached(client: TestClient, fake: FakeDownloader):
    for q in ("Hello", "hello ", "HELLO"):
        assert client.get("/api/search", params={"q": q}).status_code == 200
    assert len(fake.search_calls) == 1
    client.get("/api/search", params={"q": "hello", "limit": 3})
    assert len(fake.search_calls) == 2  # khác limit thì tìm lại


@pytest.mark.parametrize("params", [{}, {"q": "a"}, {"q": " a "}, {"q": "x" * 201},
                                    {"q": "ok", "limit": 0}, {"q": "ok", "limit": 21}])  # fmt: skip
def test_search_validation(client: TestClient, params):
    r = client.get("/api/search", params=params)
    assert r.status_code == 422
    assert r.json()["detail"]["code"] == "validation_error"


def test_search_error_maps_to_502_and_is_not_cached(client: TestClient, fake: FakeDownloader):
    fake.fail_with = DownloadError("network", "Lỗi mạng khi kết nối YouTube.")
    r = client.get("/api/search", params={"q": "abc"})
    assert r.status_code == 502
    assert r.json()["detail"] == {"code": "network", "message": "Lỗi mạng khi kết nối YouTube."}
    fake.fail_with = None
    assert client.get("/api/search", params={"q": "abc"}).status_code == 200


# ---------- stream ----------
def test_stream_rejects_bad_ids(client: TestClient):
    for bad in ("short", "has space!!", "a" * 12, "%2e%2e%2f%2e%2e%2fx"):
        r = client.get(f"/api/stream/{bad}")
        assert r.status_code in (404, 422)


def test_stream_proxies_range_and_headers(client: TestClient, fake: FakeDownloader, upstream):
    upstream.queue = [
        FakeResp(
            206,
            b"0123456789",
            {
                "Content-Type": "audio/mp4",
                "Content-Length": "10",
                "Content-Range": "bytes 5-14/100",
            },
        )  # fmt: skip
    ]
    r = client.get(f"/api/stream/{VIDEO_A}", headers={"Range": "bytes=5-14"})
    assert r.status_code == 206 and r.content == b"0123456789"
    assert r.headers["content-range"] == "bytes 5-14/100"
    assert r.headers["content-length"] == "10" and r.headers["accept-ranges"] == "bytes"
    assert r.headers["content-type"] == "audio/mp4" and r.headers["cache-control"] == "no-store"
    url, sent = upstream.calls[0]
    assert url == fake.source.url
    assert sent["Range"] == "bytes=5-14" and sent["User-Agent"] == "UA-test"


def test_stream_without_range_asks_from_start_and_ignores_bad_range(client, upstream):
    upstream.queue = [FakeResp(200, headers={"Content-Type": "application/octet-stream"})]
    r = client.get(f"/api/stream/{VIDEO_A}", headers={"Range": "bytes=0-1,5-6"})
    assert r.status_code == 200
    assert upstream.calls[0][1]["Range"] == "bytes=0-"
    assert r.headers["content-type"].startswith("audio/mp4")  # suy từ đuôi m4a


def test_stream_does_not_forward_host_or_client_range_header_names(client, fake, upstream):
    fake.source = StreamSource(
        GOOD, {"Host": "evil", "range": "bytes=9-", "Accept-Encoding": "gzip", "X": "1"}, "webm"
    )
    client.get(f"/api/stream/{VIDEO_A}")
    sent = upstream.calls[0][1]
    assert "Host" not in sent and sent["Range"] == "bytes=0-" and sent["X"] == "1"
    assert sent["Accept-Encoding"] == "identity"  # không nhận bản nén: Content-Length phải khớp


def test_stream_closes_upstream_connection(client, upstream):
    resp = FakeResp(206, b"0123456789", {"Content-Range": "bytes 0-9/10"})
    upstream.queue = [resp]
    assert client.get(f"/api/stream/{VIDEO_A}").content == b"0123456789"
    assert resp.closed


def test_stream_retries_once_with_fresh_url_when_expired(client, fake, upstream):
    upstream.queue = [FakeResp(403), FakeResp(206, b"ok", {"Content-Range": "bytes 0-1/2"})]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 206 and r.content == b"ok"
    assert len(fake.stream_calls) == 2 and len(upstream.calls) == 2


def test_stream_gives_up_after_second_expiry(client, fake, upstream):
    upstream.queue = [FakeResp(410), FakeResp(410)]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and r.json()["detail"]["code"] == "bad_stream"
    assert len(upstream.calls) == 2


def test_stream_416_and_other_upstream_errors(client, upstream):
    upstream.queue = [FakeResp(416)]
    r = client.get(f"/api/stream/{VIDEO_A}", headers={"Range": "bytes=999-"})
    assert r.status_code == 416 and r.json()["detail"]["code"] == "range_not_satisfiable"
    upstream.queue = [FakeResp(500)]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and "500" in r.json()["detail"]["message"]


def test_stream_network_error(client, upstream):
    upstream.queue = [requests.ConnectionError("boom")]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and r.json()["detail"]["code"] == "network"


def test_stream_follows_allowed_redirect_only(client, upstream):
    upstream.queue = [
        FakeResp(302, headers={"Location": "https://rr2.googlevideo.com/next"}),
        FakeResp(206, b"ok", {"Content-Range": "bytes 0-1/2"}),
    ]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 206
    assert upstream.calls[1][0] == "https://rr2.googlevideo.com/next"

    upstream.calls.clear()
    redirect = FakeResp(302, headers={"Location": "http://169.254.169.254/latest"})
    upstream.queue = [redirect]
    r = client.get("/api/stream/9bZkp7q19f0")
    assert r.status_code == 502 and r.json()["detail"]["code"] == "bad_stream"
    assert redirect.closed and len(upstream.calls) == 1  # không gọi tới địa chỉ lạ


def test_stream_stops_after_too_many_redirects(client, upstream):
    upstream.queue = [FakeResp(302, headers={"Location": GOOD}) for _ in range(5)]
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and len(upstream.calls) == discover_api.MAX_REDIRECTS + 1


def test_stream_rejects_non_google_source(client, fake, upstream):
    fake.source = StreamSource("https://evil.example.com/a.m4a", {}, "m4a")
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and r.json()["detail"]["code"] == "bad_stream"
    assert not upstream.calls


def test_stream_downloader_error(client, fake):
    fake.fail_with = DownloadError("unavailable", "Video không còn khả dụng.")
    r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502 and r.json()["detail"]["code"] == "unavailable"


def test_stream_local_file_supports_range(client, fake, tmp_path):
    path = tmp_path / "x.mp3"
    make_sine_mp3(path, 1)
    fake.source = StreamSource(None, {}, "mp3", local_path=path)
    r = client.get(f"/api/stream/{VIDEO_A}", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100
    assert r.headers["content-type"] == "audio/mpeg"


# ---------- dịch vụ ----------
def test_allowed_media_urls():
    assert is_allowed_media_url(GOOD)
    assert is_allowed_media_url("https://googlevideo.com/x")
    assert is_allowed_media_url("https://a.googlevideo.com:443/x")
    assert is_allowed_media_url(
        "https://a.googlevideo.com/x?e=a@b&s=%40"
    )  # @ ở query thì không sao
    for bad in ("http://rr1.googlevideo.com/x", "https://evilgooglevideo.com/x",
                "https://googlevideo.com.evil.io/x", "https://youtube.com/x", "file:///etc/passwd",
                "https://rr1.googlevideo.com@evil.io/x", "",
                # bộ phân tích URL của urlsplit và urllib3 hiểu khác nhau → phải bị từ chối
                "https://evil.com\\@a.googlevideo.com/x", "https://a.googlevideo.com\\@evil.com/x",
                "https://a.googlevideo.com\\x", "https://user@a.googlevideo.com/x",
                "https://a.googlevideo.com:8443/x", "https://a.googlevideo.com:99999999/x",
                "https://a.googlevideo.com/x y", "https://a.googlevideo.com/\n", "https://a.googlevideo.com/x\x00",
                "https://a;.googlevideo.com/x", "https://a_b.googlevideo.com/x",
                "https:///a.googlevideo.com/x", "//a.googlevideo.com/x"):  # fmt: skip
        assert not is_allowed_media_url(bad), bad


def test_ttl_cache_expiry_and_eviction():
    now = [0.0]
    cache: _TtlCache[int] = _TtlCache(10, max_entries=2, clock=lambda: now[0])
    n = [0]

    def make() -> int:
        n[0] += 1
        return n[0]

    assert cache.get_or_create("a", make) == 1 and cache.get_or_create("a", make) == 1
    now[0] = 11
    assert cache.get_or_create("a", make) == 2  # hết hạn
    cache.get_or_create("b", make)
    cache.get_or_create("c", make)  # đẩy "a" ra (tối đa 2 mục)
    assert cache.get_or_create("a", make) == 5
    cache.invalidate("a")
    assert cache.get_or_create("a", make) == 6


def test_ttl_cache_late_arrival_does_not_rerun_factory():
    """Luồng đến ngay sau khi luồng đầu xong phải thấy kết quả đã cache, không chạy lại factory."""
    cache: _TtlCache[int] = _TtlCache(10)
    calls = [0]
    started, release = threading.Event(), threading.Event()

    def slow() -> int:
        calls[0] += 1
        started.set()
        release.wait(2)
        return 42

    first = threading.Thread(target=lambda: cache.get_or_create("k", slow))
    first.start()
    started.wait(2)
    waiter: list[int] = []
    second = threading.Thread(target=lambda: waiter.append(cache.get_or_create("k", slow)))
    second.start()
    time.sleep(0.05)
    release.set()
    first.join(2)
    second.join(2)
    assert waiter == [42] and calls[0] == 1
    assert cache.get_or_create("k", slow) == 42 and calls[0] == 1


def test_ttl_cache_does_not_cache_failures():
    cache: _TtlCache[int] = _TtlCache(10)
    calls = [0]

    def boom() -> int:
        calls[0] += 1
        raise RuntimeError("x")

    for _ in range(2):
        with pytest.raises(RuntimeError):
            cache.get_or_create("k", boom)
    assert calls[0] == 2
    assert cache.get_or_create("k", lambda: 7) == 7


def test_concurrent_requests_share_one_lookup():
    fake = FakeDownloader()
    gate = threading.Event()
    original = fake.stream_source

    def slow(video_id):
        gate.wait(2)
        return original(video_id)

    fake.stream_source = slow
    svc = Discover(fake)
    results: list[StreamSource] = []
    threads = [
        threading.Thread(target=lambda: results.append(svc.source(VIDEO_A))) for _ in range(4)
    ]
    for t in threads:
        t.start()
    time.sleep(0.1)
    gate.set()
    for t in threads:
        t.join(3)
    assert len(results) == 4 and fake.stream_calls == [VIDEO_A]


def test_discover_limits_concurrent_ytdlp_runs():
    fake = FakeDownloader()
    running, peak, lock = [0], [0], threading.Lock()

    def slow_search(query, limit):
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        time.sleep(0.15)
        with lock:
            running[0] -= 1
        return []

    fake.search = slow_search
    svc = Discover(fake)
    threads = [threading.Thread(target=svc.search, args=(f"q{i}", 5)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(5)
    assert peak[0] <= 2


def test_stream_failure_is_logged(client, fake, caplog):
    """Lý do 502 phải có trong log máy chủ để dò lỗi (toast phía client chỉ nói chung chung)."""
    fake.fail_with = DownloadError("unknown", "Requested format is not available")
    with caplog.at_level("WARNING", logger="uvicorn.error"):
        r = client.get(f"/api/stream/{VIDEO_A}")
    assert r.status_code == 502
    assert "Requested format is not available" in caplog.text


def test_error_log_masks_urls_and_skips_client_errors(client, fake, caplog):
    fake.fail_with = DownloadError("unknown", "boom https://rr1.googlevideo.com/x?sig=SECRET end")
    with caplog.at_level("WARNING", logger="uvicorn.error"):
        client.get(f"/api/stream/{VIDEO_A}")
    assert "SECRET" not in caplog.text and "boom <url> end" in caplog.text
    caplog.clear()
    with caplog.at_level("WARNING", logger="uvicorn.error"):
        assert client.get("/api/stream/short").status_code == 422
    assert caplog.text == ""


# ---------- link dán vào ô tìm kiếm ----------
PLAYLIST_URL = "https://www.youtube.com/playlist?list=PLabcdefghijk"


def test_resolve_video_link(client: TestClient, fake: FakeDownloader):
    r = client.get("/api/resolve", params={"url": f"https://youtu.be/{VIDEO_A}?t=5"})
    body = r.json()
    assert r.status_code == 200 and body["kind"] == "video" and body["limit"] is None
    assert body["items"][0]["video_id"] == VIDEO_A
    assert body["items"][0]["url"] == f"https://www.youtube.com/watch?v={VIDEO_A}"
    assert fake.resolve_calls == [("video", VIDEO_A, discover_api.PLAYLIST_LIMIT)]


def test_resolve_watch_link_with_list_is_a_single_video(client: TestClient, fake: FakeDownloader):
    url = f"https://www.youtube.com/watch?v={VIDEO_A}&list=PLabcdefghijk"
    assert client.get("/api/resolve", params={"url": url}).json()["kind"] == "video"
    assert fake.resolve_calls[0][:2] == ("video", VIDEO_A)


def test_resolve_playlist_link_and_cache(client: TestClient, fake: FakeDownloader):
    r = client.get("/api/resolve", params={"url": PLAYLIST_URL})
    body = r.json()
    assert r.status_code == 200 and body["kind"] == "playlist" and body["title"] == "Danh sách A"
    assert body["limit"] == discover_api.PLAYLIST_LIMIT
    assert [i["video_id"] for i in body["items"]] == [VIDEO_A, VIDEO_B]
    assert body["items"][1]["channel"] is None
    client.get("/api/resolve", params={"url": PLAYLIST_URL})
    assert len(fake.resolve_calls) == 1  # lần hai lấy từ cache


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/@kenh",
        "https://www.youtube.com/playlist?list=short",
        "không phải link",
        "http://169.254.169.254/latest",
    ],
)
def test_resolve_rejects_non_video_non_playlist(client: TestClient, fake: FakeDownloader, url):
    r = client.get("/api/resolve", params={"url": url})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "invalid_url"
    assert fake.resolve_calls == []


def test_resolve_validation_and_errors(client: TestClient, fake: FakeDownloader):
    assert client.get("/api/resolve").status_code == 422
    assert client.get("/api/resolve", params={"url": "x" * 3000}).status_code == 422
    fake.fail_with = DownloadError("private", "Video riêng tư")
    r = client.get("/api/resolve", params={"url": PLAYLIST_URL})
    assert r.status_code == 502 and r.json()["detail"]["code"] == "private"
    fake.fail_with = None
    assert (
        client.get("/api/resolve", params={"url": PLAYLIST_URL}).status_code == 200
    )  # không cache lỗi
