> **Replaced on 2026-12-19 by [`docs/capabilities.md`](../capabilities.md) ("What an app can be granted"), written from the code.** This page was
> first written 2026-11-21 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# files::request_upload — upload a device file INTO an app (private)

Cho app **xin người dùng chọn một file từ máy**, file đó vào thẳng **namespace RIÊNG của app**
(`apps/<id>/`) — KHÔNG phải `file` entity chung → **master + app khác không thấy**. Mở đúng use case
"upload như cho master, nhưng private trong app" (ảnh nhỏ để hiển thị, tài liệu app tự xử lý…).

## Nguyên tắc an toàn (vì sao sạch)
- **Picker nằm ở SHELL tin cậy, KHÔNG ở app.** App (WASM, untrusted) chỉ *xin*; shell mở
  `<input type=file>` của chính nó, đọc bytes, **device-sign theo hash**, upload. App không bao giờ chạm
  FS thô / picker — đúng pattern mọi capability (host làm hộ).
- **Owner chọn file + ký mỗi lần** → không app nào âm thầm hút file. Consent nằm ngay ở thao tác chọn.
- **Đích là `apps/<id>/`** (namespace riêng) → `files::get` của app đọc lại được; master không index,
  app khác không `files::get` chéo được. Private đúng nghĩa *khỏi-master/app-khác*.
- Thuộc capability **`files`** sẵn có (sensitive, owner-duyệt khi cấp) — không thêm authority mới.

## Thành thật về "private"
Private = **master + app khác không thấy** ✓. Bytes vẫn ở **R2 của OS** → host (orchestrator) kỹ thuật
đọc được, như mọi dữ liệu khác (host là tầng tin cậy). Không phải mã hoá khỏi host.

## Luồng
1. App gọi `files::request_upload(prompt) -> request-id` (thuộc interface `files`).
2. sdk.js post `{type:"file-op", op:"upload", id, prompt}` ra shell.
3. **Shell (app.js, tin cậy)** hiện một nút **"Chọn tệp"** (KHÔNG tự mở picker). Lý do: trình duyệt chỉ
   mở native picker từ **user-gesture trực tiếp**, mà request của app đã qua postMessage async → gesture
   mất. User bấm nút của shell → `input.click()` chạy đồng bộ trong cú chạm → picker mở. Rồi đọc bytes →
   base64 → device-sign(hash) →
   `POST /file/upload-to-app?app_id=<id>&name=&mime=&sig=` (bytes trong body).
4. server lưu R2 `apps/<id>/up/<rand>` (device-verify + cap kích thước + app phải có `files`), trả `key`.
5. Shell post `{type:"file-result", id, op:"upload", ok, key, name, mime, size}` → sdk → app nhận qua
   `on_event {source:"files", op:"upload", ok, key, name, mime, size, error}`.
6. App lưu `key` (vào data/storage của nó) và sau đọc bằng `files::get(key)` → base64 → ví dụ ảnh nhỏ
   thành `data:` URI để hiển thị (xem [files-capability], [file-ingest]).

## Giới hạn
- `files::get` trả **string ≤1MiB**; hiển thị ảnh inline vướng cap view-doc **256KB** → chỉ ảnh NHỎ.
  File to lưu được nhưng app xử lý/hiển thị bị cap. Cap endpoint upload: `UPLOAD_APP_MAX` (mặc định 8MB).
- Đây là bản **WASM app** → đụng WIT + regen bindings + host-test + sdk + shell. Ở **JS-tier** việc này
  chỉ là một postMessage shell xử lý (xem phân tích JS-tier) — nhẹ hơn nhiều.

## Files
- `contracts/wit/world.wit`: thêm `files.request-upload`.
- `host-test/src/host.rs`: stub (harness native không có picker → trả request-id).
- `host-web/js/sdk.js`: import `request-upload` → post `file-op op:"upload"`.
- `host-web/js/sandbox.js`: relay file-op (sẵn có) + carry key/name/mime/size trong file-result.
- `host-web/js/app.js`: `hFileOp` nhánh `op:"upload"` → picker riêng + `uploadToApp` + device-sign.
- `orchestrator/server.mjs`: `POST /file/upload-to-app` (device-signed → R2 `apps/<id>/`).
- `orchestrator/build/builder.mjs`: prompt báo agent có `files::request_upload`.

Verify: Rust side (WIT + bindings regen + host-test + app build) build-verified bằng cargo-component +
wasm-tools. Luồng browser (picker + upload) cần chạy trên **máy thật** để xác nhận.
