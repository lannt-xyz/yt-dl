import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeJob } from "../../test/factories";
import { type Call, mockApi, renderApp } from "../../test/utils";
import { HistorySection } from "../Sections";

const vid = (n: number) => `plVideo${String(n).padStart(4, "0")}`;
const item = (n: number) => ({
  video_id: vid(n),
  title: `Video ${n} trong danh sách`,
  channel: "Kênh",
  thumbnail: null,
  duration: 60 + n,
  url: `https://www.youtube.com/watch?v=${vid(n)}`,
});
const PLAYLIST = "https://www.youtube.com/playlist?list=PLabcdefghijk";

function setup(
  jobs = [] as ReturnType<typeof makeJob>[],
  link: { kind: string; title: string | null; limit: number | null; items: ReturnType<typeof item>[] } = {
    kind: "playlist",
    title: "Nhạc thiền",
    limit: 100,
    items: [item(1), item(2), item(3)],
  },
  extra?: (c: Call) => { status?: number; body?: unknown } | undefined,
) {
  const api = mockApi(jobs, (c) => {
    if (c.url.startsWith("/api/resolve")) return { body: link };
    return extra?.(c);
  });
  renderApp(<HistorySection />);
  return api;
}

const box = () => screen.getByRole("searchbox", { name: "Tìm kiếm" });
const resolveCalls = (calls: Call[]) => calls.filter((c) => c.url.startsWith("/api/resolve"));

function mockClipboard(readText: () => Promise<string>) {
  Object.defineProperty(navigator, "clipboard", { value: { readText }, configurable: true });
}

afterEach(() => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

describe("nút Dán", () => {
  it("ô trống: có nút Dán, bấm sẽ điền link từ clipboard và đọc link ngay", async () => {
    mockClipboard(() => Promise.resolve(`  ${PLAYLIST}\n`));
    const { calls } = setup();
    await userEvent.click(await screen.findByRole("button", { name: "Dán từ clipboard" }));
    expect(box()).toHaveValue(PLAYLIST);
    const region = await screen.findByRole("region", { name: "Trên YouTube" });
    expect(await within(region).findAllByRole("article")).toHaveLength(3);
    expect(resolveCalls(calls)[0].url).toBe(`/api/resolve?url=${encodeURIComponent(PLAYLIST)}`);
    // có chữ trong ô thì đổi thành nút Xóa
    expect(screen.queryByRole("button", { name: "Dán từ clipboard" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Xóa tìm kiếm" })).toBeInTheDocument();
  });

  it("clipboard trống hoặc bị từ chối: báo bằng toast, ô vẫn trống", async () => {
    mockClipboard(() => Promise.resolve("   "));
    setup();
    await userEvent.click(await screen.findByRole("button", { name: "Dán từ clipboard" }));
    expect(await screen.findByText("Clipboard đang trống")).toBeInTheDocument();
    mockClipboard(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    await userEvent.click(screen.getByRole("button", { name: "Dán từ clipboard" }));
    expect(await screen.findByText("Không đọc được clipboard")).toBeInTheDocument();
    expect(box()).toHaveValue("");
  });

  it("trình duyệt không có Clipboard API: ẩn nút Dán", async () => {
    setup();
    await screen.findByRole("searchbox", { name: "Tìm kiếm" });
    expect(screen.queryByRole("button", { name: "Dán từ clipboard" })).not.toBeInTheDocument();
  });
});

describe("dán link YouTube", () => {
  it("link video: một thẻ trong nhóm Trên YouTube, không gọi tìm từ khóa", async () => {
    const { calls } = setup([], { kind: "video", title: null, limit: null, items: [item(1)] });
    await userEvent.click(box());
    await userEvent.paste("https://youtu.be/plVideo0001?si=abc");
    const yt = await screen.findByRole("region", { name: "Trên YouTube" });
    expect(await within(yt).findAllByRole("article")).toHaveLength(1);
    expect(within(yt).queryByRole("button", { name: /Tải tất cả/ })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/search"))).toBe(false);
  });

  it("link nằm trong cả câu chia sẻ vẫn được nhận", async () => {
    const { calls } = setup([], { kind: "video", title: null, limit: null, items: [item(1)] });
    await userEvent.click(box());
    await userEvent.paste("Nghe bài này nè https://youtu.be/plVideo0001");
    await screen.findByRole("region", { name: "Trên YouTube" });
    await waitFor(() => expect(resolveCalls(calls)).toHaveLength(1));
    expect(resolveCalls(calls)[0].url).toBe(`/api/resolve?url=${encodeURIComponent("https://youtu.be/plVideo0001")}`);
  });

  it("playlist: tiêu đề, nút Tải tất cả (n) chỉ tính video chưa tải/đang tải, gửi từng video", async () => {
    const have = makeJob({ title: "Đã có", video_id: vid(1) });
    const running = makeJob({
      title: "Đang tải",
      video_id: vid(2),
      status: "downloading",
      has_file: false,
      audio_url: null,
    });
    const created = makeJob({ status: "queued", has_file: false, audio_url: null, video_id: vid(3) });
    const { calls } = setup([have, running], undefined, (c) =>
      c.url === "/api/jobs" && c.method === "POST" ? { status: 201, body: created } : undefined,
    );
    await userEvent.click(box());
    await userEvent.paste(PLAYLIST);
    const region = await screen.findByRole("region", { name: "Trên YouTube" });
    expect(await within(region).findByText("Nhạc thiền")).toBeInTheDocument();
    expect(within(region).getByRole("heading", { name: /Danh sách phát/ })).toBeInTheDocument();
    // video 1 đã tải → sang nhóm thư viện; video 2 đang tải; chỉ còn video 3 để tải
    const button = await within(region).findByRole("button", { name: "Tải tất cả (1)" });
    const library = screen.getByRole("region", { name: "Trong thư viện" });
    expect(within(library).getByText("Đã có")).toBeInTheDocument();
    await userEvent.click(button);
    await waitFor(() => {
      const posts = calls.filter((c) => c.url === "/api/jobs" && c.method === "POST");
      expect(posts.map((p) => (p.body as { url: string }).url)).toEqual([item(3).url]);
    });
    expect(await screen.findByText("Đã thêm 1 bài vào hàng đợi")).toBeInTheDocument();
  });

  it("Tải tất cả gặp lỗi thì dừng, không gửi tiếp các bài còn lại", async () => {
    const { calls } = setup([], undefined, (c) =>
      c.url === "/api/jobs" && c.method === "POST"
        ? { status: 500, body: { detail: { code: "boom", message: "Máy chủ lỗi" } } }
        : undefined,
    );
    await userEvent.click(box());
    await userEvent.paste(PLAYLIST);
    const region = await screen.findByRole("region", { name: "Trên YouTube" });
    await userEvent.click(await within(region).findByRole("button", { name: "Tải tất cả (3)" }));
    expect(await screen.findByText("Không có bài nào được thêm")).toBeInTheDocument();
    expect(screen.getByText("3 bài không thêm được.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/jobs" && c.method === "POST")).toHaveLength(1);
  });

  it("thư viện chỉ hiện video thuộc link, không hiện bài khác", async () => {
    const inList = makeJob({ title: "Bài trong danh sách", video_id: vid(1) });
    const other = makeJob({ title: "Bài không liên quan", video_id: "otherVid001" });
    setup([inList, other]);
    await userEvent.click(box());
    await userEvent.paste(PLAYLIST);
    const library = await screen.findByRole("region", { name: "Trong thư viện" });
    await waitFor(() => expect(within(library).getByText("Bài trong danh sách")).toBeInTheDocument());
    expect(within(library).queryByText("Bài không liên quan")).not.toBeInTheDocument();
  });

  it("danh sách đầy giới hạn: nhắc chỉ hiện các video đầu", async () => {
    setup([], { kind: "playlist", title: "Dài", limit: 2, items: [item(1), item(2)] });
    await userEvent.click(box());
    await userEvent.paste(PLAYLIST);
    expect(await screen.findByText("Chỉ hiện 2 video đầu tiên của danh sách.")).toBeInTheDocument();
  });

  it("link không đọc được (kênh, link riêng tư): báo lỗi của server và cho Thử lại", async () => {
    let fail = true;
    mockApi([], (c) =>
      c.url.startsWith("/api/resolve")
        ? fail
          ? { status: 422, body: { detail: { code: "invalid_url", message: "Không tìm thấy video trong URL" } } }
          : { body: { kind: "video", title: null, limit: null, items: [item(1)] } }
        : undefined,
    );
    renderApp(<HistorySection />);
    await userEvent.click(await screen.findByRole("searchbox", { name: "Tìm kiếm" }));
    await userEvent.paste("https://www.youtube.com/@kenh");
    expect(await screen.findByRole("alert")).toHaveTextContent("Không tìm thấy video trong URL");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    expect(await screen.findAllByRole("article")).toHaveLength(1);
  });

  it("link chỉ gồm video đã có trong thư viện: nói rõ thay vì để trống", async () => {
    const have = makeJob({ title: "Đã có", video_id: vid(1) });
    setup([have], { kind: "video", title: null, limit: null, items: [item(1)] });
    await userEvent.click(box());
    await userEvent.paste("https://youtu.be/plVideo0001");
    expect(await screen.findByText("Mọi kết quả đều đã có trong thư viện.")).toBeInTheDocument();
  });

  it("playlist rỗng: báo link không có video nghe được", async () => {
    setup([], { kind: "playlist", title: "Rỗng", limit: 100, items: [] });
    await userEvent.click(box());
    await userEvent.paste(PLAYLIST);
    expect(await screen.findByText("Link này không có video nào nghe được.")).toBeInTheDocument();
  });
});
