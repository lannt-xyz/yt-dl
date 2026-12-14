import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeJob } from "../../test/factories";
import { mockApi, renderApp } from "../../test/utils";
import { usePlayer } from "../../state/player";
import { MiniPlayer } from "../MiniPlayer";

function Harness({ list }: { list: ReturnType<typeof makeJob>[] }) {
  const p = usePlayer();
  return (
    <>
      <button type="button" onClick={() => p.toggle(list[0], list)}>
        start
      </button>
      <button type="button" onClick={() => p.playFrom(list[0], list)}>
        all
      </button>
      <output aria-label="current">{p.current?.title ?? "-"}</output>
      <MiniPlayer />
    </>
  );
}

function setup() {
  const audios: HTMLAudioElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    if (!audios.includes(this as HTMLAudioElement)) audios.push(this as HTMLAudioElement);
    return Promise.resolve();
  });
  const list = [
    makeJob({ title: "Bài 1" }),
    makeJob({ title: "Bài 2" }),
    makeJob({ title: "Bài 3", audio_url: null, has_file: false }),
    makeJob({ title: "Bài 4" }),
  ];
  mockApi(list);
  renderApp(<Harness list={list} />);
  return { audios, list };
}

afterEach(() => vi.restoreAllMocks());

it("hết bài tự chuyển sang bài kế tiếp, bỏ qua bài chưa có file, hết danh sách thì dừng", async () => {
  const { audios, list } = setup();
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 1");

  act(() => void audios[0].dispatchEvent(new Event("ended")));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 2");
  expect(audios[0].getAttribute("src")).toBe(list[1].audio_url);

  act(() => void audios[0].dispatchEvent(new Event("ended")));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 4");
  expect(screen.getByRole("button", { name: "Bài kế tiếp" })).toBeDisabled();

  act(() => void audios[0].dispatchEvent(new Event("ended")));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 4");
});

it("nút bài trước / bài kế tiếp trên mini player", async () => {
  setup();
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  expect(screen.getByRole("button", { name: "Bài trước" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Bài kế tiếp" }));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 2");
  await userEvent.click(screen.getByRole("button", { name: "Bài trước" }));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 1");
});

it("Phát tất cả luôn phát lại từ bài đầu, không tạm dừng khi bài đầu đang phát", async () => {
  const { audios } = setup();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause");
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await userEvent.click(screen.getByRole("button", { name: "all" }));
  expect(pause).not.toHaveBeenCalled();
  expect(audios).toHaveLength(1);
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 1");
});

it("bài trước: đã nghe quá 3 giây thì về đầu bài hiện tại thay vì lùi bài", async () => {
  const { audios } = setup();
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await userEvent.click(screen.getByRole("button", { name: "Bài kế tiếp" }));
  audios[0].currentTime = 10;
  await userEvent.click(screen.getByRole("button", { name: "Bài trước" }));
  expect(screen.getByLabelText("current")).toHaveTextContent("Bài 2");
  expect(audios[0].currentTime).toBe(0);
});

it("lỗi phát (ví dụ luồng online hỏng): báo lỗi và dừng, không còn quay chờ", async () => {
  const { audios } = setup();
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  act(() => void audios[0].dispatchEvent(new Event("error")));
  expect(await screen.findByText("Không phát được bài này")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Tạm dừng" })).not.toBeInTheDocument();
});

it("luồng online lỗi: toast nêu lý do server trả về", async () => {
  const audios: HTMLAudioElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    audios.push(this as HTMLAudioElement);
    return Promise.resolve();
  });
  const list = [makeJob({ title: "Online 1", audio_url: "/api/stream/abcdefghijk" })];
  const { calls } = mockApi(list, (c) =>
    c.url.startsWith("/api/stream/")
      ? { status: 502, body: { detail: { code: "unknown", message: "YouTube từ chối luồng" } } }
      : undefined,
  );
  renderApp(<Harness list={list} />);
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  act(() => void audios[0].dispatchEvent(new Event("error")));
  expect(await screen.findByText(/YouTube từ chối luồng/)).toBeInTheDocument();
  expect(calls.some((c) => c.url.startsWith("/api/stream/"))).toBe(true);
});

it("đổi bài trong lúc hỏi lý do lỗi: không báo lỗi của bài cũ", async () => {
  const audios: HTMLAudioElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    audios.push(this as HTMLAudioElement);
    return Promise.resolve();
  });
  const list = [makeJob({ title: "Online 1", audio_url: "/api/stream/abcdefghijk" })];
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => (release = res));
  const { fetchMock } = mockApi(list);
  const base = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input).startsWith("/api/stream/")) {
      await gate;
      return new Response(JSON.stringify({ detail: { message: "Lý do cũ" } }), { status: 502 });
    }
    return base(input, init);
  });
  renderApp(<Harness list={list} />);
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  act(() => void audios[0].dispatchEvent(new Event("error")));
  act(() => audios[0].removeAttribute("src")); // đổi/đóng bài trong lúc chờ
  await act(async () => release());
  expect(screen.queryByText(/Lý do cũ/)).not.toBeInTheDocument();
  expect(screen.queryByText("Không phát được bài này")).not.toBeInTheDocument();
});

it("body lỗi không phải JSON: vẫn báo lỗi chung, và chỉ hỏi lại server một lần cho mỗi src", async () => {
  const audios: HTMLAudioElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    audios.push(this as HTMLAudioElement);
    return Promise.resolve();
  });
  const list = [makeJob({ title: "Online 1", audio_url: "/api/stream/abcdefghijk" })];
  const { fetchMock } = mockApi(list);
  const base = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) =>
    String(input).startsWith("/api/stream/")
      ? new Response("<html>bad gateway</html>", { status: 502 })
      : base(input, init),
  );
  renderApp(<Harness list={list} />);
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  act(() => void audios[0].dispatchEvent(new Event("error")));
  expect(await screen.findByText(/Thử lại sau ít phút/)).toBeInTheDocument();
  act(() => void audios[0].dispatchEvent(new Event("error")));
  const probes = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/stream/")).length;
  expect(probes()).toBe(1);
});

it("play() bị chặn (iOS NotAllowedError): spinner không quay mãi", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
    new DOMException("blocked", "NotAllowedError"),
  );
  const list = [makeJob({ title: "Bài 1" })];
  mockApi(list);
  const { container } = renderApp(<Harness list={list} />);
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await waitFor(() => expect(container.querySelector(".animate-spin")).toBeNull());
  expect(screen.getByRole("button", { name: "Phát" })).toBeInTheDocument();
});

it("tạm dừng khi đang đệm thì spinner tắt", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => new Promise(() => {}));
  const { audios } = setup();
  const container = document.body;
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await act(async () => {});
  expect(container.querySelector(".animate-spin")).not.toBeNull();
  await act(async () => void audios[0].dispatchEvent(new Event("pause")));
  expect(container.querySelector(".animate-spin")).toBeNull();
});

it("play() bị hủy vì đổi bài nhanh (AbortError) không tắt spinner của bài mới", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play");
  play.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
  play.mockImplementation(() => new Promise(() => {})); // bài mới chưa phát được
  const list = [makeJob({ title: "Bài 1" }), makeJob({ title: "Bài 2" })];
  mockApi(list);
  const { container } = renderApp(<Harness list={list} />);
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await act(async () => {});
  expect(container.querySelector(".animate-spin")).not.toBeNull();
});

it("đóng trình phát không báo lỗi giả dù thẻ audio mất src", async () => {
  const { audios } = setup();
  await userEvent.click(screen.getByRole("button", { name: "start" }));
  await userEvent.click(screen.getByRole("button", { name: "Đóng trình phát" }));
  act(() => void audios[0].dispatchEvent(new Event("error")));
  expect(screen.queryByText("Không phát được bài này")).not.toBeInTheDocument();
});
