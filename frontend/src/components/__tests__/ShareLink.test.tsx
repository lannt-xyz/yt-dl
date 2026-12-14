import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { makeJob } from "../../test/factories";
import { type Call, mockApi, renderApp } from "../../test/utils";
import { ShareLink } from "../ShareLink";

const VALID = "https://youtu.be/dQw4w9WgXcQ";

beforeEach(() => window.history.replaceState(null, "", "/"));

const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");
const open = (shared: string) => window.history.replaceState(null, "", `/?url=${encodeURIComponent(shared)}`);

it("không có ô nhập link", () => {
  mockApi([]);
  renderApp(<ShareLink />);
  expect(screen.queryByLabelText("Link YouTube")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /thêm vào hàng đợi/i })).not.toBeInTheDocument();
});

it("deep-link ?url= tự gửi, báo đã thêm rồi xóa tham số khỏi địa chỉ", async () => {
  open(VALID);
  const { calls } = mockApi([], (c) => (c.method === "POST" ? { status: 201, body: makeJob() } : undefined));
  renderApp(<ShareLink />);
  await waitFor(() => expect(posts(calls)).toHaveLength(1));
  expect(posts(calls)[0].body).toEqual({ url: VALID, force: false });
  expect(await screen.findByText("Đã thêm vào hàng đợi")).toBeInTheDocument();
  expect(window.location.search).toBe("");
});

it("tách link ra khỏi câu chia sẻ (?text=)", async () => {
  window.history.replaceState(null, "", `/?text=${encodeURIComponent(`Nghe đi ${VALID} hay lắm`)}`);
  const { calls } = mockApi([], (c) => (c.method === "POST" ? { status: 201, body: makeJob() } : undefined));
  renderApp(<ShareLink />);
  await waitFor(() => expect(posts(calls)[0].body).toMatchObject({ url: VALID }));
});

it("link không phải YouTube: báo lỗi, không gọi API", async () => {
  open("https://example.com/video");
  const { calls } = mockApi([]);
  renderApp(<ShareLink />);
  expect(await screen.findByText("Đây không phải link YouTube")).toBeInTheDocument();
  expect(posts(calls)).toHaveLength(0);
});

it("hiện lỗi từ máy chủ", async () => {
  open(VALID);
  mockApi([], (c) =>
    c.method === "POST"
      ? { status: 422, body: { detail: { code: "invalid_url", message: "Không tìm thấy video trong URL" } } }
      : undefined,
  );
  renderApp(<ShareLink />);
  expect(await screen.findByText(/Không tìm thấy video/)).toBeInTheDocument();
});

it("link trùng: hỏi lại và tải với force=true khi xác nhận", async () => {
  open(VALID);
  const existing = makeJob({ title: "Bản cũ" });
  let n = 0;
  const { calls } = mockApi([], (c) => {
    if (c.method !== "POST") return undefined;
    n += 1;
    return n === 1
      ? { status: 409, body: { detail: { code: "duplicate", message: "đã tải", job: existing } } }
      : { status: 201, body: makeJob({ status: "queued" }) };
  });
  renderApp(<ShareLink />);

  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("Bản cũ");
  await userEvent.click(screen.getByRole("button", { name: "Tải lại bản mới" }));
  await waitFor(() => expect(posts(calls)).toHaveLength(2));
  expect(posts(calls)[1].body).toMatchObject({ force: true });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
