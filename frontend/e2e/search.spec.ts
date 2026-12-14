import { expect, test } from "@playwright/test";
import { openHistory, reset, toast } from "./helpers";

test.beforeEach(async ({ request, page }) => {
  await reset(request);
  await page.goto("/");
});

test("tìm gộp: kết quả YouTube hiện ở nhóm Online, tải về thì chuyển sang nhóm Đã tải", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("bài hát");

  const online = page.getByRole("region", { name: "Trên YouTube" });
  const library = page.getByRole("region", { name: "Trong thư viện" });
  await expect(online.getByRole("article")).toHaveCount(5);
  await expect(online.getByText("Online").first()).toBeVisible();
  await expect(library.getByText("Chưa có bài nào đã tải khớp từ khóa.")).toBeVisible();

  const first = online.getByRole("article").filter({ hasText: "kết quả online 1" });
  await first.getByRole("button", { name: "Tải về" }).click();
  await expect(toast(page, "Đã thêm vào hàng đợi")).toBeVisible();

  // tải xong: bài chuyển sang nhóm "Trong thư viện" và biến mất khỏi nhóm Online
  await expect(library.getByRole("article")).toHaveCount(1, { timeout: 20_000 });
  await expect(online.getByRole("article")).toHaveCount(4);
});

test("nghe online: bấm Nghe online mở trình phát nhỏ", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("bài hát");
  const card = page
    .getByRole("region", { name: "Trên YouTube" })
    .getByRole("article")
    .filter({ hasText: "kết quả online 2" });
  await card.getByRole("button", { name: "Nghe online" }).click();
  await expect(page.getByText("bài hát (kết quả online 2)").last()).toBeVisible();
  await expect(page.getByRole("slider", { name: "Tua" })).toBeVisible();
});

test("lỗi tìm trên YouTube hiện thông báo và nút Thử lại, thư viện vẫn dùng được", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("bài loi");
  const online = page.getByRole("region", { name: "Trên YouTube" });
  await expect(online.getByRole("alert")).toContainText("Lỗi mạng");
  await expect(online.getByRole("button", { name: "Thử lại" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Trong thư viện" })).toBeVisible();
});

test("dán link playlist: hiện các video của danh sách, Tải tất cả thêm vào hàng đợi", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("https://www.youtube.com/playlist?list=PLfakeList01");
  const online = page.getByRole("region", { name: "Trên YouTube" });
  await expect(online.getByText("Danh sách thử")).toBeVisible();
  await expect(online.getByRole("article")).toHaveCount(3);
  await online.getByRole("button", { name: "Tải tất cả (3)" }).click();
  await expect(toast(page, "Đã thêm 3 bài vào hàng đợi")).toBeVisible();
  // tải xong cả 3: chuyển sang nhóm thư viện
  await expect(page.getByRole("region", { name: "Trong thư viện" }).getByRole("article")).toHaveCount(3, {
    timeout: 30_000,
  });
});

test("dán link một video: chỉ một thẻ, nghe online được", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("https://youtu.be/fakeVid0001");
  const online = page.getByRole("region", { name: "Trên YouTube" });
  await expect(online.getByRole("article")).toHaveCount(1);
  await expect(online.getByRole("button", { name: /Tải tất cả/ })).toHaveCount(0);
  await online.getByRole("button", { name: "Nghe online" }).click();
  await expect(page.getByRole("slider", { name: "Tua" })).toBeVisible();
});

test("dán link lỗi mạng hiện thông báo và nút Thử lại", async ({ page }) => {
  await openHistory(page);
  await page.getByLabel("Tìm kiếm").fill("https://youtu.be/fakeloi0001");
  const online = page.getByRole("region", { name: "Trên YouTube" });
  await expect(online.getByRole("alert")).toContainText("Lỗi mạng");
  await expect(online.getByRole("button", { name: "Thử lại" })).toBeVisible();
});
