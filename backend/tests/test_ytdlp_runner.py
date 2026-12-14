import json

import pytest

from app.services import ytdlp_runner as runner


class FakeYDL:
    """Thay yt_dlp.YoutubeDL: ghi lại options, giả lập hook tiến trình."""

    opts: dict = {}
    info: dict | None = {
        "id": "abc",
        "title": "Tựa",
        "channel": "K",
        "thumbnail": "t",
        "duration": 12,
    }
    boom: Exception | None = None
    search_info: dict | None = None
    stream_info: dict | None = None
    playlist_info: dict | None = None

    def __init__(self, opts):
        FakeYDL.opts = opts

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def extract_info(self, url, download=False):
        if FakeYDL.boom:
            raise FakeYDL.boom
        FakeYDL.last_url = url
        if url.startswith("ytsearch"):
            return FakeYDL.search_info
        if "/playlist?" in url:
            return FakeYDL.playlist_info
        if FakeYDL.stream_info is not None:
            return FakeYDL.stream_info
        return FakeYDL.info

    def download(self, urls):
        if FakeYDL.boom:
            raise FakeYDL.boom
        hook = self.opts["progress_hooks"][0]
        hook({"status": "downloading", "downloaded_bytes": 50, "total_bytes": 100})
        hook({"status": "downloading", "downloaded_bytes": 10})  # không biết tổng → bỏ qua
        hook({"status": "finished"})
        pp = self.opts["postprocessor_hooks"][0]
        pp({"postprocessor": "ExtractAudio", "status": "started"})
        pp({"postprocessor": "ExtractAudio", "status": "finished"})
        pp({"postprocessor": "Other", "status": "started"})


@pytest.fixture(autouse=True)
def fake_ydl(monkeypatch):
    import yt_dlp

    FakeYDL.boom = None
    FakeYDL.search_info = None
    FakeYDL.stream_info = None
    FakeYDL.playlist_info = None
    FakeYDL.info = {"id": "abc", "title": "Tựa", "channel": "K", "thumbnail": "t", "duration": 12}
    monkeypatch.setattr(yt_dlp, "YoutubeDL", FakeYDL)


def test_download_options_and_progress_events(tmp_path):
    events = []
    runner.run_download(
        {"url": "u", "out_base": str(tmp_path / "x"), "bitrate": 256}, events.append
    )
    opts = FakeYDL.opts
    assert opts["noplaylist"] is True and opts["format"] == "bestaudio/best"
    assert opts["postprocessors"][0]["preferredcodec"] == "mp3"
    assert opts["postprocessors"][0]["preferredquality"] == "256"
    assert opts["outtmpl"] == f"{tmp_path / 'x'}.%(ext)s"
    progress = [(e["stage"], e["percent"]) for e in events if e["type"] == "progress"]
    assert progress == [
        ("downloading", 50.0), ("downloading", 100.0), ("converting", 0.0), ("converting", 100.0),
    ]  # fmt: skip
    assert events[-1] == {"type": "done", "path": f"{tmp_path / 'x'}.mp3"}


def test_info_event_fields():
    events = []
    runner.run_info({"url": "u"}, events.append)
    assert events == [
        {"type": "info", "video_id": "abc", "title": "Tựa", "channel": "K",
         "thumbnail": "t", "duration": 12.0}
    ]  # fmt: skip


def test_info_without_result_raises():
    FakeYDL.info = None
    with pytest.raises(RuntimeError):
        runner.run_info({"url": "u"}, lambda e: None)


def test_main_outputs_only_json_lines_and_error_exit_code(capsys, tmp_path):
    code = runner.main(["r", json.dumps({"cmd": "info", "url": "u"})])
    assert code == 0
    lines = capsys.readouterr().out.splitlines()
    assert json.loads(lines[0])["type"] == "info"

    FakeYDL.boom = RuntimeError("HTTP Error 403: Forbidden")
    code = runner.main(
        ["r", json.dumps({"cmd": "download", "url": "u", "out_base": str(tmp_path)})]
    )
    assert code == 1
    assert json.loads(capsys.readouterr().out.splitlines()[-1]) == {
        "type": "error", "message": "HTTP Error 403: Forbidden"
    }  # fmt: skip


def test_main_rejects_unknown_command_and_bad_json(capsys):
    assert runner.main(["r", json.dumps({"cmd": "nope"})]) == 1
    assert runner.main(["r", "not json"]) == 1
    out = capsys.readouterr().out.splitlines()
    assert all(json.loads(line)["type"] == "error" for line in out)


def test_version_command(capsys):
    assert runner.main(["r", json.dumps({"cmd": "version"})]) == 0
    event = json.loads(capsys.readouterr().out)
    assert event["type"] == "version" and event["version"].count(".") >= 2


def test_node_runtime_enabled_when_no_deno(monkeypatch):
    monkeypatch.setattr(runner.shutil, "which", lambda n: "/usr/bin/node" if n == "node" else None)
    assert runner._base_opts(None)["js_runtimes"] == {"node": {}}
    monkeypatch.setattr(runner.shutil, "which", lambda n: "/usr/bin/deno" if n == "deno" else None)
    assert "js_runtimes" not in runner._base_opts("/opt/ffmpeg")
    assert runner._base_opts("/opt/ffmpeg")["ffmpeg_location"] == "/opt/ffmpeg"


def test_search_builds_query_and_filters_entries():
    FakeYDL.search_info = {
        "entries": [
            {
                "id": "dQw4w9WgXcQ",
                "title": "Bài A",
                "channel": "K",
                "duration": 213,
                "thumbnails": [{"url": "small"}, {"url": "big"}],
            },
            {"id": "9bZkp7q19f0", "title": None, "uploader": "U", "thumbnail": "t"},
            {"id": "UCxxxxxxxxxxxxxxxxxxxxxx", "title": "Kênh, không phải video"},
            None,
            {"title": "không có id"},
        ]
    }
    events = []
    runner.run_search({"query": "sơn tùng", "limit": 99}, events.append)
    assert FakeYDL.last_url == "ytsearch25:sơn tùng"  # giới hạn tối đa 25
    assert FakeYDL.opts["extract_flat"] == "in_playlist" and FakeYDL.opts["skip_download"] is True
    items = events[0]["items"]
    assert [i["video_id"] for i in items] == ["dQw4w9WgXcQ", "9bZkp7q19f0"]
    assert items[0] == {"video_id": "dQw4w9WgXcQ", "title": "Bài A", "channel": "K",
                        "thumbnail": "big", "duration": 213.0}  # fmt: skip
    assert items[1]["title"] == "Không có tiêu đề" and items[1]["channel"] == "U"
    assert items[1]["thumbnail"] == "t" and items[1]["duration"] is None


def test_search_without_thumbnail_falls_back_to_ytimg():
    FakeYDL.search_info = {"entries": [{"id": "dQw4w9WgXcQ", "title": "x"}]}
    events = []
    runner.run_search({"query": "q", "limit": 0}, events.append)  # limit tối thiểu 1
    assert FakeYDL.last_url == "ytsearch1:q"
    assert events[0]["items"][0]["thumbnail"] == "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg"


def test_search_with_no_result_gives_empty_list():
    FakeYDL.search_info = None
    events = []
    runner.run_search({"query": "q"}, events.append)
    assert events == [{"type": "results", "items": []}]


def test_stream_prefers_m4a_and_returns_direct_url():
    FakeYDL.stream_info = {
        "url": "https://rr1.googlevideo.com/x", "ext": "m4a", "protocol": "https",
        "http_headers": {"User-Agent": "UA"}, "filesize": 1234,
    }  # fmt: skip
    events = []
    runner.run_stream({"url": "u"}, events.append)
    assert "m4a" in FakeYDL.opts["format"] and FakeYDL.opts["skip_download"] is True
    assert events == [
        {"type": "stream", "url": "https://rr1.googlevideo.com/x",
         "headers": {"User-Agent": "UA"}, "ext": "m4a", "filesize": 1234}
    ]  # fmt: skip


def test_stream_uses_requested_formats_and_rejects_manifests():
    FakeYDL.stream_info = {
        "requested_formats": [{"url": "https://a.googlevideo.com/y", "ext": "webm",
                               "filesize_approx": 99}],
        "http_headers": {"A": "b"},
    }  # fmt: skip
    events = []
    runner.run_stream({"url": "u"}, events.append)
    assert events[0]["ext"] == "webm" and events[0]["filesize"] == 99
    assert events[0]["headers"] == {"A": "b"}

    FakeYDL.stream_info = {"url": "https://x/m.m3u8", "protocol": "m3u8_native"}
    with pytest.raises(RuntimeError, match="(?i)unsupported url"):
        runner.run_stream({"url": "u"}, lambda e: None)
    FakeYDL.stream_info = {"title": "không có url"}
    with pytest.raises(RuntimeError, match="not available"):
        runner.run_stream({"url": "u"}, lambda e: None)


def test_main_dispatches_search_and_stream(capsys):
    FakeYDL.search_info = {"entries": []}
    assert runner.main(["r", json.dumps({"cmd": "search", "query": "q"})]) == 0
    assert json.loads(capsys.readouterr().out)["type"] == "results"
    FakeYDL.stream_info = {"url": "https://a.googlevideo.com/y"}
    assert runner.main(["r", json.dumps({"cmd": "stream", "url": "u"})]) == 0
    assert json.loads(capsys.readouterr().out)["type"] == "stream"


def test_resolve_video_uses_full_metadata_and_no_playlist():
    FakeYDL.info = {"id": "dQw4w9WgXcQ", "title": "Bài A", "channel": "K", "thumbnail": "t",
                    "duration": 213}  # fmt: skip
    events = []
    runner.run_resolve({"kind": "video", "id": "dQw4w9WgXcQ"}, events.append)
    assert FakeYDL.last_url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert FakeYDL.opts["noplaylist"] is True
    assert events == [{"type": "resolved", "title": None, "items": [
        {"video_id": "dQw4w9WgXcQ", "title": "Bài A", "channel": "K", "thumbnail": "t",
         "duration": 213.0}]}]  # fmt: skip


def test_resolve_playlist_skips_unplayable_and_caps_items():
    FakeYDL.playlist_info = {
        "title": "Danh sách",
        "entries": [
            {"id": "dQw4w9WgXcQ", "title": "Bài A", "duration": 10},
            {"id": "9bZkp7q19f0", "title": "[Private video]"},
            {"id": "kJQP7kiw5Fk", "title": "[Deleted video]"},
            {"id": "short", "title": "id sai"},
            None,
            {"id": "aaaaaaaaaaa", "title": "Bài B"},
            {"id": "bbbbbbbbbbb", "title": "Bài C"},
        ],
    }
    events = []
    runner.run_resolve({"kind": "playlist", "id": "PLabcdefghij", "limit": 2}, events.append)
    assert FakeYDL.last_url == "https://www.youtube.com/playlist?list=PLabcdefghij"
    assert FakeYDL.opts["extract_flat"] == "in_playlist" and FakeYDL.opts["playlistend"] == 2
    assert FakeYDL.opts["noplaylist"] is False
    assert events[0]["title"] == "Danh sách"
    assert [i["video_id"] for i in events[0]["items"]] == ["dQw4w9WgXcQ", "aaaaaaaaaaa"]


def test_resolve_limit_is_clamped_and_empty_results_are_ok():
    FakeYDL.playlist_info = None
    events = []
    runner.run_resolve({"kind": "playlist", "id": "PLabcdefghij", "limit": 9999}, events.append)
    assert FakeYDL.opts["playlistend"] == 200
    assert events == [{"type": "resolved", "title": None, "items": []}]


def test_resolve_rejects_bad_input_and_missing_video():
    with pytest.raises(ValueError):
        runner.run_resolve({"kind": "playlist", "id": "x/../y"}, lambda e: None)
    with pytest.raises(ValueError):
        runner.run_resolve({"kind": "video", "id": "short"}, lambda e: None)
    with pytest.raises(ValueError):
        runner.run_resolve({"kind": "channel", "id": "dQw4w9WgXcQ"}, lambda e: None)
    FakeYDL.info = None
    with pytest.raises(RuntimeError, match="unavailable"):
        runner.run_resolve({"kind": "video", "id": "dQw4w9WgXcQ"}, lambda e: None)


def test_main_dispatches_resolve(capsys):
    FakeYDL.playlist_info = {"title": "T", "entries": []}
    req = {"cmd": "resolve", "kind": "playlist", "id": "PLabcdefghij"}
    assert runner.main(["r", json.dumps(req)]) == 0
    assert json.loads(capsys.readouterr().out)["type"] == "resolved"


def test_resolve_rejects_trailing_newline_ids():
    with pytest.raises(ValueError):
        runner.run_resolve({"kind": "video", "id": "dQw4w9WgXcQ\n"}, lambda e: None)
    with pytest.raises(ValueError):
        runner.run_resolve({"kind": "playlist", "id": "PLabcdefghij\n"}, lambda e: None)
