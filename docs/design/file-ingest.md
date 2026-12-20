> **Replaced on 2026-12-20 by [`../files.md`](../files.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Nạp & hiểu tệp (owner upload → R2 → OS hiểu → xem/tìm)

Status: **[BUILT] + verified**. Đây là **nửa chủ-sở-hữu** của chuyện file — khác với
[design/files-capability.md](design/files-capability.md) (là capability cho **app** đọc/ghi blob trong
sandbox). Nguồn sự thật: `orchestrator/server.mjs` (upload/blob/show_file), `orchestrator/llm/docread.mjs`
(đọc + index), entity type `file`.

## Vì sao nạp ở **shell**, xử lý ở **host**

App bị sandbox → **không có ô chọn file** (sanitizer chặn `input type=file`). Nên tệp từ
máy chỉ vào được qua **shell** (mặt tin cậy). Và app no_std **không parse nổi PDF** → việc
"đọc/hiểu" nằm ở **orchestrator** (Claude đọc PDF/ảnh trực tiếp). App chỉ là lăng kính xem.

## Luồng

1. **Nạp:** shell (nút 📎 / kéo-thả vào Máy) → `POST /upload` (bytes thô, **device-signed**
   trên hash nội dung, trần 25 MiB) → R2 `uploads/<id>` + tạo entity `file {name, mime, size, r2key}`.
   Owner-tin-cậy, tách khỏi giới hạn 1 MiB của app files-cap.
2. **Hiểu (index lúc nhận, nền, sonnet):** `docread.describeFile` nhìn tệp (ảnh = vision,
   tài liệu = đọc) → lưu `summary` + `tags` vào entity `file`. Nhờ vậy **tìm theo nội dung
   được dù tên vô nghĩa** (random.pdf → "tờ khai thuế 2025").
3. **Xem lại:** `GET /file/blob/:id` phục vụ bytes (cùng mô hình tin-cậy như `/shell/*`).
   Shell có view **📁 "Tệp & ảnh"**: ảnh render inline (shell tin cậy → **không dính giới
   hạn 256KB/base64** như view-app), tệp khác là chip; bấm mở bản đầy đủ.
4. **Master dùng:** ngữ cảnh mỗi lượt gồm **danh sách file gần đây kèm summary**. Tools:
   - `read_file {file_id, instruction}` — orchestrator lấy blob → `claude -p` (Read) → trả lời (nền, qua SSE).
   - `show_file {file_id}` — gửi **một** file đúng (khớp theo summary) thành thẻ bấm trong chat.
   - `open_files` — mở cả lưới.
   Không khớp → master nói thẳng (quy tắc từ-chối-thành-thật).

## Đã verify

`random.txt` chứa nội dung thuế → index thành "Tờ khai thuế thu nhập cá nhân năm 2025" +
tags `[thuế,…]` → khớp được bất kể tên. Blob nhị phân về **byte-exact** (50KB). upload dùng
đúng cơ chế chữ ký device như `/delete`.

## Còn hoãn

- **App đọc được uploads:** uploads nằm ở `uploads/`, không phải `shared/<type>/` → app
  (kể cả do master dựng) chưa với tới. Mở bằng cách đổ uploads vào `shared/<type>` +
  files-cap trả base64 (option 3).
