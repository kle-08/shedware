> **Replaced on 2026-12-19 by [`docs/capabilities.md`](../capabilities.md) ("What an app can be granted"), written from the code.** This page was
> first written 2026-11-20 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# net write (POST/PUT/PATCH/DELETE) — host-mediated outbound write

Mở rộng capability `net` từ **chỉ GET (đọc)** sang **ghi** tới host-đã-duyệt → mở cả lớp *tích hợp
dịch vụ thật*: gửi form lên API, bắn webhook (Slack/Telegram), lưu vào Notion/Sheet-kiểu-API, gọi
API có auth, GraphQL (POST). Cùng một mô hình an toàn — **không nới lỏng gì**, chỉ thêm method +
body. Nguồn sự thật: `orchestrator/integrations/net.mjs`.

## An toàn (y hệt GET — không có authority mới)
- **https only** + **host trong allowlist** `[capabilities.net] hosts=[...]` (owner-duyệt khi cấp cap).
- **key per-host từ vault** tiêm làm `Authorization: Bearer` — caller không thấy, không vào log.
- **daily_cap** dùng chung với GET; **body ≤ 256KiB**, response ≤ 256KiB, timeout 10s.
- Method cho phép: `POST`/`PUT`/`PATCH`/`DELETE` (ghi) — ngoài ra từ chối.
- Lý do an toàn: POST tới host **đã tin + đã duyệt** không nguy hơn GET tới chính host đó. Rủi ro
  thêm (gửi data đi) bị chặn bởi allowlist + owner-approval, vẫn **mediated** (app/service không chạm
  mạng thô). Không phải lớp authority mới.

## Phase 1 — host + service (ĐÃ LÀM, test 15/15)
- `net.mjs`: `request({method,url,hosts,body,contentType,fetchImpl})` + `get`/`post` wrapper. Gate
  https/allowlist/method/size; vault key; `fetchImpl` inject để test.
- `server.mjs`: `handleNetPost` (cap + allowlist từ registry) + route `POST /net/post`.
- **Service net-socket**: thêm `/net/post` → service (container, egress-deny) **ghi ra host-đã-duyệt
  qua socket trung gian**. `service-build` prompt đã dạy cách gọi.
- → **Service tích hợp API thật được NGAY.** (`net-test.mjs` 15/15: method/body/key/allowlist/caps.)

## Phase 2 — WASM app `net::post` (SPEC, chưa làm)
Cho app WASM gọi `net::post(url, body, ...)`. Cần (đụng **WASM contract + toolchain**):
1. `contracts/wit/world.wit`: thêm `net.post` (trả request-id; kết quả về `on_event{source:"net"}`).
2. **Regen `bindings.rs`** (committed) ở các template (view/card/canvas) qua cargo-component.
3. `host-test/src/host.rs`: implement import `net::post` + **rebuild host-test** (verifyImports/fuzz).
4. `host-web/js/sdk.js` + `sandbox.js`: `pai:os/net.post` → postMessage → host `/net/post`.
5. builder prompt: dạy app dùng net::post.
> **Vì sao chưa làm**: đổi WIT mà không regen `bindings.rs` khớp → **vỡ build của MỌI app**. Verify
> cần full toolchain (cargo-component + jco). Để tránh ship mù, Phase 2 làm khi chạy+verify được
> toolchain (máy có jco), không làm blind trong môi trường thiếu jco.

## Ngoài scope (thành thật)
- **OAuth tương tác** (redirect/consent) — không. Chỉ key tĩnh từ vault.
- **Websocket/realtime** — không (request/response một nhát).

## Verify
`net-test.mjs` 15/15 (mock fetch: GET/POST/PUT, body JSON+raw, content-type, Bearer-từ-vault,
reject non-https/non-allowlist/method-lạ/body-quá-lớn, response-cap). Regression: service 18/5, master 19.

Nguồn sự thật: `net.mjs` (request/get/post), `server.mjs` (handleNetPost + /net/post + net-socket),
`service-build.mjs` (prompt). Phase 2 là app-side.
