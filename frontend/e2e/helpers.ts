import { type APIRequestContext, type Locator, type Page, expect } from "@playwright/test";

const E2E_PORT = Number(process.env.E2E_PORT ?? 8801);
export const AUTH_URL = `http://localhost:${Number(process.env.E2E_AUTH_PORT ?? E2E_PORT + 1)}`;
export const ytUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const titleOf = (id: string) => `Video thử ${id}`;

export async function reset(request: APIRequestContext) {
  const res = await request.post("/api/_test/reset");
  expect(res.ok()).toBeTruthy();
}

/** Thêm video vào hàng đợi (UI không còn ô dán link nên gọi thẳng API; app tự cập nhật qua SSE/polling). */
export async function addUrl(page: Page, id: string) {
  const res = await page.request.post("/api/jobs", { data: { url: ytUrl(id) } });
  expect(res.ok(), `thêm ${id} lỗi: ${res.status()}`).toBeTruthy();
}

/** Mở app bằng link chia sẻ /?url=… (Share Target / Shortcut): app tự thêm vào hàng đợi, có toast và hộp thoại trùng. */
export async function shareUrl(page: Page, id: string) {
  await page.goto(`/?tab=download&url=${encodeURIComponent(ytUrl(id))}`);
}

export async function bottomNavVisible(page: Page) {
  return page.getByRole("navigation", { name: "Điều hướng chính" }).isVisible();
}

/** Trên điện thoại/iPad dọc: chuyển sang tab Thư viện; trên màn rộng thì thư viện luôn hiển thị. */
export async function openHistory(page: Page) {
  if (await bottomNavVisible(page)) {
    await page.getByRole("button", { name: /Thư viện/ }).click();
  }
  await expect(page.getByRole("region", { name: "Thư viện" })).toBeVisible();
}

export async function openDownloadTab(page: Page) {
  if (await bottomNavVisible(page)) {
    await page.getByRole("button", { name: /Tải về/ }).click();
  }
}

export const cardFor = (page: Page, id: string): Locator =>
  page.getByRole("article").filter({ hasText: titleOf(id) });

export async function noHorizontalOverflow(page: Page) {
  const { scroll, inner } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(scroll, `trang tràn ngang: scrollWidth ${scroll} > innerWidth ${inner}`).toBeLessThanOrEqual(inner);
}

/** Toast có đúng tiêu đề này (so khớp chính xác, tránh khớp nhầm nội dung toast khác như "…khi tải xong."). */
export const toast = (page: Page, title: string): Locator =>
  page.getByRole("status").getByText(title, { exact: true });

/** Chờ mọi toast tự tắt (toast nằm đè lên màn hình nhỏ và chặn thao tác bên dưới). */
export async function waitForToastsGone(page: Page) {
  await expect(page.locator('[aria-live="polite"] [role="status"]')).toHaveCount(0, { timeout: 15_000 });
}
