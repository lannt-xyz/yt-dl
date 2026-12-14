import { makeJob } from "../../test/factories";
import { MIN_ONLINE_QUERY, normalizeQuery, onlineTrack, searchLink, videoStates } from "../search";

describe("search helpers", () => {
  it("onlineTrack trỏ tới luồng /api/stream và có id riêng, không trùng id job", () => {
    const t = onlineTrack({
      video_id: "dQw4w9WgXcQ",
      title: "Bài",
      channel: "K",
      thumbnail: "t",
      duration: 10,
      url: "u",
    });
    expect(t).toEqual({
      id: "yt:dQw4w9WgXcQ",
      title: "Bài",
      channel: "K",
      thumbnail: "t",
      duration: 10,
      audio_url: "/api/stream/dQw4w9WgXcQ",
    });
  });

  it("normalizeQuery gọn khoảng trắng; ngưỡng tối thiểu là 2 ký tự", () => {
    expect(normalizeQuery("  da   doan \n")).toBe("da doan");
    expect(MIN_ONLINE_QUERY).toBe(2);
  });

  it("videoStates: đã tải thắng đang tải, bỏ qua bản cắt, job lỗi và job đã dọn file", () => {
    const done = makeJob({ video_id: "AAAAAAAAAAA", status: "done" });
    const downloadingSame = makeJob({ video_id: "AAAAAAAAAAA", status: "downloading", has_file: false });
    const downloading = makeJob({ video_id: "BBBBBBBBBBB", status: "queued", has_file: false, audio_url: null });
    const failed = makeJob({ video_id: "CCCCCCCCCCC", status: "failed", has_file: false });
    const cleaned = makeJob({ video_id: "DDDDDDDDDDD", status: "done", has_file: false, audio_url: null });
    const trim = makeJob({ video_id: "EEEEEEEEEEE", kind: "trim", status: "done" });
    const noId = makeJob({ video_id: null });
    const map = videoStates([downloadingSame, done, downloading, failed, cleaned, trim, noId]);
    expect(map.get("AAAAAAAAAAA")).toEqual({ kind: "downloaded", job: done });
    expect(map.get("BBBBBBBBBBB")).toEqual({ kind: "downloading", job: downloading });
    expect(map.has("CCCCCCCCCCC")).toBe(false);
    expect(map.has("DDDDDDDDDDD")).toBe(false);
    expect(map.has("EEEEEEEEEEE")).toBe(false);
    expect(map.size).toBe(2);
  });

  it("searchLink nhận link video/playlist (kể cả cả câu chia sẻ), từ khóa thường thì null", () => {
    expect(searchLink("https://youtu.be/dQw4w9WgXcQ")).toBe("https://youtu.be/dQw4w9WgXcQ");
    expect(searchLink("  https://www.youtube.com/playlist?list=PLabcdefghijk  ")).toBe(
      "https://www.youtube.com/playlist?list=PLabcdefghijk",
    );
    expect(searchLink("Xem bài này nhé https://youtu.be/dQw4w9WgXcQ?si=x")).toBe(
      "https://youtu.be/dQw4w9WgXcQ?si=x",
    );
    expect(searchLink("sơn tùng")).toBeNull();
    expect(searchLink("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(searchLink("")).toBeNull();
  });
});
