> **Design note, first written 2026-11-18. Kept as it was written; it is not a description of the code today.**
> Built, without the owner's confirmation step for scripts that it describes.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# File edit / process capability (sửa & xử lý file như Claude Code)

## Context (vì sao)
Người dùng upload file (lưu R2, thành entity `file`). Hiện master **đọc được** file
(`read_file`/`readFileWith` → tải về temp, chạy `claude -p` Read-only, trả lời/tóm tắt)
và **gửi lại** (`show_file`). Nhưng **không SỬA được**: không tải-về-sửa-lưu-lại, không
viết script xử lý file. Đây là năng lực Claude Code đã có sẵn (builder agent CHÍNH LÀ
`claude -p` với Read/Write/Edit/Bash) — chỉ đang bó vào việc dựng app. Mục tiêu: cho master
**sửa + xử lý file người dùng** (download→edit trên VM→save lại R2, có version), an toàn.

## Đã có — tái dùng gần hết
- `docread.mjs` `readFileWith({r2key,name,mime,instruction})`: **đã tải R2 → `mkdtemp` →
  `writeFileSync` → `claude -p`** (hiện `--allowedTools Read`). `edit_file` = đúng pattern này
  + đổi toolset + **ghi ngược**. `describeFile` (index content→summary/tags) cũng tái dùng.
- `r2.mjs`: `loadR2`, `getBytes(cfg,key)`, `put(cfg,key,bytes)`, `del`, `list`.
- `file` entity: `{name, mime, size, r2key}`; upload owner-signed (server.mjs ~620) → R2
  `uploads/<id>` → `entities.commit` type `file`. `entities` layer có version/oplog + inverse
  (reversible) — dùng cho lịch sử bản sửa.
- `runAgentPrompt` (builder.mjs) = runner `claude -p` có idle/hard timeout + progress stream.
  (AGENT_TOOLS hiện là cargo-scoped; file-edit dùng toolset riêng.)
- Master đã có `read_file`/`show_file`/`open_files` + khối "Files the user has uploaded" trong
  prompt (match theo nghĩa nhờ summary).

## Thiết kế

### Tool master mới
- `edit_file {file_id, instruction}` — sửa 1 file tại chỗ theo yêu cầu (vd "xoá cột giá",
  "dịch sang tiếng Anh", "sửa dòng tổng cho đúng").
- `process_files {file_ids?, instruction}` — chế độ **script**: agent viết + chạy script
  (python/bash) để biến đổi 1..n file (vd "tách CSV theo tháng", "resize ảnh", "gộp 3 PDF").
  (Có thể gộp làm một tool với cờ, nhưng tách rõ ý cho master chọn + để kiểm soát toolset.)

### Luồng orchestrator (`orchestrator/storage/file-edit.mjs` mới, bắt chước docread)
1. `ent = entities.get(file_id)` (type `file`); `getBytes(cfg, ent.data.r2key)` → temp dir
   (`mkdtemp`, filename an toàn giữ đuôi).
2. Spawn `claude -p` trong temp dir, **toolset theo mode**:
   - `edit_file`: `--allowedTools Read,Write,Edit` (sửa chính file, KHÔNG Bash).
   - `process_files`: `+ Bash(python3:*),Bash(...)` (viết/chạy script) — bề mặt rộng hơn,
     xem Safety.
   Prompt: "Sửa file `<safe>` theo: <instruction>. Chỉ ghi kết quả vào file (hoặc tạo file
   output `<name>`); không ra ngoài thư mục này." Stream progress như builder.
3. Đọc lại (các) file đã đổi từ temp → **`put(cfg, newKey, bytes)`**. Versioning (xem dưới).
4. `entities.commit` **patch** `file` entity: cập nhật `r2key`→bản mới, `size`, bump
   `version`, lưu `prev_r2key` (hoàn tác). `describeFile` lại (summary mới). Log + SSE
   `{type:"file-changed", id}`.
5. Trả master/device: tóm tắt thay đổi + link tải (`/file/blob/<id>`) để xem/duyệt.

### Versioning / hoàn tác (bắt buộc — tinh thần reversible)
- **KHÔNG ghi đè** blob cũ. Bản mới = `uploads/<id>/v<N>` (hoặc `uploads/<id>-v<N>`); entity
  trỏ `r2key` tới bản mới, giữ `prev_r2key` (hoặc danh sách versions) + oplog inverse.
- Tool `revert_file {file_id}` (nhỏ) → trỏ lại `prev_r2key`. (Trùng ý `revert_app` trong backlog.)
- Blob cũ dọn theo retention sau (giữ vài bản gần nhất).

## Hai mức scope (CẢ HAI ĐÃ LÀM)
- **Mode A — sửa file đơn (Read/Write/Edit, KHÔNG Bash):** đổi text/CSV/MD/JSON, dịch,
  trích, định dạng lại. An toàn (agent chỉ đọc/ghi trong temp, không chạy lệnh tuỳ ý) + bwrap.
  Gần như = `readFileWith` + Write + ghi-ngược-có-version. **[BUILT]** `applyFileEdit`/`revertFile`.
- **Mode B — xử lý bằng script (python/sh):** biến đổi phức tạp, nhiều file, binary → tạo file
  MỚI. **Tách đôi an toàn**: (1) agent *viết* `run.sh` (no-Bash, net chỉ cho model, confined),
  (2) host *chạy* nó qua `sandboxRun` **mạng CẮT** → Bash+mạng không bao giờ cùng lúc. Output ở
  `./out/` → mỗi file thành entity `file` mới (`derived_from`). **[BUILT]** `processWithScript`
  (xem [sandbox.md](../sandbox.md)).

## Safety model
- **Confine:** chạy trong `mkdtemp` riêng mỗi lần; chỉ nạp (các) file được chỉ định; **cấm
  khoá owner** (`.claude/settings.json` deny `~/.config/pai-os/**` đã có); dọn temp sau.
- **Toolset tối thiểu theo mode:** Mode A không Bash (an toàn cao) + **đã bọc bwrap** (xem
  [sandbox.md](../sandbox.md) — ghi chỉ trong temp, vault ẩn). Mode B (Bash/python) chạy trong
  **network-namespace không mạng** qua `sandboxRun(..., {net:false})` — primitive **đã có**; tách
  đôi author (viết script, no-Bash, net-cho-model) / exec (chạy script, net OFF) để Bash+mạng
  không bao giờ cùng lúc; timeout cứng để không treo VM.
- **Capability/duyệt:** `edit_file`/`process_files` sửa **file của chính owner** (không phải
  app sandbox) — như `read_file` hiện tại (owner-trust). Ghi-ngược làm hỏng file → có
  **version + revert** là lưới an toàn. Cân nhắc: với Mode B (Bash tự do) nên **owner xác nhận
  một lần** per thao tác đầu, hoặc hiện diff/kết quả trước khi commit entity (duyệt nhẹ).
- **Kích thước:** giới hạn byte vào/ra (tái dùng cap upload), số file, thời lượng.

### Master prompt
Thêm 2 tool vào whitelist + validate + một dòng FACT: "edit_file sửa 1 file tại chỗ (có
version, hoàn tác được); process_files cho việc cần script/nhiều file; cả hai chạy agent trên
VM nên **chậm** (giây→phút) — việc đọc/tóm tắt thì vẫn dùng read_file (nhanh)."

### Device/UI
- Sau khi sửa: SSE `file-changed` → lưới file refresh; thẻ "Đã sửa `<name>` → [Xem] [Tải]
  [Hoàn tác]". (Tái dùng `open_files`/`show_file` + `/file/blob/<id>`.)

## Verification
`orchestrator/tests/file-edit-test.mjs` (kiểu entity-test, R2 mock/local):
- A1: upload CSV → `edit_file` "xoá cột giá" → blob mới khác blob cũ, entity `r2key` đổi +
  `prev_r2key` giữ, nội dung đúng (cột mất), `describeFile` chạy lại.
- A2: `revert_file` → trỏ lại bản cũ, nội dung khớp bản gốc.
- B1 (Mode B): upload 1 CSV → `process_files` "tách theo tháng" viết script → sinh N file
  output mới (entity mới hoặc zip), agent KHÔNG ra ngoài temp (assert không đụng path ngoài).
- B2 (safety): file "loop/độc" + timeout thấp → runner bị kill, VM còn sống (như case D của
  schedule); agent không đọc được `~/.config/pai-os`.
Giữ test cũ xanh (entity/master/pipeline).

## Ước cỡ
- **Mode A: NHỎ** — 1 tool + `file-edit.mjs` (~80-120 dòng, copy docread + Write + r2.put +
  entity patch + version) + revert_file + master wiring + test A1/A2.
- **Mode B: +VỪA** — toolset Bash + confine/no-net + multi-file output mapping + test B1/B2.
- **Tổng (A+B): MEDIUM**, đúng dự đoán. Khuyến nghị làm **A trước** (ship nhanh, rủi ro thấp,
  đã hữu ích cho text/CSV/doc), rồi **B** khi cần script/ảnh — B là nơi trust nới rộng, làm sau
  khi A chạy ổn.

## Sequencing
1. `file-edit.mjs` Mode A (download→claude Read/Write/Edit→versioned put→entity patch). 2.
`revert_file`. 3. master tool + prompt + validate. 4. SSE `file-changed` + device thẻ. 5.
test A1/A2. → (sau) 6. Mode B (Bash confine + no-net) + test B1/B2.
