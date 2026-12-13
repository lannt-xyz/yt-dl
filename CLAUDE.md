# yt-dl (YouTube → MP3)

Web app cá nhân: FastAPI backend (`backend/`) + Vite/React/Tailwind frontend (`frontend/`), chạy trên Raspberry Pi.
Tổng quan và lệnh: `README.md`. Kế hoạch: `plans/`.

## Quy tắc bắt buộc cho mọi thay đổi code

### 1. Luôn chạy lại test sau khi sửa code

Không được báo "xong" khi chưa chạy test sau lần sửa cuối cùng. Chạy phần liên quan tới thứ đã đổi (đổi nhiều nơi thì chạy hết các dòng liên quan):

| Đã sửa | Chạy |
|---|---|
| `backend/`, `requirements*.txt` | `make lint`, rồi `cd backend && ../venv/bin/python -m pytest -q --cov=app --cov-fail-under=88` (đúng như bước test trong `.github/workflows/ci.yml`, nếu CI đổi thì theo CI; `make test` không kiểm coverage; test đánh dấu `network` chỉ chạy bằng `make test-network`). Đổi hợp đồng API (shape response/`detail`, auth, SSE...) thì chạy thêm `make e2e` vì e2e dựng backend thật |
| `frontend/` (code, config, test, `package.json`, lockfile) | `cd frontend && npx tsc --noEmit && npm test && npm run build` |
| UI, điều hướng, PWA, trình phát, `vite.config.ts`, service worker, `frontend/e2e` | thêm `make e2e` (bắt buộc; phải thử `PW_CHANNEL=chromium` trước; thật sự không chạy được thì ghi rõ lý do và nói là chưa chạy) |
| `Dockerfile`, `docker-compose.yml`, `Makefile`, `.github/` | chạy lệnh bị ảnh hưởng; Dockerfile thì ít nhất `docker build .` nếu có Docker, nếu không thì nói rõ là chưa kiểm |
| `CLAUDE.md`, `scripts/`, `backend/scripts/`, `frontend/scripts/`, `deploy/`, `download.py`, `.env.example` | chạy script/lệnh bị ảnh hưởng nếu có thể; đổi file cấu hình/triển khai thì đọc lại bằng mắt và nói rõ là chưa chạy thật |
| Không chắc | chạy tất cả: `make check` (lint + unit test; không có `tsc`/build) rồi các lệnh frontend ở trên |

Chuẩn bị môi trường nếu chưa có: `python3 -m venv venv && venv/bin/pip install -r backend/requirements-dev.txt`, `cd frontend && npm ci`, và cho e2e: `npx playwright install` (hoặc có Chrome cài sẵn).
`make e2e` mặc định dùng Chrome; máy không có Chrome thì đặt `PW_CHANNEL=chromium`.

- Sửa code thì sửa luôn test bị ảnh hưởng, và thêm test cho hành vi mới hoặc lỗi vừa sửa.
- Test đỏ thì sửa nguyên nhân, không xóa test, không nới điều kiện cho qua.
- Không chạy được test (thiếu môi trường, thiếu mạng...) thì nói thẳng lý do trong báo cáo, không ngầm bỏ qua.
- Sau khi sửa vì kết quả review (mục 2) cũng phải chạy lại test.
- Các quy tắc này chỉ là chỉ dẫn, không có hook hay CI ép buộc tại chỗ; CI vẫn là chốt chặn cuối.

### 2. Luôn review độc lập cho mỗi lần chỉnh sửa

Một "lần chỉnh sửa" là toàn bộ thay đổi của một lượt làm việc (tức là mọi thứ sẽ được báo "xong" hoặc commit cùng lúc), không phải từng lệnh Edit. Mỗi lần như vậy, sau khi code xong và test xanh, **bắt buộc** có một reviewer độc lập kiểm tra trước khi báo hoàn thành hoặc commit, kể cả thay đổi nhỏ:

- Reviewer là subagent mới (công cụ `Agent`, loại `general-purpose` hoặc `Explore`) chưa thấy quá trình viết code. Tự đọc lại diff của mình không tính là review độc lập.
- Không tạo được reviewer độc lập (không có công cụ `Agent`, hoặc chính bạn là subagent bị chặn) thì dừng lại, báo cho agent cha hoặc người dùng và nhờ họ review. Không được thay bằng tự review rồi coi như đã xong.
- Đưa cho reviewer: mục tiêu của thay đổi, đường dẫn repo, và hướng dẫn tự xem thay đổi **gồm cả file chưa commit và file mới chưa track**: `git status`, `git diff HEAD`, và đọc trực tiếp các file untracked (hoặc `git add -N <file cụ thể>` rồi `git diff HEAD`; không dùng `git add -N .` để khỏi kéo cả file bí mật chưa ignore vào diff). `git diff` trần hoặc `git diff main...HEAD` không đủ, vì bỏ sót thay đổi chưa commit và file mới; reviewer nhận diff rỗng thì phải báo lại chứ không coi là "không có vấn đề". Không dán sẵn kết luận của mình.
- Yêu cầu reviewer chỉ đọc, không sửa file; tìm lỗi logic, trường hợp biên, lỗi bảo mật (xác thực, đường dẫn file, đầu vào người dùng), hồi quy, test thiếu, lệch quy ước của repo; chỉ báo vấn đề có bằng chứng, không khen chung chung.
- Xử lý từng phát hiện: sửa, hoặc ghi rõ vì sao không sửa. Reviewer là người gán mức độ cho từng phát hiện (không chắc thì coi là nghiêm trọng). Sau khi sửa vì phát hiện nghiêm trọng (lỗi logic, bảo mật, hồi quy, test thiếu) thì quay lại mục 1 rồi cho reviewer độc lập xem lại phần đã sửa; lặp cho tới khi reviewer không còn phát hiện nghiêm trọng (tối đa 3 vòng, hết 3 vòng vẫn còn thì báo người dùng). Phát hiện nhỏ (câu chữ, định dạng) sửa xong thì chạy lại test, không cần vòng review mới.
- Thay đổi chỉ gồm file tài liệu thuần (README, plans/, docs/) hoặc comment không đụng logic thì cần reviewer đọc nhưng không cần chạy test. `CLAUDE.md`, `Makefile`, `.github/`, `Dockerfile` không được coi là tài liệu thuần; diff có đụng tới code chạy được thì áp dụng đầy đủ mục 1.
- Báo cáo cuối cùng nêu: test nào đã chạy và kết quả, reviewer đã phát hiện gì, đã xử lý ra sao.

### 3. Quy trình Git

- Làm việc trên branch riêng, không commit thẳng vào `main`. Tên branch dạng `fix/...`, `feat/...`, `chore/...`.
- Commit chỉ sau khi test xanh và review xong. Không push hay mở PR nếu người dùng chưa yêu cầu.

## Quy ước kỹ thuật

- Giao diện và thông báo cho người dùng bằng tiếng Việt, mobile-first (iPhone/iPad là chính), có dark/light theo hệ thống.
- Frontend: Tailwind; vùng chạm tối thiểu 44px (e2e `responsive.spec.ts` kiểm tra nút trên thẻ và tay cầm trim); giữ đúng trợ năng (e2e có kiểm axe).
- Backend: FastAPI; lỗi ném bằng `HTTPException(status, {"code": ..., "message": ...})`, response thực tế là `{"detail": {code, message}}` (có thể kèm trường phụ như `job`) và frontend (`src/api/client.ts`) đọc `body.detail`. Ruff là chuẩn format/lint.
- Không cache `/api/*` trong service worker.
- Không commit `.env`, `data/`, `vapid_private.pem` hay bất kỳ bí mật nào.
