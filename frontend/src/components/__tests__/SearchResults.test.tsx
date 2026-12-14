import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeJob } from "../../test/factories";
import { type Call, mockApi, renderApp } from "../../test/utils";
import { MiniPlayer } from "../MiniPlayer";
import { HistorySection } from "../Sections";

const online = (n: number) => ({
  video_id: `onlineVid${String(n).padStart(2, "0")}`,
  title: `Kết quả online ${n}`,
  channel: "Kênh YT",
  thumbnail: null,
  duration: 100 + n,
  url: `https://www.youtube.com/watch?v=onlineVid${String(n).padStart(2, "0")}`,
});

function setup(jobs = [makeJob({ title: "Đa Đoan đã tải", video_id: "AAAAAAAAAAA" })], extra?: (c: Call) => { status?: number; body?: unknown } | undefined) {
  const state = { items: [online(1), online(2)] as ReturnType<typeof online>[] };
  const api = mockApi(jobs, (c) => {
    if (c.url.startsWith("/api/search")) return { body: { items: state.items } };
    return extra?.(c);
  });
  renderApp(
    <>
      <HistorySection />
      <MiniPlayer />
    </>,
  );
  return { ...api, state };
}

const box = () => screen.getByRole("searchbox", { name: "Tìm kiếm" });
const searchCalls = (calls: Call[]) => calls.filter((c) => c.url.startsWith("/api/search"));

it("1 ký tự: chỉ lọc thư viện, không gọi YouTube", async () => {
  const { calls } = setup();
  await screen.findByRole("heading", { name: "Đa Đoan đã tải" });
  await userEvent.type(box(), "d");
  expect(screen.queryByRole("region", { name: "Trên YouTube" })).not.toBeInTheDocument();
  expect(searchCalls(calls)).toHaveLength(0);
});

it("từ 2 ký tự: hai nhóm, nhóm thư viện có chip Đã tải, nhóm YouTube có chip Online", async () => {
  const { calls } = setup();
  await screen.findByRole("heading", { name: "Đa Đoan đã tải" });
  await userEvent.type(box(), "da doan");
  const library = screen.getByRole("region", { name: "Trong thư viện" });
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  expect(await within(yt).findAllByRole("article")).toHaveLength(2);
  expect(within(library).getAllByRole("article")).toHaveLength(1);
  expect(within(library).getByText("Đã tải")).toBeInTheDocument();
  expect(within(yt).getAllByText("Online").length).toBeGreaterThanOrEqual(2);
  expect(within(yt).getByText("Kết quả online 1")).toBeInTheDocument();
  // đã debounce: gõ 7 ký tự chỉ gọi một lần, với từ khóa đầy đủ
  expect(searchCalls(calls)).toHaveLength(1);
  expect(searchCalls(calls)[0].url).toBe("/api/search?q=da%20doan&limit=8");
});

it("video đã tải xuất hiện ở nhóm Đã tải (dù tiêu đề không khớp) và không lặp ở nhóm Online", async () => {
  const dl = makeJob({ title: "Tên hoàn toàn khác", video_id: online(1).video_id });
  const { state } = setup([dl]);
  state.items = [online(1), online(2)];
  await screen.findByRole("heading", { name: "Tên hoàn toàn khác" });
  await userEvent.type(box(), "kết quả");
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  expect(await within(yt).findAllByRole("article")).toHaveLength(1);
  expect(within(yt).queryByText("Kết quả online 1")).not.toBeInTheDocument();
  const library = screen.getByRole("region", { name: "Trong thư viện" });
  expect(within(library).getByText("Tên hoàn toàn khác")).toBeInTheDocument();
});

it("video đang tải: hiện tiến độ thay cho nút Tải về", async () => {
  const running = makeJob({
    video_id: online(1).video_id,
    status: "downloading",
    progress: 40,
    has_file: false,
    audio_url: null,
    title: "Đang tải",
  });
  setup([running]);
  await userEvent.type(box(), "kết quả");
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  const card = (await within(yt).findAllByRole("article"))[0];
  expect(within(card).getByRole("status")).toHaveTextContent(/Đang tải \d+%/);
  expect(within(card).queryByRole("button", { name: "Tải về" })).not.toBeInTheDocument();
  // kết quả còn lại vẫn có nút Tải về
  expect(within(yt).getAllByRole("button", { name: "Tải về" })).toHaveLength(1);
});

it("bấm Tải về gửi link YouTube vào hàng đợi", async () => {
  const created = makeJob({ status: "queued", has_file: false, audio_url: null, video_id: online(1).video_id });
  const { calls } = setup([], (c) =>
    c.url === "/api/jobs" && c.method === "POST" ? { status: 201, body: created } : undefined,
  );
  await userEvent.type(box(), "kết quả");
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  const card = (await within(yt).findAllByRole("article"))[0];
  await userEvent.click(within(card).getByRole("button", { name: "Tải về" }));
  await waitFor(() => {
    const post = calls.find((c) => c.url === "/api/jobs" && c.method === "POST");
    expect(post?.body).toMatchObject({ url: online(1).url });
  });
  expect(await screen.findByText("Đã thêm vào hàng đợi")).toBeInTheDocument();
});

it("Nghe online phát /api/stream/<id>, hết bài tự sang bài online kế tiếp", async () => {
  const audios: HTMLAudioElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    if (!audios.includes(this as HTMLAudioElement)) audios.push(this as HTMLAudioElement);
    return Promise.resolve();
  });
  setup([]);
  await userEvent.type(box(), "kết quả");
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  const cards = await within(yt).findAllByRole("article");
  await userEvent.click(within(cards[0]).getByRole("button", { name: "Nghe online" }));
  expect(audios[0].getAttribute("src")).toBe(`/api/stream/${online(1).video_id}`);
  expect(within(screen.getByText("Kết quả online 1", { selector: "p" }).closest("div")!).getByRole("slider", { name: "Tua" })).toBeInTheDocument();

  act(() => void audios[0].dispatchEvent(new Event("ended")));
  expect(audios[0].getAttribute("src")).toBe(`/api/stream/${online(2).video_id}`);
  vi.restoreAllMocks();
});

it("YouTube lỗi: báo lỗi có nút Thử lại, thư viện vẫn dùng được", async () => {
  let fail = true;
  mockApi([makeJob({ title: "Đa Đoan đã tải", video_id: "AAAAAAAAAAA" })], (c) => {
    if (!c.url.startsWith("/api/search")) return undefined;
    return fail
      ? { status: 502, body: { detail: { code: "network", message: "Lỗi mạng khi kết nối YouTube." } } }
      : { body: { items: [online(1)] } };
  });
  renderApp(<HistorySection />);
  await screen.findByRole("heading", { name: "Đa Đoan đã tải" });
  await userEvent.type(box(), "da doan");
  const yt = await screen.findByRole("region", { name: "Trên YouTube" });
  expect(await within(yt).findByRole("alert")).toHaveTextContent("Lỗi mạng khi kết nối YouTube.");
  expect(within(screen.getByRole("region", { name: "Trong thư viện" })).getByText("Đa Đoan đã tải")).toBeInTheDocument();

  fail = false;
  await userEvent.click(within(yt).getByRole("button", { name: "Thử lại" }));
  expect(await within(yt).findByText("Kết quả online 1")).toBeInTheDocument();
});

it("xóa ô tìm kiếm quay về danh sách thư viện bình thường", async () => {
  setup();
  await screen.findByRole("heading", { name: "Đa Đoan đã tải" });
  await userEvent.type(box(), "da doan");
  await screen.findByRole("region", { name: "Trên YouTube" });
  await userEvent.click(screen.getByRole("button", { name: "Xóa tìm kiếm" }));
  expect(screen.queryByRole("region", { name: "Trên YouTube" })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Đa Đoan đã tải" })).toBeInTheDocument();
});
