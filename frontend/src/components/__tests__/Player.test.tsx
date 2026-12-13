import { act, screen } from "@testing-library/react";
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
