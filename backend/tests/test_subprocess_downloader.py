import contextlib
import sys
import textwrap
import time

import pytest

from app.services.downloader import DownloadError, JobCancelledError, SubprocessDownloader
from app.services.ytdlp_manager import Runtime

FAKE_RUNNER = textwrap.dedent(
    """
    import json, pathlib, sys, time
    req = json.loads(sys.argv[1]); url = req.get("url", "")
    def emit(**e): print(json.dumps(e), flush=True)
    print("dòng rác không phải JSON")
    if req["cmd"] == "info":
        if "fail403" in url:
            emit(type="error", message="HTTP Error 403: Forbidden"); sys.exit(1)
        if "noinfo" in url:
            sys.exit(0)
        emit(type="info", video_id="abc", title="Tựa", channel="Kênh",
             thumbnail=None, duration=12.5)
    elif req["cmd"] == "search":
        if req["query"] == "fail":
            emit(type="error", message="HTTP Error 429: Too Many Requests"); sys.exit(1)
        full = dict(video_id="dQw4w9WgXcQ", title="A", channel="K", thumbnail="t", duration=9.0)
        bare = dict(video_id="9bZkp7q19f0", title=None, channel=None, thumbnail=None, duration=None)
        emit(type="results", items=[full, bare])
    elif req["cmd"] == "resolve":
        if req["id"] == "FAILFAILFAIL":
            emit(type="error", message="HTTP Error 429: Too Many Requests"); sys.exit(1)
        item = dict(video_id="dQw4w9WgXcQ", title="A", channel="K", thumbnail="t", duration=9.0)
        emit(type="resolved", title="Danh sách" if req["kind"] == "playlist" else None,
             items=[item, dict(video_id="9bZkp7q19f0")])
    elif req["cmd"] == "stream":
        if "noStream" in url:
            sys.exit(0)
        emit(type="stream", url="https://a.googlevideo.com/z", headers={"UA": 1},
             ext="m4a", filesize=77)
    elif req["cmd"] == "download":
        if "hang" in url:
            emit(type="progress", stage="downloading", percent=5); time.sleep(60)
        if "crash" in url:
            sys.stderr.write("boom boom"); sys.exit(3)
        if "nofile" in url:
            emit(type="done", path="x"); sys.exit(0)
        emit(type="progress", stage="downloading", percent=50)
        emit(type="progress", stage="converting", percent=100)
        pathlib.Path(req["out_base"] + ".mp3").write_bytes(b"x" * 10)
        emit(type="done", path=req["out_base"] + ".mp3")
    """
)


class StubManager:
    def __init__(self, runner):
        self.runner = runner
        self.active = 0

    def current(self):
        return Runtime("1.2.3", sys.executable, "bundled")

    @contextlib.contextmanager
    def use(self):
        self.active += 1
        try:
            yield self.current()
        finally:
            self.active -= 1


@pytest.fixture
def stub(tmp_path):
    runner = tmp_path / "fake_runner.py"
    runner.write_text(FAKE_RUNNER)
    return StubManager(runner)


@pytest.fixture
def dl(stub):
    return SubprocessDownloader(stub)


def test_version_comes_from_manager(dl):
    assert dl.version() == "1.2.3"


def test_fetch_info(dl):
    info = dl.fetch_info("https://x/ok")
    assert (info.video_id, info.title, info.channel, info.duration) == ("abc", "Tựa", "Kênh", 12.5)


def test_fetch_info_error_is_classified(dl):
    with pytest.raises(DownloadError) as exc:
        dl.fetch_info("https://x/fail403")
    assert exc.value.code == "needs_update"


def test_fetch_info_empty_output(dl):
    with pytest.raises(DownloadError):
        dl.fetch_info("https://x/noinfo")


def test_download_reports_progress_and_returns_file(dl, tmp_path):
    seen = []
    path = dl.download(
        "https://x/ok", tmp_path / "job1", 192, lambda *a: seen.append(a), lambda: False
    )
    assert path == tmp_path / "job1.mp3" and path.read_bytes() == b"x" * 10
    assert seen == [("downloading", 50.0), ("converting", 100.0)]


def test_download_nonzero_exit_uses_stderr(dl, tmp_path):
    with pytest.raises(DownloadError) as exc:
        dl.download("https://x/crash", tmp_path / "j", 192, lambda *a: None, lambda: False)
    assert "boom boom" in exc.value.message


def test_download_missing_output_file(dl, tmp_path):
    with pytest.raises(DownloadError) as exc:
        dl.download("https://x/nofile", tmp_path / "j", 192, lambda *a: None, lambda: False)
    assert exc.value.code == "ffmpeg"


def test_cancel_kills_process_quickly(dl, stub, tmp_path):
    started = time.monotonic()
    state = {"progress": False}

    def on_progress(stage, pct):
        state["progress"] = True

    with pytest.raises(JobCancelledError):
        dl.download("https://x/hang", tmp_path / "j", 192, on_progress, lambda: state["progress"])
    assert time.monotonic() - started < 10  # chứ không đợi 60s của tiến trình giả
    assert stub.active == 0


def test_timeout_kills_process(stub, tmp_path):
    dl = SubprocessDownloader(stub)
    dl.DOWNLOAD_TIMEOUT = 0.5
    started = time.monotonic()
    with pytest.raises(DownloadError) as exc:
        dl.download("https://x/hang", tmp_path / "j", 192, lambda *a: None, lambda: False)
    assert exc.value.code == "network" and time.monotonic() - started < 10


def test_runtime_is_held_during_job(stub, tmp_path):
    seen = []
    dl = SubprocessDownloader(stub)
    dl.download(
        "https://x/ok", tmp_path / "j", 192, lambda *a: seen.append(stub.active), lambda: False
    )
    assert seen and all(n == 1 for n in seen)
    assert stub.active == 0


def test_search_parses_results(stub):
    items = SubprocessDownloader(stub).search("q", 5)
    assert [i.video_id for i in items] == ["dQw4w9WgXcQ", "9bZkp7q19f0"]
    assert items[0].channel == "K" and items[0].duration == 9.0
    assert items[1].title == "Không có tiêu đề" and items[1].thumbnail is None


def test_search_error_is_classified(stub):
    with pytest.raises(DownloadError) as exc:
        SubprocessDownloader(stub).search("fail", 5)
    assert exc.value.code == "needs_update"


def test_stream_source_parses_event(stub):
    src = SubprocessDownloader(stub).stream_source("dQw4w9WgXcQ")
    assert src.url == "https://a.googlevideo.com/z" and src.ext == "m4a" and src.filesize == 77
    assert src.headers == {"UA": "1"}  # giá trị luôn là chuỗi


def test_stream_source_without_event_raises(stub):
    with pytest.raises(DownloadError) as exc:
        SubprocessDownloader(stub).stream_source("noStream0000")
    assert exc.value.code == "unavailable"


def test_resolve_parses_event_and_passes_request(stub):
    link = SubprocessDownloader(stub).resolve("playlist", "PLabcdefghij", 50)
    assert link.kind == "playlist" and link.title == "Danh sách"
    assert [i.video_id for i in link.items] == ["dQw4w9WgXcQ", "9bZkp7q19f0"]
    assert link.items[1].title == "Không có tiêu đề" and link.items[1].duration is None
    assert SubprocessDownloader(stub).resolve("video", "dQw4w9WgXcQ", 1).title is None


def test_resolve_error_is_classified(stub):
    with pytest.raises(DownloadError) as exc:
        SubprocessDownloader(stub).resolve("playlist", "FAILFAILFAIL", 5)
    assert exc.value.code == "needs_update"
