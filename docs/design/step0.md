> **Design note, first written 2026-11-11. Kept as it was written; it is not a description of the code today.**
> The work plan of the first weeks, written as instructions to a coding agent. None of it is a current instruction.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Bước 0 — kế hoạch làm việc

> Tài liệu chính cho agent phát triển nền tảng. Đọc cùng `docs/design/spec.md` (kiến trúc, nguyên tắc, schema) và một bản kiểm dự án khác (không công bố) (bài học từ LLM OS).
> Khi `step0.md` và `spec.md` lệch nhau, **`step0.md` thắng**.
> Nhãn quyết định giống `spec.md`: **[CHỐT]**, **[ĐỀ XUẤT]**, **[MỞ]**.

---

## 1. Mục tiêu Bước 0

Chứng minh vòng lặp cốt lõi chạy được end-to-end với phần cứng đang có:

> chủ máy gõ hoặc nói một yêu cầu trên điện thoại → laptop dùng Claude Code tạo (hoặc sửa) app → app được kiểm tra, ký, phát hành → điện thoại cài và chạy app → app lỗi thì tự được sửa → chủ máy tuỳ biến giao diện và hành vi của OS bằng lời.

### 1.1 Trọng tâm [CHỐT]

1. Luồng tạo và sửa app end-to-end, kèm vòng tự sửa lỗi.
2. Schema thẻ và host web (PWA), kiểm chứng bằng vài app thật.
3. Tuỳ biến OS tầng 1 (cấu hình): áp dụng ngay, hoàn tác được.

### 1.2 Ngoài phạm vi Bước 0 [CHỐT]

- Điều khiển bằng tai nghe, giọng nói nâng cao, silent speech. Nhập liệu chỉ cần ô gõ chữ và micro/bàn phím có sẵn của Android (đọc chính tả của bàn phím là đủ).
- Host native trên Pi hoặc điện thoại chạy Linux.
- Adapter nội dung (YouTube, RSS...) và player dịch vụ OS.
- Nhiều người dùng. Hệ thống chỉ có một người dùng là chủ máy.

---

## 2. Phần cứng và môi trường [CHỐT]

| Vai trò | Thiết bị | Ghi chú |
|---|---|---|
| "VM" | Laptop Linux của chủ máy | Chạy orchestrator, Claude Code headless, toolchain build. Khi test luồng tạo app: cắm sạc, tắt ngủ tự động |
| Thiết bị tiêu thụ | Một điện thoại Android (máy dư) | **Giữ nguyên Android, không mở khoá bootloader, không flash.** Chạy host web dạng PWA trong Chrome |
| Mạng | Tailscale (gói miễn phí) | Nối laptop và Flip; không mở cổng ra internet |
| Kho file | Cloudflare R2, một bucket có sẵn | Thêm prefix `apps/` và `system/`. Không đụng vào dữ liệu khác trong bucket |

---

## 3. Hai vai trò Claude Code — đừng nhầm

| | Agent phát triển (bạn, người đọc file này) | Agent dựng app (được orchestrator gọi) |
|---|---|---|
| Chạy ở đâu | Repo này, phiên tương tác với chủ máy | Mỗi app một git worktree trong `workspace/apps/<id>/`, chạy `claude -p` không tương tác |
| Đọc gì | `CLAUDE.md` ở gốc repo + `docs/` | `template/CLAUDE.md` (do agent phát triển viết ở M3) |
| Được làm gì | Viết code nền tảng theo kế hoạch này | Chỉ sửa trong thư mục app của nó; chỉ dùng các tool được cho phép |
| Không được làm gì | Tự đổi quyết định [CHỐT]; đụng khoá `owner` | Đọc khoá, sửa `core/`, sửa `system/policy`, gọi mạng ngoài toolchain |

---

## 4. Cấu trúc repo [ĐỀ XUẤT]

```
personal-ai-os/
├── CLAUDE.md
├── docs/                       # spec.md, step0.md, llm-os-audit.md, decisions.md (agent ghi thêm)
├── contracts/                  # NGUỒN SỰ THẬT của mọi hợp đồng
│   ├── wit/                    # pai:os@0.1.0
│   ├── schema/                 # cards.schema.json, manifest.schema.json, event.schema.json,
│   │                           # tokens.schema.json, home.schema.json, rules.schema.json
│   └── examples/               # ví dụ hợp lệ và không hợp lệ cho từng schema
├── host-test/                  # host native tối giản (Rust + wasmtime), dùng cho kiểm tra tự động
├── host-web/                   # PWA: shell, bộ render thẻ, bridge, service worker
├── orchestrator/               # service trên laptop: nhận yêu cầu, gọi Claude Code, build, ký, phát hành
├── template/                   # app mẫu + template/CLAUDE.md cho agent dựng app
├── system/                     # cấu hình OS tầng 1 (git riêng hoặc thư mục con có lịch sử)
└── tools/                      # script: ký, tạo khoá, chạy demo
```

Ngôn ngữ [ĐỀ XUẤT]:
- `host-test`, phần thực thi quyền: **Rust** (wasmtime là thư viện Rust gốc).
- `orchestrator`, `host-web`: **TypeScript** (chủ máy quen nhất; Node cho orchestrator).
- App: **Rust**, target `wasm32-wasip2`, build bằng `cargo component`. [MỞ] có hỗ trợ thêm JS/TS app qua công cụ của Component Model không.

---

## 5. Hợp đồng v0 (làm ở M0, dùng xuyên suốt)

### 5.1 WIT `pai:os@0.1.0` — chỉ những gì Bước 0 cần

- `ui.render(tree: string) -> result<_, string>`: cây thẻ JSON theo `cards.schema.json`.
- `storage`: `get`, `put`, `delete`, `list(prefix)`. Phạm vi luôn là app hiện tại; app không chỉ định được app khác.
- `notify.post(title, body, card-id?)`.
- `log.write(level, message)`: để báo lỗi và debug; không cần capability.
- Export: `init() -> result<_, string>`, `on-event(event: string)`.
- **Không có** `net`, `ai`, `audio` ở Bước 0. Thêm sau qua quy trình tầng 3.

### 5.2 Giới hạn kích thước [CHỐT — bài học LLM OS F2]

Mọi chuỗi đi qua ranh giới host ↔ app (cây thẻ, giá trị storage, kết quả `list`) có giới hạn cụ thể, ghi trong WIT doc-comment và **được kiểm ở cả hai phía**. Quá giới hạn thì trả lỗi, **không bao giờ** làm sập host. Gợi ý: cây thẻ ≤ 256KB, mỗi giá trị storage ≤ 64KB, tổng storage mỗi app ≤ 5MB, `list` phân trang.

### 5.3 Schema thẻ

6 loại thẻ theo `spec.md` mục 5.2: `info`, `decision`, `media`, `doc`, `collection`, `form`. Bước 0 chỉ cần tầng `cards` (không có `layout`, `canvas`). `media` có trong schema nhưng host chỉ cần hiển thị, chưa cần phát.

### 5.4 Manifest

Theo `spec.md` mục 4.3, rút gọn cho Bước 0: `id`, `name {en, vi}`, `version` (semver), `tier = "cards"`, `[capabilities] storage = "own" | false`, `notify = bool`. Trường lạ thì từ chối.

### 5.5 Bundle

```
<id>-<version>.bundle/
├── manifest.toml
├── app.wasm              # component gốc (cho host native sau này)
├── web/                  # đầu ra của `jco transpile` (cho host web)
├── SHA256SUMS
└── SIGNATURES            # chữ ký ed25519 trên SHA256SUMS: agent và/hoặc owner
```

---

## 6. Ranh giới tin cậy trên host web [ĐỀ XUẤT]

Hai lớp, lớp nào cũng phải tự đứng được:

1. **Lớp WASM (ranh giới chính).** Logic app là WASM; nó chỉ làm được những gì import cho phép. Host chỉ nạp các hàm import tương ứng với capability đã cấp. App không có cách nào gọi `fetch`, `RTCPeerConnection`, DOM.
   - Code JS do `jco transpile` sinh ra là đầu ra của toolchain tin cậy, **không phải code do LLM viết**. Orchestrator phải build lại từ nguồn; không chấp nhận JS do agent dựng app tự viết vào `web/`.
2. **Lớp iframe (phòng thủ chiều sâu).** Mỗi app chạy trong `iframe sandbox="allow-scripts"` (origin rỗng), CSP `default-src 'none'` + chỉ cho script inline/blob cần thiết. Giao tiếp với shell qua `postMessage`; shell định danh app bằng `event.source`, không tin nội dung message; kiểm capability ở shell (mẫu `SYSCALL_CAPS` của LLM OS).
   - Vá lỗi WebRTC (audit F1): trong prelude của iframe, xoá `RTCPeerConnection` và các biến thể trước khi nạp bất cứ thứ gì khác; thêm test chứng minh app không tạo được kết nối.

Có thể lấy ý tưởng và code từ `src/shell/sandbox.js`, `src/sdk/sdk.js`, `src/kernel/http-guard.js` của [LLM OS](https://github.com/DayZAnder/llm-os) (MIT). Nếu chép code thì giữ thông báo license trong file và ghi vào `docs/design/decisions.md`. **Không** fork repo đó.

Host web phải được phục vụ qua **HTTPS** để service worker chạy được. [ĐỀ XUẤT] `tailscale serve` (cấp chứng chỉ cho tên `*.ts.net`).

---

## 7. Khoá và chữ ký [ĐỀ XUẤT]

| Khoá | Nằm ở đâu | Ký gì |
|---|---|---|
| `owner` | Laptop, ngoài repo (ví dụ `~/.config/pai-os/owner.key`, quyền 600), **ngoài vùng Claude Code đọc được**: thêm luật `deny` cho đường dẫn này trong settings của cả hai vai trò Claude Code | App mới; bản cập nhật thêm/mở rộng capability; thay đổi tầng 2–3 |
| `agent` | Laptop, kho bí mật của orchestrator | Bản cập nhật không đổi capability; cấu hình tầng 1 |
| `device` | Trên Flip, WebCrypto, `extractable: false` | Ký **lời duyệt** khi chủ máy bấm Duyệt trên thẻ |

Luồng duyệt: chủ máy bấm Duyệt → host web ký `{request_id, bundle_hash, decision}` bằng khoá `device` → orchestrator kiểm chữ ký `device` → **chính tiến trình orchestrator** (không phải Claude Code) ký bằng khoá `owner`.

Thiết bị từ chối:
- bundle không có chữ ký hợp lệ;
- app mới hoặc capability tăng mà thiếu chữ ký `owner`;
- bản chỉ có chữ ký `agent` mà đụng vào đường dẫn được bảo vệ (`system/policy/**`, mọi thứ ngoài `system/config/**` và `apps/**`).

---

## 8. Các mốc

Hết mỗi mốc: **dừng lại**, tóm tắt đã làm gì, chạy gì để kiểm, chỗ nào chọn tạm, rồi chờ chủ máy xác nhận.

### M0 — Khung repo và hợp đồng v0

- Tạo cấu trúc mục 4, `contracts/` theo mục 5, ví dụ hợp lệ và không hợp lệ.
- Một script kiểm tất cả ví dụ chạy trong CI cục bộ (`make check` hoặc `npm test`).
- Viết `docs/design/decisions.md` ghi mọi lựa chọn [ĐỀ XUẤT]/[MỞ] đã chọn tạm.

**Nghiệm thu:** mọi ví dụ hợp lệ qua, mọi ví dụ không hợp lệ bị bắt đúng lỗi; WIT build được với một component rỗng.

### M1 — Host kiểm tra native (`host-test`)

CLI Rust: `host-test run <bundle> --events <file>` và `host-test fuzz <bundle> --n 200`.

- Nạp component, **chỉ link các interface có trong capability**.
- Giới hạn: epoch interruption (thời gian), `StoreLimits` với `memory_size` và **`memories = 1`** (audit F3), giới hạn bảng, giới hạn số instance.
- Mọi output của `ui.render` được kiểm theo schema; in báo cáo JSON.

**Nghiệm thu (test tự động):**
- app mẫu chạy và render đúng;
- app import interface không được cấp thì không khởi tạo được;
- vòng lặp vô hạn bị dừng trong ≤ 1,5 giây với hạn 1 giây;
- app cố cấp phát quá giới hạn hoặc khai báo nhiều memory thì bị từ chối;
- trả cây thẻ quá giới hạn thì app nhận lỗi, host không sập.

### M2 — Host web (PWA) trên điện thoại

- Shell: màn chính, danh sách app đã cài, vùng hiển thị thẻ, thẻ hệ thống (duyệt, lỗi, hoàn tác).
- Bộ render 6 loại thẻ (bố cục một cột; hai cột khi màn rộng), font hiển thị đúng tiếng Việt (gợi ý Be Vietnam Pro).
- Chạy app theo mục 6. Lưu bundle trong OPFS; service worker để mở được khi offline.
- Ô nhập yêu cầu (gõ chữ; micro dùng đọc chính tả của bàn phím Android).

**Nghiệm thu:** trên điện thoại: cài PWA, chạy app mẫu, bật chế độ máy bay, vuốt tắt app, mở lại vẫn chạy với dữ liệu cũ; test WebRTC bị chặn; app không có quyền `storage` gọi storage thì bị chặn.

### M3 — Orchestrator và luồng tạo/sửa app

API (chỉ nghe trên giao diện Tailscale):

```
POST /requests            { kind: "create_app" | "modify_app" | "customize", text, app_id? }
GET  /requests/:id        trạng thái, log rút gọn
POST /approvals           lời duyệt có chữ ký device
GET  /registry            danh sách app và phiên bản
WS   /events              đẩy sự kiện: thẻ mới, bản mới, trạng thái yêu cầu
POST /reports             báo lỗi từ thiết bị
```

Luồng: hàng đợi (SQLite) → tạo worktree từ `template/` → `claude -p` với `--allowedTools` giới hạn (gợi ý: `Read,Write,Edit,Bash(cargo:*),Bash(wasm-tools:*)`) và `--output-format json` → build (`cargo component build --release`, `jco transpile`) → kiểm tra:
1. import thật (`wasm-tools component wit`) khớp manifest;
2. `host-test fuzz` không lỗi schema, không trap;
3. test của app pass.

Không qua thì đưa lỗi cho agent dựng app, **tối đa 3 vòng**, rồi báo thất bại kèm lý do lên thiết bị. Qua thì: nếu app mới hoặc tăng capability → thẻ duyệt → chữ ký owner; nếu không → chữ ký agent. Phát hành lên R2, đẩy sự kiện qua WebSocket. Host web tải, kiểm chữ ký, cài.

Viết `template/CLAUDE.md` cho agent dựng app: dùng đúng hợp đồng v0, xin quyền tối thiểu, có test, chỉ sửa trong thư mục app, không tự viết vào `web/`.

**Nghiệm thu:**
- Từ Flip, gõ "app danh sách đi chợ, thêm món, tích khi mua xong" → app chạy được trên Flip, có qua bước duyệt;
- "thêm ô số lượng" → bản mới tự cài, **không** hỏi duyệt, dữ liệu cũ còn nguyên;
- một yêu cầu khiến app cần thêm `notify` → **có** hỏi duyệt;
- agent dựng app cố đọc khoá owner → bị chặn (kiểm bằng test có chủ đích).

### M4 — Tự sửa lỗi

- Host web bắt trap/lỗi schema/timeout, hiện thẻ "đang sửa", gửi `POST /reports` (app, phiên bản, lỗi, ≤ 20 sự kiện gần nhất, không gửi nội dung storage).
- Orchestrator mở lại worktree của app, yêu cầu agent dựng app **viết test tái hiện trước rồi mới sửa**, chạy lại toàn bộ kiểm tra.
- Chống lặp vô hạn: tối đa 2 lần tự sửa cho cùng một lỗi trong 24 giờ, sau đó chuyển thành thẻ báo cho chủ máy.

**Nghiệm thu:** cố ý cài một bản lỗi (thêm món tên rỗng thì trap) → thiết bị nhận bản sửa và chạy đúng, chủ máy không phải thao tác gì ngoài việc quan sát.

### M5 — Tuỳ biến OS tầng 1

- `system/config/tokens.toml`, `home.json`, `rules.yaml` + schema tương ứng. `rules.yaml` chỉ dùng trigger và hành động có trong danh mục; mỗi hành động có nhãn rủi ro (`safe` / `needs_approval`).
- `kind: "customize"`: agent (có thể dùng model rẻ hơn) sửa cấu hình → kiểm schema, độ tương phản tối thiểu, cỡ chữ sàn → luật mới chạy thử trên log sự kiện gần đây → commit → ký agent → thiết bị áp dụng ngay + thẻ **Hoàn tác**.
- Hoàn tác trên thiết bị quay về bản trước ngay, đồng thời orchestrator `git revert`.
- `system/policy/**` chỉ chữ ký owner mới đổi được (mục 7).

**Nghiệm thu:**
- "lên máy bay thì tối hơn, chữ to hơn" → áp dụng khi bật chế độ máy bay; Hoàn tác được;
- một bundle chữ ký agent sửa `system/policy` → thiết bị từ chối;
- một luật dùng hành động `needs_approval` → có hỏi duyệt.

---

## 9. Bài học từ audit LLM OS phải giữ

| Lỗi bên đó | Việc phải làm ở đây | Mốc |
|---|---|---|
| F1 WebRTC xuyên CSP | Logic app là WASM (không chạm API trình duyệt) + xoá `RTCPeerConnection` trong iframe + test | M2 |
| F2 Tràn buffer host call làm sập kernel | Giới hạn kích thước ở cả hai phía, trả lỗi thay vì throw | M0, M1 |
| F3 Vượt giới hạn bằng multi-memory | `StoreLimits` có `memories = 1` | M1 |
| F4 Timeout theo thời gian thực, mỗi app một worker | Epoch interruption, dùng chung engine | M1 |
| F5 Không xác thực | API chỉ trên Tailscale; mọi thay đổi trạng thái cần chữ ký | M3 |
| F8 Chromium `--no-sandbox` | Không bao giờ tắt sandbox của trình duyệt | Mọi mốc |

---

## 10. Quy ước làm việc

- Trao đổi với chủ máy bằng tiếng Việt; code, commit message, tên định danh bằng tiếng Anh.
- Mọi chuỗi giao diện có bản `vi` và `en`.
- Không commit bí mật. Kiểm `.gitignore` trước commit đầu tiên.
- Không tự thêm dependency lớn mà không ghi lý do vào `docs/design/decisions.md`.
- Không có số liệu thì không bịa: benchmark, thời gian, kích thước phải đo thật hoặc ghi rõ là ước tính.
- Mục nào [MỞ] mà bắt buộc phải chọn để chạy tiếp: chọn phương án dễ đổi nhất, ghi vào `docs/design/decisions.md` và nêu trong tóm tắt cuối mốc.

## 11. Câu hỏi mở cho Bước 0

- [ ] App chỉ viết bằng Rust, hay hỗ trợ thêm JS/TS qua Component Model?
- [ ] Model nào cho `customize` tầng 1 (model rẻ qua API hay vẫn Claude Code)?
- [ ] Hàng đợi khi laptop ngủ: host giữ yêu cầu và gửi lại, hay đẩy qua một điểm trung gian luôn bật (ví dụ Cloudflare Worker)?
- [ ] Repo `system/` tách riêng hay là thư mục con?
