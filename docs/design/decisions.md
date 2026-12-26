> **Design note, first written 2026-11-11. Kept as it was written; it is not a description of the code today.**
> The decision log from 2026-11-11 to 2026-11-18. File names, statuses and the security posture it describes are of that time; later decisions are not in it.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Quyết định tạm (decisions log)

> Ghi mọi lựa chọn [ĐỀ XUẤT] đã theo và [MỞ] đã chọn tạm, kèm lý do và mức độ dễ đổi. Khi một mục được chủ máy [CHỐT] thì chuyển ghi chú lên và khoá lại.

## M0 — khung repo và hợp đồng v0 (2026-11-11)

### Theo [ĐỀ XUẤT], không đổi
- **Cấu trúc repo** theo `step0.md` mục 4 (contracts / host-test / host-web / orchestrator / template / system / tools).
- **Ngôn ngữ**: Rust cho phần thực thi quyền + host-test; TypeScript cho orchestrator + host-web; app là Rust `wasm32-wasip2`, build bằng `cargo component`.
- **Hai lớp tin cậy host web** (WASM + iframe) và **quy trình ký ba khoá** giữ nguyên như spec; chưa chạm tới ở M0.

### [MỞ] — chọn tạm (phương án dễ đổi nhất)
- **App chỉ viết bằng Rust ở Bước 0.** Chưa thêm JS/TS qua Component Model. Lý do: một toolchain, ít biến số khi dựng luồng build/ký ở M3. Dễ mở sau vì hợp đồng là WIT, không phụ thuộc ngôn ngữ app.
- **`system/` là thư mục con trong repo** (chưa tách repo riêng). Có `system/config/` và `system/policy/`. Lý do: đơn giản cho Bước 0; tách repo được sau mà không đổi hợp đồng. Ranh giới quyền (`policy` chỉ owner ký) sẽ làm ở M5.
- **Lệnh kiểm tổng là `make check`** (không dùng `npm test` ở gốc). `make` đã có sau khi cài `build-essential`. `make check` gồm: `schema` (validate ví dụ), `wit` (parse WIT), `component` (build app rỗng + validate).

### Hợp đồng v0 — chi tiết đã chốt tạm trong WIT (`contracts/wit/world.wit`)
- Giữ đúng ngữ nghĩa spec §5.1 nhưng chỉnh cú pháp cho WIT hiện hành:
  - `storage.list` đổi tên thành **`list-keys`** vì `list` là từ khoá WIT. Trả về `list-page { keys, cursor }` để **phân trang** (bài học step0 §5.2); `limit` host chặn ở 1000.
  - `storage` ops (`get`/`put`/`delete`/`list-keys`) trả `result<..., string>` để báo lỗi khi vượt giới hạn thay vì sập (bài học F2). Thêm `delete` (step0 §5.1).
  - `log.write(level, message)` với `enum level { debug, info, warn, error }`; không cần capability.
  - `notify.post` fire-and-forget; host cắt bớt text quá giới hạn.
  - **Không** có `net`, `ai`, `audio` ở Bước 0.
- **Giới hạn kích thước** (ghi trong doc-comment WIT, kiểm hai phía ở M1): cây thẻ ≤ 262144 B (256 KiB); mỗi value storage ≤ 65536 B (64 KiB); tổng storage mỗi app ≤ 5242880 B (5 MiB); `list-keys` phân trang (limit ≤ 1000); `notify` title ≤ 200 B, body ≤ 2000 B; `log` message ≤ 8192 B.

### Công cụ kiểm (M0)
- **Validator**: Node + `ajv` (JSON Schema draft 2020-12) + `ajv-formats` (format `date-time`) + `smol-toml` + `yaml`. Ví dụ để đúng định dạng thật: cards/event/home là `.json`, manifest/tokens là `.toml`, rules là `.yaml`. Validator parse theo đuôi file rồi mới validate.
- `strictTypes` của ajv **tắt**: các nhánh `oneOf` của thẻ/block cố ý không khai lại `type: "object"` (type đã do schema cha ép). Các kiểm strict khác vẫn bật.
- Ví dụ không hợp lệ: mỗi thư mục `invalid/` có `_expect.json` map tên file → chuỗi phải xuất hiện trong lỗi ajv, để chứng minh "bắt đúng lỗi" chứ không chỉ "bị từ chối".

### Môi trường
- Component rỗng build ra target `wasm32-wasip1` (cargo-component dựng core module wasip1 rồi compose thành component chuẩn). `edition = 2024`, `wit-bindgen-rt 0.44`.
- Toolchain đã cài: Rust 1.97 (+ target wasm32-wasip2, wasm32-wasip1), cargo-component 0.21.1, wasm-tools 1.263, Node 22 (nvm default), jco 1.41, gcc 15.2 + make 4.4.

## M1 — host kiểm tra native (`host-test`) (2026-11-11)

### Theo [ĐỀ XUẤT]/[CHỐT từ audit]
- `host-test` viết bằng **Rust + wasmtime 50** (component model). CLI: `host-test run <bundle> [--events f]` và `host-test fuzz <bundle> [--n N]`, in báo cáo JSON, exit khác 0 nếu app sai.
- **Link theo capability**: luôn link `ui` + `log`; `storage`/`notify` chỉ link khi manifest cấp. App import interface pai:os không được cấp → **không instantiate được** (bài học capability).
- **Giới hạn**: epoch interruption (ticker 250ms, mặc định hạn 1s); `StoreLimits` với `memory_size` + **`memories = 1`** (F3) + `tables`/`table_elements`/`instances`. Vượt giới hạn trả lỗi/ trap, host không sập (F2).
- Mọi `ui.render` được kiểm kích thước (≤256 KiB) rồi validate theo `cards.schema.json` (crate `jsonschema`).

### [MỞ] — chọn tạm
- **Sealed WASI**: app Rust dùng `std` nên kéo theo import `wasi:*` (stdio/env/clock/filesystem). Mình link một WASI **niêm phong** (không preopen thư mục, env rỗng, không stdio) bằng `wasmtime-wasi` — nền ngôn ngữ chạy được nhưng **không có quyền ambient**; quyền thật vẫn ở các interface pai:os. Dễ siết thêm sau (M3 có thể yêu cầu app wasi-free hoặc stub từng phần). Ghi nhận: đây là điểm cần chủ máy xem lại ở M3 khi chốt ranh giới cho agent dựng app.
- Fixture `multimem` (2 memory) viết tay bằng WAT rồi `wasm-tools component embed/new`, vì app Rust luôn chỉ có 1 memory.

### Fixtures và nghiệm thu (tự động, `tests/acceptance.rs`, 7/7 pass)
- `good-app` (có storage+notify): chạy, render hợp lệ, có notify → **ok**.
- `needs-storage` (import storage, manifest không cấp) → instantiate lỗi `missing_import`.
- `infinite-loop` (loop trong init) → bị epoch dừng, đo **≤1.5s** với hạn 1s.
- `big-memory` (cấp 256MB) → instantiate OK rồi **trap** khi vượt `memory_size`.
- `multimem` (2 memory) → instantiate lỗi "memory count too high at 2" (memories=1).
- `big-tree` (render cây >256 KiB) → app **nhận lỗi** "tree too large", host không sập.
- `fuzz` 200 sự kiện (JSON hỏng, chuỗi khổng lồ, nhiễu) → host sống sót, báo cáo đủ 200 sự kiện.

## M2 — host web (PWA) (2026-11-11)

### Lệch [ĐỀ XUẤT] có lý do
- **Host web viết bằng JavaScript thuần + JSDoc, KHÔNG dùng TypeScript** (step0 §4 đề xuất TS). Lý do: luật toàn cục của chủ máy cấm TypeScript. `[ĐỀ XUẤT]` cho phép đổi khi có lý do. Hệ quả tốt: **không cần bước build** cho shell — serve file tĩnh là chạy, dễ offline, dễ phục vụ trên điện thoại.
- **Không dùng framework** (vanilla JS + ES modules). Đơn giản, phục vụ tĩnh, service worker trực tiếp.

### Kiến trúc tin cậy (step0 §6)
- App logic là **WASM**, transpile bằng **jco** (`--instantiation`), chạy trong **iframe opaque-origin** `sandbox="allow-scripts"`, CSP `default-src 'none'; connect-src 'none'` (không mạng), module nạp qua **blob** (parent fetch hộ, truyền bytes vào — iframe không tự fetch). Prelude **xoá RTCPeerConnection** trước mọi thứ (F1).
- **SDK trong iframe là code tin cậy** (mình viết, không phải LLM): cấp import pai:os cho WASM, chỉ cấp capability được phép (import không cấp → jco instantiate ném → app không chạy, giống host-test). Storage giữ trong bộ nhớ iframe (opaque origin không persist được), **mirror sang shell** để lưu IndexedDB; giới hạn size kiểm tại SDK.
- Shell nhận diện app bằng `event.source` (không tin nội dung message), validate cây thẻ (guard nhẹ; schema đầy đủ là việc của host-test/M4), vẽ 6 loại thẻ.
- `js/` JS do jco sinh là **đầu ra toolchain tin cậy**, không phải JS do agent dựng app viết (step0 §6).

### [MỞ] / ghi chú
- **App good-app giữ wasi-free** (chỉ import pai:os) để SDK trình duyệt khỏi phải shim WASI. Tránh `format!`/`String` (các path này kéo WASI). Real app ở M3 sẽ cần chốt: hoặc template app wasi-free (no_std), hoặc SDK trình duyệt có WASI shim niêm phong. **Liên quan trực tiếp tới điểm sealed-WASI của M1 — cần chủ máy chốt ở M3.**
- Font: dùng system-ui (Be Vietnam Pro cần fetch mạng, vướng offline + CSP). Hiển thị tiếng Việt vẫn đúng.
- Icon PWA: lúc đầu sinh bằng script thuần Node (`make-icons.mjs`); nay là logo chữ "S" của Shedware, lưu thẳng trong repo (`host-web/icons/`, `host-web/favicon.ico`), script đã bỏ.
- Thêm app `good-app-nostore` (bản clone manifest bỏ storage) để minh hoạ chặn capability.

### Nghiệm thu (tự động, headless Chrome qua Playwright, 9/9 — `make web-test`)
render từ WASM · vòng lặp sự kiện (bấm → on-event → render lại) · notify tới shell · **WebRTC bị gỡ trong iframe app** · storage lưu vào IndexedDB · **capability storage không cấp → app không chạy** · service worker active · **chạy offline từ cache SW**. Việc kiểm trên thiết bị thật (cài PWA, chế độ máy bay, vuốt tắt/mở lại) để chủ máy làm trên điện thoại.

## M3 — orchestrator và luồng tạo/sửa app (2026-11-12)

### Chốt điểm [MỞ] sealed-WASI (từ M1/M2)
- **App theo template `#![no_std]` + `alloc` + `dlmalloc`, wasi-free.** Verify được: app danh sách đi chợ (danh sách động, `String`/`format!` qua alloc) build ra component **chỉ import pai:os**, chạy trong host-test và trình duyệt với đúng các import đó. Orchestrator **từ chối** app có import ngoài capability (kể cả `wasi:*`). → không cần WASI shim ở trình duyệt.

### App-builder cắm được
- Pipeline chung cho **mock builder** (mặc định, deterministic — test/offline) và **`claude -p` thật** (`AGENT=1`). Mock viết `src/lib.rs`+`manifest.toml` từ template (thay TITLE/QUANTITY/notify-hook). Lệnh agent thật ở `builder.mjs#agentArgv`: `--allowedTools Read,Write,Edit,Bash(cargo:*),Bash(wasm-tools:*)`, không truyền đường dẫn khoá.

### Pipeline (step0 §8 M3)
request → worktree từ `template/app-template` → builder → `cargo component build` → **verify** (1) imports ⊆ capability & wasi-free; (2) `host-test fuzz` không trap/schema-lỗi → chọn người ký (app mới hoặc tăng quyền ⇒ **owner**, không thì **agent**) → ký ed25519 `SHA256SUMS` → phát hành + cài vào `host-web/apps/`. Tối đa 3 vòng (cho agent thật).

### Ký & duyệt (step0 §7)
- Khoá `owner`/`agent` ed25519 ở `~/.config/pai-os` (ngoài repo, Claude Code bị deny). **Tiến trình orchestrator** giữ khoá và ký, không phải agent dựng app.
- Duyệt: thiết bị ký `{request_id, bundle_hash, decision}` bằng khoá device (WebCrypto) → orchestrator verify sig device → owner ký. Thiết bị verify chữ ký bundle (WebCrypto Ed25519) trước khi chạy (`host-web/js/verify.js`) — **bundle giả mạo/thiếu chữ ký bị từ chối**.

### [MỞ] / lệch có lý do
- **SQLite**: dùng `node:sqlite` built-in (experimental, không cần dep ngoài).
- **Push dùng SSE** (`GET /events`) thay WebSocket (step0 ghi WS) — dependency-free; đổi sang WS sau dễ.
- **Worktree**: dùng thư mục cô lập `orchestrator/workspace/<id>-<ver>/` + `CARGO_TARGET_DIR` chung (thay git worktree) — đơn giản, cô lập đủ. Ghi nhận.
- **Phát hành ra thư mục local** `orchestrator/registry/` (thay R2) cho bản mock — đổi sang R2 khi đi live.
- **Pairing thiết bị**: `POST /pair` ghi `device.pub` (TOFU cho demo). Production cần owner-gate việc pair.

### Nghiệm thu (tự động — pipeline 13/13, HTTP 5/5, trình duyệt 5/5)
- create "Danh sách đi chợ" → **owner approval** → publish owner-signed → cài vào host-web, chữ ký verify.
- modify "thêm ô số lượng" → **agent-signed, KHÔNG hỏi duyệt**, version 0.1.1.
- modify "nhắc khi thêm" (cần notify) → **có hỏi duyệt** (tăng quyền).
- agent command bị siết tool, không chạm khoá; `.claude/settings.json` deny khoá owner.
- Trình duyệt: app sinh ra verify + render + thêm món chạy; **giả mạo chữ ký → từ chối chạy**; app ký-agent vẫn chạy.
- API: `POST /pair` → `POST /requests` → `POST /approvals` → `GET /registry` chạy thật.

### Chưa làm (cần chủ máy / mốc sau)
- Gọi `claude -p` thật (`AGENT=1`) cần API access; phát hành R2 cần credentials; kiểm trên điện thoại thật.
- Sandbox build-time (chặn `build.rs` đọc fs/mạng) là hardening chưa làm — hiện dựa vào `--allowedTools` + app là WASM không có quyền fs lúc chạy.

## M4 — tự sửa lỗi (2026-11-12)

- **Thiết bị bắt lỗi runtime** (trap/schema) trong host-web: SDK iframe báo `app-error` → shell hiện thẻ **"Đang sửa lỗi…"** và `POST /reports` `{app_id, version, error, events ≤20}` (không gửi nội dung storage).
- **Orchestrator `heal`**: dựng lại app với bug bỏ đi (mock builder đặt `BUGGY=false`), chạy lại verify + `host-test fuzz`, ký **agent** (không đổi quyền), phát hành bản mới. **Chống lặp**: tối đa 2 lần sửa cho cùng `(app, error)` trong 24h (bảng `fixes`), quá thì `escalated` → thẻ báo chủ máy.
- **Tự cài lại**: shell nghe SSE `/events`; sự kiện `version` cho app đang chạy → relaunch với cache-bust (`?b=`) để qua service worker lấy bản mới, verify chữ ký lại rồi chạy.
- CORS mở trên API để thiết bị (khác origin) gọi `/reports` và `/events`.

### Nghiệm thu (orchestrator 6/6, trình duyệt 4/4)
- Cài **bản lỗi cố ý** (thêm món rỗng → trap) → host-test xác nhận trap.
- `heal` → bản sửa 0.1.1, chạy lại host-test với sự kiện thêm-rỗng **không còn trap**.
- Chống lặp: lần 3 cùng lỗi → `escalated`.
- **Trình duyệt**: bấm Thêm (rỗng) → app crash → thẻ "Đang sửa" + báo cáo → orchestrator dựng bản sửa → **thiết bị tự cài lại** → thêm "Sữa" chạy đúng. chủ máy chỉ quan sát.

## M5 — tuỳ biến OS tầng 1 (2026-11-12)

- **Config**: `system/config/tokens.toml`, `home.json`, `rules.yaml` (schema đã có từ M0). `rules.yaml` chỉ dùng trigger/action trong danh mục (pattern trong schema); mỗi action có nhãn rủi ro `safe`/`needs_approval`.
- **`kind: "customize"`** (`customize.mjs`): agent (mock) sửa config → **validate**: schema (ajv) + **độ tương phản ≥ 4.5 (WCAG)** + **cỡ chữ sàn ≥ 12** → ký. Config bình thường ký **agent**; rule có action `needs_approval` (vd `notify.post`) hoặc đụng `system/policy` → **owner**. Publish `config.json` + SHA256SUMS + SIGNATURES vào `host-web/system/`.
- **Thiết bị áp dụng** (`host-web/js/theme.js`): verify chữ ký config (và **từ chối nếu `touchedPolicy` mà không có chữ ký owner**), áp tokens vào CSS vars + cỡ chữ gốc; **rule engine** chạy action khi trigger (vd `airplane.on → theme.set("night")` đổi sang preset tối hơn/chữ to hơn) với **Hoàn tác một bước**.
- Push qua SSE `config` → thiết bị tải lại config + áp ngay.

### [MỞ] / ghi chú
- Rule action `player.*`/`notify.*` là dịch vụ OS (ngoài phạm vi web Bước 0) — engine chỉ thực thi `theme.set`.
- Undo hiện là client-side (quay token trước ngay). `git revert` phía orchestrator để lại khi nối R2/history thật.

### Nghiệm thu (orchestrator 8/8, trình duyệt 4/4)
- "lên máy bay thì tối hơn, chữ to hơn" → rule+preset, **ký agent**, áp dụng; trình duyệt: `airplane.on` → chữ 16px→20px + nền tối hơn, **Hoàn tác** quay lại.
- Rule dùng action `needs_approval` → **hỏi duyệt** (owner).
- Sửa `system/policy` → **owner only** (agent bị từ chối); thiết bị **từ chối** config đụng policy ký-agent.
- Validate chặn tương phản thấp và cỡ chữ quá nhỏ.

---

## Tổng kết Bước 0 (M0–M5 xong, 2026-11-12)
Tất cả mốc đã làm + kiểm tự động. App theo template **no_std wasi-free**.

### Builder thật đã bật được (2026-11-12)
`AGENT=1` dùng `agentBuilder` gọi `claude -p` trong worktree (siết tool, không chạm khoá, đọc `template/CLAUDE.md`). **Đã verify**: yêu cầu tự do "App đếm số" → agent viết một app **counter thật** (key `count`, nút +/−, wasi-free, chỉ import ui/storage/log) → build + verify + fuzz qua → chờ duyệt. Tên/id app rút gọn từ mệnh đề đầu của yêu cầu. Ô "Gửi" trong PWA + nút Duyệt (khoá device WebCrypto) đã nối (`host-web/js/device.js`), chạy trọn trong PWA.
Còn lại để production: phát hành R2 (thay `orchestrator/registry/` local), kiểm trên điện thoại thật.

## Master AI — bộ não điều phối (ĐỀ XUẤT, chờ duyệt) (2026-11-13)

Phác kiến trúc nâng OS lên mô hình **master AI điều phối**: xem `docs/master-ai.md`.
Ý chính: **master gọn** (1 lượt `claude -p` trả JSON, không tool, không chạm khoá)
*hiểu & quyết định* → gọi **tool tất định** → tool mới launch **builder Claude Code**
thi công. Thẩm quyền (ký/cấp quyền/duyệt) vẫn khoá cứng, không giao AI. Stateless,
ngữ cảnh nạp từ DB mỗi lượt. Thay luật đoán-từ-khoá ở PWA bằng định tuyến của master.
Lộ trình MA0 (nền sửa app: lưu source per-version + seed modify) → MA1 (master loop)
→ MA2 (trí nhớ hội thoại) → MA3 (tinh). **Chưa code; chờ chủ máy chốt các mục mục §11.**

## Lớp entity tối thiểu, local-first (ĐỀ XUẤT, chờ duyệt) (2026-11-13)

Phác lát cắt tối thiểu của `data-model.md`: xem `docs/design/entity-layer.md`. Ý chính: đổi
"mỗi app một kho riêng (`storage="own"`)" → "một kho entity chung có kiểu, app là lăng
kính xin quyền **theo kiểu**". Nguồn sự thật = **orchestrator node:sqlite trên laptop**
(local, không cloud/R2); thiết bị = lăng kính + cache offline qua shell (sandbox giữ
nguyên). Master nhớ bằng entity (D6), bỏ bảng `conversation` của MA2. Entity layer là
substrate tổng quát; Understand/adapter/R2/index là *writer/mốc sau* cắm lên cùng lớp,
không chặn. Lộ trình E0 (hợp đồng: entity/oplog/type schema + `data`/`scratch` WIT) → E1
(kho canonical + API) → E2 (lăng kính thiết bị, chuyển app đi-chợ) → E3 (master nhớ bằng
entity). **Chưa code; chờ chủ máy chốt + §7 câu hỏi mở.**

## E0 — hợp đồng lớp entity (2026-11-13)

Hợp đồng-only, **không runtime**, **không phá M0/M1** (make check vẫn xanh, 63 ví dụ 0 lỗi).
Thêm: `contracts/schema/{entity,oplog,type}.schema.json`; interface `data` + `scratch` trong
`world.wit` (CHƯA import vào `world app` để host-test M1 vẫn build — wiring ở E1/E2);
`[capabilities.data]` + `scratch` (tùy chọn, không phá manifest cũ). Ví dụ ≥3 miền (note/invoice/track).

### Bài kiểm tra ba miền cho phần tử lõi (mục 0.3 data-model)
- **`type` + type registry:** tài liệu (`document_revision`), tài chính (`invoice`), media (`track`) — ba miền đều cần dữ liệu có kiểu. Lõi mù-kiểu, kiểu là dữ liệu.
- **`provenance.created_by`:** ảnh (import hay app nào tạo), nghiên cứu (trích từ nguồn), vận hành DN (ai nhập hoá đơn). Nguồn gốc cần ở mọi miền.
- **oplog chỉ-thêm + `inverse`:** tài chính (hoàn tác sửa số tiền), dạy-học (sửa điểm), lịch-việc (dời lịch). Hoàn tác/lịch sử phổ quát.
- **`links` (part_of/refers_to/derived_from):** tài liệu (revision part_of project), media (track part_of album), đọc (note refers_to nguồn).
- **Kiểu lõi file/note/utterance:** mọi miền có tệp, có ghi chú tự do, có hội thoại người↔trợ-lý.
- **`capabilities.data` theo kiểu:** mọi miền đa-app chia sẻ (tài chính: 2 app đọc `invoice`; media: player+stats đọc `track`; vận hành: giá-vốn + định-giá đọc `invoice`).

Mỗi phần tử ≥3 miền không liên quan → thuộc lõi, không bó vào một ca.

## Vỏ OS: tiling workspace do LLM quản (ĐỀ XUẤT, chờ duyệt) (2026-11-13, bản mới)

chủ máy chốt "chưa dùng được" = **mặt tiền OS còn trống + thô**. Sau khi dựng mock, chốt hướng
**tiling window manager** (không phải home-screen điện thoại). Spec (đã viết lại): `docs/design/shell.md`.
Nguyên tắc: mọi thứ là **PANEL linh hoạt** (kéo/ẩn/resize/dock, đổi cột↔hàng); **bố cục+giao diện =
DATA** (workspace/panel/theme/nền = entity+tokens) nên **master và kéo-thả cùng sửa**; **một chỗ trò
chuyện = panel "Máy"** (dock phải/dưới/ẩn); **màn hình chính = một workspace** (home ambient: nền+theme+
widget nhẹ; work: tiling lens); **widget = tile compact** (lens khai báo type+query, KHÔNG build); LLM =
WM hiểu ý định + **nối tile qua data** + **sinh tile tạm**; vòng đời FREE vì data tách khỏi app. Mock =
seed mặc định, master custom lại tất cả. Lộ trình: **S1** panel+layout-as-data+chat-là-panel+polish →
**S2** workspaces+widget → **S3** nối-qua-data+tile-tự-sinh → **S4** bản điện thoại rút gọn → **S5** self-update
(phase riêng: versioning+build cô lập+swap nguyên tử+rollback+owner duyệt; shell trước). Mock artifact:
tiling v3 (home ambient + work tiling). §câu-hỏi-mở: split-tree vs free-drag; mẫu widget; widget ghi được
ko; nền ảnh/gradient; ranh giới self-update. **Chưa code; bắt đầu S1 khi chủ máy duyệt.**

## Capability `ai`: app gọi LLM qua host (ĐỀ XUẤT, chờ duyệt) (2026-11-14)

chủ máy hỏi app build có gọi được LLM khác (không chỉ Claude) + key có cần vault local không-gửi-trong-request.
Spec: `docs/design/ai-capability.md`. Chốt hướng: app KHÔNG tự gọi (khoá mạng) — gọi `pai:os/ai.ask(prompt)`, host
(orchestrator) gọi provider hộ, async qua on-event. **Provider-agnostic**: app chỉ xin tier, owner cấu hình
provider/model (claude-cli mặc định không key / API provider / …). **Vault local**: key chỉ ở VM
(`~/.config/pai-os/secrets.json`, 700, deny-list như owner.key), KHÔNG vào bất kỳ request nào — orchestrator
đọc tại chỗ; owner đặt key trực tiếp, master không thấy. Owner duyệt từng app (gained `ai` → owner sign) + trần
token/tần suất mỗi app. Prompt-injection: gọi no-tools. BỎ model local (máy yếu). Lộ trình A0 hợp đồng → A1 host
+provider+vault → A2 device+app demo → A3 tinh (trần token/stream). §9 câu hỏi mở (tier cố định?, trần số-lần vs
token, stream, default claude-cli). **Chưa code; chờ chủ máy duyệt.**

## View layer: app freestyle giữ nguyên WASM brain (ĐỀ XUẤT, chờ duyệt) (2026-11-14)

chủ máy chê app lặp một kiểu UI = low-code, không freestyle như AI gen. Spec: `docs/view-layer.md`.
**Phát hiện lật ngược luận điểm:** build Rust KHÔNG chậm — cold cả pipeline ~1.3s (compile 0.8s); "5 phút" là
LLM viết Rust. Nên web-JS tier không nhanh hơn thật → bỏ. Cảm giác low-code đến từ **vocabulary view mỏng**
(card tree + 1 CSS ở shell), KHÔNG phải WASM. Hướng chốt: giữ app là **WASM brain** (fuzz được, giới hạn cứng,
caps tĩnh), nhưng app phát **view HTML/CSS tự do dưới dạng node-tree JSON** (`view.present(doc)`, song song
ui/canvas); **SDK trong iframe** sanitize bằng allowlist (construct-không-parse, không innerHTML, strip on*) rồi
dựng DOM. Tương tác vòng về `on-event` → `view.present` lại; **app KHÔNG chạy JS**. Mấu chốt bảo mật: card vẽ ở
**shell (parent origin)** — HTML tự do ở đó mà sanitizer lỗi = chiếm OS; nên view vẽ **trong iframe của app**
(opaque origin, CSP `default-src 'none'`, không mạng/parent) → bán kính nổ = iframe của chính nó. Giữ nguyên:
sandbox+CSP, capability model, signing, giới hạn WASM, fuzz (#2). Trust-critical mới = renderer+CSS-sanitizer
(nhỏ, allowlist, fuzz). tier mới `"view"` chọn trong manifest; registry thêm 1 dòng (always). §11 defer: link
ngoài, audio/video, lib `os-*`, patch-view. **ĐÃ BUILD + verified** (2026-11-14): world.wit+view.schema+manifest
enum+registry(1 dòng)+sdk renderer/sanitizer+sandbox(img-src data:)+app.js tile+host.rs view::present+fuzz. App
mẫu `nhip` (template view-nhip) render thật trong Chrome, click vòng về WASM. Verified: contracts 69, pipeline 15,
master 19, entity 19, host-test 7 + fuzz 200 sạch, browser smoke 6/6. **Builder ĐÃ sinh view mặc định**
(2026-11-14): non-game → tier view (template view-template, viewPrompt dạy node-tree/CSS/action/freestyle); game →
canvas giữ nguyên; modify giữ tier qua manifest; installToWeb đọc tier từ manifest.toml đã build. mockBuilder
tier-aware → pipeline test build/fuzz/install view app thật. **Còn defer**: agent sinh app freestyle thật (viewPrompt
đã có, chạy qua `claude -p` lúc master tạo app) — chưa demo e2e với LLM thật.

## Vá 2 vết nứt stress-test lộ ra (ĐÃ LÀM, 2026-11-14)

Stress test ORBITAL (agent Sonnet `claude -p` tự viết 569 dòng no_std Rust N-body, build/fuzz/sign/install trong
276s, render canvas 2D thật) lộ 2 vết nứt **trong orchestrator** (không phải chất lượng app — Opus không sửa
được). Gốc chung: vẫn dùng dò-từ-khóa `specFromRequest` để đoán trước tier+caps thay vì tin model + đọc fact từ
cái đã build (đúng anti-pattern đã chốt). **Đã vá:**
1. **Master chọn surface** thay cho regex keyword. create_app thêm `surface:"view|canvas"`; master.mjs dạy
   view=UI/app tự thiết kế HTML/CSS, canvas=vòng animation; server thread `surface` → specFromRequest honor nó,
   keyword chỉ còn là FALLBACK. (Trước: "mô phỏng hệ mặt trời" không khớp regex → route nhầm sang view.)
2. **Caps đọc từ manifest.toml đã build** (single source of truth). `parseManifestCaps` trong capabilities.mjs;
   buildVerify/roundBuild set `spec.capabilities = parseManifestCaps(worktree/manifest.toml)` ngay sau builder →
   verifyImports ép imports ⊆ caps app TỰ KHAI; sensitive gain vẫn cần owner duyệt (requiredSigner). Đóng seam
   spec-vs-manifest. CHỨNG MINH: orbital.wasm import `storage` nhưng manifest khai `storage=false` → giờ
   verifyImports trả `ok:false violations:[storage]` (trước đây lọt vì spec nói own). Agent giờ buộc phải khai
   đúng cái nó dùng. Verified: master 19, pipeline 15, entity 19, contracts 69 vẫn xanh.
Ghi chú: orbital đang cài là artifact dựng dưới luật CŨ (manifest.json storage="own" lệch manifest.toml) — vẫn
chạy; dựng lại sẽ bị ép khai đúng. Chưa đổi PAI_AGENT_MODEL sang opus (để dành khi lộ nhiều vấn đề hơn).

## Capability `net`: app lấy dữ liệu ngoài qua host (ĐÃ LÀM + verified end-to-end, 2026-11-14)

Bám đúng khuôn `ai` (host gọi hộ, async qua on-event, owner duyệt, key/mạng không vào app). App gọi
`net::get(url)` → request-id; đáp qua on_event {source:"net",status,body|error}. `orchestrator/integrations/net.mjs`:
**https-only**, host phải nằm trong allowlist owner duyệt ([capabilities.net] hosts=[...]), key tùy-host đọc từ
vault (secrets.json `net:<host>`) tiêm header — không vào request/response, cap số lần/ngày (net_usage). net là
**sensitive** → gained → owner sign. Phủ khắp: world.wit interface+import, manifest.schema, capabilities.mjs
(registry 1 dòng + parseManifestCaps), net.mjs, server handleNetGet+/net/get, db net_usage, sdk/sandbox/app.js
bridge, host.rs stub+linker, bundle.rs NetCap, builder prompt (view+card). **Test B (agent thật):** `claude -p`
Sonnet dựng app "ti-gia" (view) trong 244s — **TỰ KHAI** [capabilities.net] hosts=["frankfurter.app"], pipeline
honor (Fix 2): wasm import net, manifest.json có net, **signed_by=owner** (sensitive gain gated). Render browser:
hiển thị tỉ giá LIVE (EUR 0.9048/JPY 160/GBP 0.7560 khớp API, ngày 2026-11-13). /net/get verified: data thật +
chặn host ngoài allowlist. Verified: contracts 70, pipeline 15, master 19, entity 19, host-test 7 + net.mjs unit
(allow/block/https). Defer: POST/headers, per-host key demo, streaming. Chốt nhóm B luôn (agent-view thật +
acceptance net qua fuzz pipeline).

## Proactivity: làm-ngầm overnight, KHÔNG surfacing (ĐỀ XUẤT, 2026-11-15)

chủ máy: reminder kiểu cron (Muse/GPT) dở vì push theo lịch bất kể context → sai lúc/cũ/không liên quan; và chưa
biết tình huống nào nên xuất hiện. Nhưng tự build/cập nhật/cải thiện app+UI thì không cần chú ý → làm overnight
lúc usage thấp. Chốt: **tách 2 loại proactive** — surfacing (để dành, nếu làm thì pull-theo-context không
push-theo-lịch) vs **background self-improvement (build cái này)**. Spec: `docs/design/overnight-improver.md`. Trên nền
job-system non-blocking + registry versioning (rollback free). Candidate = app có tín hiệu cùi (errored
reports/fixes, tier cũ, user than, stale) — không churn app ổn. **Apply A/B (chủ máy chốt):** A=auto-apply cho
heal/polish (versioned + hoàn-tác + changelog sáng); B=bản nháp duyệt-sáng cho thay đổi lớn (đổi tier, đổi hẳn
UI). Sensitive-cap gain vẫn luôn chờ owner; không đụng data destructive. Surfacing duy nhất = **changelog sáng
kiểu pull** (Giữ/Hoàn-tác/Duyệt). Cần **profile/preference** dẫn hướng (nếu chưa có thì làm bảo thủ: chỉ
heal+polish nhẹ). Phase: 1) scan read-only + manual `improve <app>` 2) A-path auto cho errored 3) scheduler idle
+ budget 4) B-path nháp 5) profile feed. **Chưa code; Phase 1 an toàn để build trước.**

## S5 shell self-update: master đổi được cả bộ khung OS (ĐỀ XUẤT, 2026-11-15)

chủ máy hỏi master đổi được gì trong layout + có redesign kiểu iOS được không. Hiện: chỉ re-skin (theme/nền) +
sắp xếp (widget/workspace) qua data; KHÔNG đổi cấu trúc chrome (code host-web cứng). Redesign thật = master tự
viết lại code shell = **S5**. Spec: `docs/design/shell-self-update.md`. Ràng buộc cốt lõi: **shell là mặt phục hồi** —
shell hỏng thì mất luôn chỗ để cứu, nên không dựa vào "master sẽ sửa". Thiết kế: **tách kernel bất biến** (sandbox/
sdk/verify/store/pairing/api/SSE/SW + safe-mode UI — không bao giờ regen) **vs presentation regen được** (chrome
DOM + layout/render trong app.js + css), nối qua **API `OS.*` ổn định**. Presentation = **versioned artifact**
(như app), kernel boot bản active, giữ bản cũ → rollback. **Phục hồi 3 lớp:** boot health-check (new presentation
không `OS.ready()` trong N giây → tự revert last-known-good) → last-known-good → **safe-mode UI nhỏ trong kernel**
(luôn chạy, liệt kê version để rollback; ép vào bằng `/?safe`). **Duyệt:** preview trước khi swap + **owner ký bắt
buộc** + luôn staged (B-path, không bao giờ tự áp, kể cả overnight). **Trust (thẳng):** presentation là code TIN
CẬY (full shell privilege, không sandbox được vì nó LÀ UI) → phòng thủ = duyệt + phục-hồi-được + ký, KHÔNG phải
cô lập; kernel giữ device key + verify, presentation không làm yếu được. Shell STATE (theme/workspace/session) là
data tách khỏi code → redesign giữ nguyên dữ liệu. **Phase:** 1) tách ranh giới kernel/presentation (refactor,
prereq) 2) versioned presentation + rollback + safe-mode (de-risk lớn — shell recoverable trước khi master đụng)
3) `redesign_shell` + preview + owner duyệt + auto-revert 4) overnight shell polish (luôn staged). **Chưa code;
Phase 2 là de-risker nên làm trước; KHÔNG build master-redesign trước khi có ranh giới + phục hồi.**

## Phiên 2026-11-16 — R2, files, builder tin cậy, tự chủ đêm (ĐÃ LÀM)

Nhiều mảng build + verify trong một phiên. Bản đồ doc: `docs/README.md`.

- **R2 + backup + restore** (`r2.mjs`, `backup.mjs`, `scheduler-backup.md`): client S3
  SigV4 tay, creds ở vault. Backup hằng ngày ghi local + **upload R2**; `restoreInto`
  dựng lại vào DB trống. Verified round-trip thật (snapshot→R2→restore khớp). Đóng rủi ro
  "mất VM mất sạch".
- **Capability `files`** (`file.mjs`, `files-capability.md`): blob R2 cho app. Cô lập:
  **sân riêng `apps/<id>/`** (host gán theo danh tính người gọi, app không giả danh được)
  + **ngăn chung `shared/<type>/`** (buộc vào entity type, owner cấp read/write). **Xoá app
  = nuke sân riêng** (chủ máy chốt), shared sống độc lập. sensitive → owner ký. Builder đã được
  dạy khai `[capabilities.files]`.
- **Nạp & hiểu file** (`file-ingest.md`): shell 📎/kéo-thả → `/upload` (device-signed, 25MB)
  → R2 `uploads/<id>` + entity `file`. **Index lúc nhận** (`describeFile`, sonnet): ảnh=vision,
  doc=đọc → lưu `summary`+`tags` → **tìm theo nội dung dù tên vô nghĩa**. Xem lại: view 📁 +
  `/file/blob/:id` (ảnh render ở **shell**, không dính 256KB/base64 của view-app). Master:
  `read_file` (xử lý), `show_file` (gửi đúng 1 file khớp summary), `open_files` (lưới). Verified:
  random.txt-thuế → index đúng; blob byte-exact.
- **Builder tin cậy** (`builder.mjs`, `pipeline.mjs`): bỏ **chém wall-clock 5 phút** (của mình,
  không phải Claude Code) → **idle-timeout** (im 5' = treo thật → giết, trả slot; không hạn giờ
  cho việc khoẻ) qua `--output-format stream-json`; **đẩy tiến độ thật** ("chạy: cargo build").
  **Retry kèm lỗi cụ thể** (một worktree, re-prompt với log compile/import/fuzz thay vì dựng mù)
  + **nâng opus lần cuối** (`PAI_AGENT_MODEL_HARD`). Build nền → master không bị chặn; timeout chỉ
  giữ 3 build-slot sạch.
- **Tự chủ đêm — overnight-improver Phase 2** (`server.runNightly`, `overnight-improver.md`):
  scheduler job `nightly` (ghim 03:00 + catch-up) scan → cải thiện top 2 qua pipeline (fuzz gác)
  → self-review → log → gợi ý declutter (không tự xoá). `POST /improve/run` chạy tay. **Kernel-only**
  (luôn chạy bất kể master). Chưa auto-rollback (fuzz chặn crash; critic vision nhiễu; version giữ
  lại cho revert tay sau).
- **Master — trí nhớ & thành thật** (`master-ai.md`): cửa sổ hội thoại **12 → 30 lượt**; chốt giữ
  **stateless + nạp-lại-từ-entity** thay vì session CC sống (CC lo nén/nối, OS chỉ tự giữ bộ-nhớ-chung
  ở entity; không tự viết summarizer = không reinvent compaction). **Quy tắc từ-chối-thành-thật**
  (nguyên tắc, KHÔNG liệt kê ca): việc nào không tool làm được → nói thẳng, không giả vờ. Tool mới:
  `read_file`/`open_files`/`show_file`/`remove_widget`.
- **Sửa lỗi live:** (a) `remove_widget` — `add_widget` không có nghịch đảo; widget tách khỏi app cùng
  tên nên `delete_app` không đụng. (b) `delete_app` id sai/bịa giờ **báo hụt** ("không thấy app") thay
  vì giả thành công; master buộc **dùng id CHÍNH XÁC** từ danh sách.

### Hoãn có chủ đích (ghi để khỏi quên)
- **Widget tự do** = mini view-app làm widget (shell feed time/data). Giữ widget ở mức lăng-kính-khai-báo;
  freestyle thì là app cửa sổ. (chủ máy: giữ tạm.)
- **App đọc được uploads**: đổ uploads vào `shared/<type>` + files-cap trả base64 (option 3).
- **Distill bộ nhớ dài hạn** + **`revert_app`/auto-rollback** + **proactivity surfacing** (pull-theo-ngữ-cảnh).
- **S5 shell self-update** (spec xong).

## S5 — siết spec trước khi build (ĐỀ XUẤT, 2026-11-16)

chủ máy hỏi kỹ về rủi ro của S5 (master viết lại vỏ OS) → spec `shell-self-update.md` được
**hardened**, chốt trước khi code:
- **Ranh giới = quyết định SECURITY, không chỉ chống-sập.** Kernel bất biến giờ gồm thêm:
  **ô chat (đường ra lệnh) · device key + ký · UI duyệt/confirm · recovery/safe-mode** —
  ngoài sandbox/verify/store/pairing/api/SSE/SW. Presentation regen được chỉ còn phần
  **không đặc quyền** (render chrome/home/widget/theme). Nguyên tắc: security/recovery/
  command-surface → kernel.
- **OS.ready() chỉ là liveness** (boot không crash), KHÔNG chứng minh UI dùng được → thêm
  **health-check theo MỐC** (ô chat tồn tại + on-screen). Vì ô chat ở kernel nên "mất khung
  chat" bất khả thi về cấu trúc; anchor check là defense-in-depth.
- **Thang cứu 3 bậc:** auto-revert (fail health → lùi bản good) → **safe-mode** (`/?safe`,
  kernel) cho rollback HOẶC **repair-agent** (orchestrator đọc→vá→build→check) → **sàn
  dev-ship** (git, luôn good). Repair-agent chỉ là tùy chọn best-effort, luôn backstop bằng
  rollback tất định. Orchestrator = backstop không-bao-giờ-brick (shell chỉ là client).
- **Security = GIỚI HẠN QUYỀN, không phải review** (không audit được code LLM sinh qua
  preview): ký chỉ qua `OS.confirm` do kernel vẽ + cử-chỉ-owner-thật (regen không giả chữ ký
  được) · **CSP connect-src khoá về orchestrator** (không tuồn data) · áp-regen là hành động
  kernel-gated owner-ký. Dư: **phishing** (presentation vẽ UI lừa m bấm confirm thật) — giảm
  bằng dialog kernel nói rõ ký gì, không diệt sạch. Blast radius còn lại = "mặt tiền xấu" (lùi
  được), không phải trộm data/giả chữ ký.
- **Trade-off chốt:** an toàn ↔ phạm vi tự-sửa — nhốt càng nhiều vào kernel thì master tự-sửa
  càng ít + cái đó chỉ dev đổi. Không có OS tự-redesign-mọi-thứ. Thực dụng: data-driven cho
  cái thường, S5 cho tái cấu trúc hiếm.
- **Thứ tự build (KHÔNG đảo):** Phase 1 tách ranh giới (+ đẩy chat/ký/duyệt/recovery vào kernel
  + khoá CSP) → Phase 2 versioned + rollback + safe-mode + health-anchors (de-risker) → Phase 3
  `redesign_shell` (preview + owner-ký + auto-revert + repair-agent) → Phase 4 overnight polish
  (luôn staged). KHÔNG trao bút cho master trước khi có lưới. **Chưa code.** Có bản đồ quyền sửa
  (artifact "edit-map") cho cái nhìn tổng.

## S5 — Phase 1 + 2 ĐÃ LÀM (biên kernel/presentation + versioned + recovery) (2026-11-16)

Làm 1–2 liền theo thứ tự đã chốt. Không trao bút cho master (Phase 3). Verify đầy đủ headless.

### Phase 1 — tách ranh giới kernel/presentation (refactor, KHÔNG đổi hành vi)
- **`host-web/js/kernel.js` (MỚI, bất biến)** xuất `OS.*`: `api`, `getShellState`, `shellQuery`,
  `shellCommit`, `launchApp`, `verifyBundle`, `pairDevice`, `rePairDevice`, `subscribe`,
  `confirm` (dialog kernel tự vẽ inline-style → `deviceSign`, chỉ ký khi chủ bấm thật),
  `sign`, `boot`, `ready`, `presVersions`, `activePresId`, `setActivePresentation`.
- **`app.js` giờ là PRESENTATION** (regenerable): chỉ gọi `OS.*`, KHÔNG còn import trực tiếp
  `sandbox`/`verify`/`device`/`store`; 4 chỗ `deviceSign` → `OS.sign`; SSE → `OS.subscribe`.
  Ký được dồn qua kernel → presentation (kể cả bản master sinh sau) KHÔNG giả được chữ ký chủ.
- **Hoãn khoá CSP connect-src**: phụ thuộc origin triển khai (chạy LAN qua IP/localhost giờ).
  Ghi nợ cho Phase 3 khi chốt origin. Lớp an toàn chính (ký qua kernel) đã có.

### Phase 2 — presentation có version + con trỏ active + health-check + auto-revert + safe-mode
- **Con trỏ active + registry** (localStorage `pres.active` / `pres.versions`), baseline (app.js
  dev-ship) luôn `good` = **sàn bảo đảm**. STATE (theme/workspace/widget) vẫn là data, tách khỏi
  code presentation → đổi bản không mất bố cục.
- **Kernel cầm boot**: `index.html` → `boot.js` → `OS.boot()` nạp bản active bằng **chèn thẻ
  `<script type=module>`** (KHÔNG dùng `import()` — tôn trọng luật no-dynamic-import), chạy
  health-check: presentation phải gọi `OS.ready()` trong `READY_MS` (mặc định 10s) **và** qua
  **anchor check** (tồn tại `#os`/`#say-input`/`#stage`; chỉ kiểm tồn tại, không kiểm hiển thị vì
  dock-hidden ẩn thanh lệnh hợp lệ). `OS.ready()` là *liveness*, anchor là phòng-thủ-chiều-sâu.
- **Auto-revert**: lỗi (timeout / script onerror / thiếu anchor) → lùi con trỏ về lastGood/baseline
  rồi reload; lặp quá `MAX_ATTEMPTS` (2) → **safe-mode UI** (kernel tự vẽ, vào được qua `/?safe`),
  liệt kê bản + trạng thái + nút rollback. Repair-agent (spec §4) để Phase 3.
- **Verify**: `e2e/s5-recovery.mjs` 6/6 (404→revert, ready-timeout→revert, safe-mode hiện,
  rollback về shell thật, boot thường qua boot.js). `e2e/shell-smoke.mjs` 10/10 (boot gián tiếp
  không vỡ; theme-by-chat + gradient chạy qua `OS.subscribe`). 3 suite orchestrator xanh. SW v42.
- **Bài học test**: Playwright `addInitScript` chạy lại MỖI lần reload → ban đầu nó ghi đè
  `pres.active` về bản hỏng sau mỗi auto-revert (kernel lùi đúng nhưng bị seed đè → lặp vào
  safe-mode). Sửa: chỉ seed con trỏ khi vắng. (Kernel KHÔNG có bug — chính nó chứng minh revert đúng.)

## Tool-as-capability — master tự đề xuất động-từ OS mới (ĐỀ XUẤT, 2026-11-16)

Nảy từ câu hỏi của chủ máy: master đề xuất tool được, nhưng *làm sao biết chính xác code tool làm gì?*

- **Khung chốt:** "biết code làm gì" là bài toán vô phương với code LLM sinh (halting + ác-giấu) —
  đúng bức tường S5. Câu đúng: **"code với-tới được gì, chủ đã duyệt chưa"** (tất định). → tool
  KHÔNG được là free code trong orchestrator (nơi đặc quyền nhất: vault/ký/DB/net/fs), mà phải
  mang **hình dạng capability**: khai báo → confined (WASM sandbox + `imports ⊆ khai báo`, tái dùng
  `host-test` + `capabilities.mjs`) → **chủ ký BẢN KHAI BÁO**, không ký implementation.
- **Khác app ở 2 điểm:** tool do *master gọi kèm tham số* (không phải user mở UI), và mục đích
  thường là *effect* (ghi entity / net host-mediated / ai), không phải view. Host vẫn làm hộ net/ai/
  files bằng key vault y như app — tool không thấy key.
- **Khai báo gồm 2 nửa:** (1) hợp đồng gọi — `input` JSON-schema (suy ra nhánh `validatePlan`),
  `when`, `confirm`, `mode`; (2) khai quyền — `capabilities` (shape `parseManifestCaps`), `secrets`
  (theo *class*, không giá trị), `effects` (reads/writes-entities/network/sends-external/spends/signs).
  SUY RA: `sensitive` (→ owner ký cài + confirm mỗi lần), `imports` (⊆ khai báo).
- **Hai tầng:** compose quyền sẵn có → tự sinh + bound + chủ duyệt khai báo nhỏ. Cần **quyền
  thế-giới-thực MỚI** (class secret mới: SMTP/thanh toán/calendar) → **ranh giới tin cậy, dev thêm
  primitive** (1 dòng `CAPABILITIES` + host impl). Không auto-cấp.
- **An toàn = bó quyền, KHÔNG tin lời khai:** `summary`/`when` model viết → có thể nói dối ý định;
  quyết an toàn chỉ dựa `capabilities`+`secrets`+`effects` (phần sandbox ép). Cổng cứng giữ nguyên
  bất kể code: net→allowlist, signs→cử-chỉ-chủ (OS.confirm của S5), vault không lộ.
- **Dư lượng thật:** trong kênh đã-cho-phép vẫn tuồn được (giữ `hosts`/`data` hẹp); phishing qua
  OS.confirm (bounded, chấp nhận như S5).
- **Phase:** 1) runtime tool = artifact capability (invoke/return headless, WASM, imports⊆khai báo);
  2) khai báo + pipeline cài có owner-ký; 3) `propose_tool` (dev/trust-gate → agent viết impl →
  gate tất định + dry-run mock → chủ ký khai báo → cài vào `TOOLS`); 4) primitive mới theo nhu cầu
  (dev). KHÔNG trao `propose_tool` trước khi có runtime + install bị-bó. **Chưa code** — spec
  `docs/design/tool-capability.md`.

## S5 — Phase 3a ĐÃ LÀM (nền refactor + sàn an toàn cho redesign_shell) (2026-11-16)

Chốt với chủ máy: phạm vi regen = **tầng 0-2** (style + home + chrome điều hướng); **giữ
window-manager/tiling làm core** (đã cho trải nghiệm desktop quen: resize/move/auto-tile, và
là loại bug *lọt health-check*). Chia Phase 3 làm 3a (nền, đã làm) + 3b (pipeline regen, tiếp).

- **Mô hình 3 lớp** (siết từ 2 lớp của spec gốc): **kernel** (an toàn/recovery/command) ›
  **presentation-core** (`app.js`: window-manager, mounting, chat, SSE, boot, data — ổn định,
  dev giữ, KHÔNG regen, nhưng KHÔNG phải sàn an toàn) › **presentation-skin** (`skin.js`+
  `style.css`: chrome/rail/stage/home/widget-layout — master regen được). Chỉ skin bị regen.
- **(a) `OS.mountCommandBar`:** ô nhập lệnh do kernel sở hữu; skin chỉ *đặt chỗ* (`#cmd-mount`),
  kernel giữ submit (Enter+nút) + inline display-guard (skin CSS không `display:none` được).
  anchor check giờ hỏi handle của kernel → "mất ô chat" là bất khả theo cấu trúc; anchor thành
  phòng-thủ-chiều-sâu. Giữ id `say-input`/`.snd` để CSS skin style như cũ.
- **(b) Khoá CSP `connect-src`** (`serve.mjs`, đặt trên document HTML): `'self' + same-host
  any-port` (http/https). Chặn exfil sang HOST khác (mối đe doạ thật), nhưng sống với mọi port
  dev/LAN/custom (orchestrator :8790 + skin version từ orch ở 3b vẫn tải). `script-src` phải
  thêm `'unsafe-inline' 'wasm-unsafe-eval' blob:` vì iframe sandbox dùng srcdoc (thừa kế CSP
  trang cha) và đã tự cô lập (`default-src 'none'`, `connect-src 'none'`); host-allowlist vẫn
  chặn script host lạ, inline không cho skin (vốn là module JS) thêm quyền — exfil vẫn bị
  connect-src chặn. Chứng minh: e2e fetch sang host lạ → `securitypolicyviolation` connect-src.
- **(c) Tách core/skin:** `skin.js` xuất `initSkin(core)→{applyChrome,renderRail,renderStage}`,
  render dựa trên `core` services (getShell/getWorkspaces/activeWs/switchWs/doPurge/
  clearWidgetApps/mountWidgetApp/shellQuery/shellCommit/sysCard). Biến "regen chỉ chạm 0-2" từ
  lời-dặn thành **ép-buộc-module**: regen thay `skin.js`+`style.css`, không đụng core.
- **Verify:** shell-smoke 10/10, s5-recovery 7/7 (+ check CSP chặn exfil). SW v44.
- **Còn nợ cho 3b:** cơ chế **preview** (app/data thật vs mock — chủ máy chưa chốt), lưu/serve skin
  version ở orchestrator (`registry/presentations/{ver}` → URL cho kernel nạp), master intent
  `redesign_shell`, owner-ký apply, repair-agent. KHÔNG trao bút (3b) trước khi có đủ.

## S5 — Phase 3b ĐÃ LÀM (pipeline redesign_shell, builder mock) (2026-11-16)

chủ máy chốt: (1) preview = iframe shell con cùng origin + data/app THẬT; (2) cái được version-hoá
là **skin** (core luôn bản dev, kernel vẫn gác core). Làm phương án "mock trước": dựng trọn
pipeline tất định bằng mock skin-builder, agent viết-skin thật ráp sau.

- **3b-1 (core nạp skin):** `skin.active`/`skin.versions` (localStorage), baseline (`skin.js`
  static import) = sàn. Skin master nạp bằng URL (đăng ký `globalThis.__PAI_SKIN`, clear trước
  mỗi lần nạp để global cũ không giả mạo). Lỗi nạp/build skin active → revert con trỏ về
  baseline + reload (gương Phase 2 một tầng dưới). `?skin=<id>` preview KHÔNG đổi con trỏ.
  Test `e2e/s5-skin.mjs` 5/5.
- **3b-2/3 (orchestrator):** `skin-builder.mjs` `buildSkin()` — **mock** dẫn xuất skin tự-chứa
  từ baseline (baseline không import gì nên tự nó là skin hợp lệ) + đăng ký global + tweak lời
  chào để preview khác; lưu `registry/presentations/{id}/skin.js`. `server.mjs`: `startRedesign`
  (build, KHÔNG auto-apply, báo qua SSE `skin`), dispatch `redesign_shell`, GET
  `/presentations/{id}/{file}` (chặn path-traversal, cross-origin nhờ ACAO + CSP same-host),
  POST `/redesign` (test/dev trigger). `master.mjs`: `redesign_shell` vào TOOLS/validate/prompt
  (đổi LOOK/skin; preview+owner-ký, không instant; khác set_theme/set_home). Test
  `skin-build-test.mjs` 5/5.
- **3b-4 (preview + apply, client):** SSE `skin` → đăng ký version + card "Xem thử". Preview =
  iframe `?skin=` (app+data thật) + thanh Áp dụng/Huỷ. Áp dụng = chữ ký chủ qua kernel
  (`OS.confirm` → `apply-skin:<id>`), MỚI đổi `skin.active` + reload; 3b-1 revert gác swap.
  Overlay inline-style (không phụ thuộc CSS skin). Test `e2e/s5-redesign.mjs` 5/5 end-to-end.
- **Agent viết-skin THẬT (ĐÃ LÀM + verify live):** `buildSkinAgent` chạy agent (tái dùng
  `runAgentPrompt`) trong temp dir có `reference-skin.js` (baseline làm bản mẫu hợp đồng);
  `skinPrompt` ghi rõ hợp đồng cứng (export initSkin + global, TỰ-CHỨA không import vì serve
  cross-origin, core services, DOM được chạm, cấm đụng ô lệnh kernel, cấm tài nguyên ngoài/
  fetch/script theo CSP). Kết quả PHẢI qua **gate headless** (`e2e/skin-gate.mjs`: candidate
  nạp+build không revert, rail+stage render, ô lệnh còn, không vi phạm CSP) mới được lưu/đưa ra.
  Gate test tất định (fixture good→ok, bad→reverted). Chạy LIVE: agent viết skin "thẻ tối giản"
  267 dòng, 0 import, tự chèn style, qua gate ~54s. `useAgent` chọn agent, else mock.
- **CÒN:** repair-agent trong safe-mode; tinh chỉnh prompt skin bằng dùng thật. **Giới hạn phạm vi:** API skin
  hiện là applyChrome/renderRail/renderStage(+CSS) → regen đổi được home/stage+rail+theme+CSS,
  NHƯNG khung chrome top-level (vị trí #stage/#rail/#may/top-bar) ở index.html, CHƯA regen. Tier-2
  đầy đủ cần thêm `renderChrome` cho skin — nới hợp đồng sau.

## S5 — ĐÓNG: repair-agent + tier-2 + chốt phạm vi (2026-11-17)

chủ máy: "làm tiếp cho xong để đóng". Hoàn tất recovery + nới regen, chốt S5.

- **Repair-agent (spec §4, cho skin) — ĐÃ LÀM + verify live:** (1) *build-time*: gate fail →
  agent tự sửa kèm lý do (`skinRepairPrompt`), lặp tới `rounds` lần (giống buildVerify của app);
  (2) *runtime*: skin pass gate nhưng revert khi chạy (dữ liệu thật) → ghi `skin.failed` → boot
  sau hiện card "Thử sửa" → `POST /skin/repair` → `buildSkinRepair({id})` seed skin hỏng, agent
  sửa tại chỗ, qua gate → bản sửa quay lại dạng offer "Xem thử". Live: agent sửa skin hỏng (gọi
  hàm undefined) qua gate ~16s. Nên skin tồi KHÔNG bao giờ là ngõ cụt: auto-revert baseline →
  một chạm sửa. `e2e/s5-skin.mjs` 7/7 (gồm hỏng→revert→sửa→offer).
- **Tier-2 — ĐÃ LÀM qua CSS:** prompt skin cho agent restyle + **reposition** chrome bằng
  `<style>` chèn (dời #rail, đổi grid #os, resize/ẩn #may, font/khối) miễn là các vùng còn trong
  DOM + ô lệnh còn hiện. Nên regen sắp xếp lại được cả chrome, không chỉ home. **Chrome cấu trúc**
  (vùng mới / bỏ hộp) vẫn cần hợp đồng `renderChrome` — món nới-sau có-giới-hạn duy nhất.
- **Phase 4 (overnight tự đề xuất skin) — CỐ Ý KHÔNG LÀM:** thêm autonomy không cần (đúng lập
  trường proactivity: làm-ngầm, không surfacing), và đường tay (bảo master redesign) đã đủ. Làm
  khi chủ máy yêu cầu.
- **Chốt:** S5 Phase 1–3 xong + đóng. Master cầm bút viết vỏ, trong giới hạn: regen chỉ skin
  (kernel giữ command/ký/recovery, CSP khoá exfil), hỏng thì revert+sửa, apply luôn chủ-ký.
  ~20 commit phiên này, tất cả verify. Trạng thái test cuối: shell-smoke 10/10, s5-recovery 7/7,
  s5-skin 7/7, s5-redesign 5/5, skin-build 5/5, gate good/bad, + 3 suite orchestrator xanh.

## S5 — gate thêm VISION check (agent "nhìn" được bố cục) (2026-11-17)

chủ máy phát hiện: skin bị overlap (sidebar đè top bar, chữ cắt) mà agent sửa mãi không được — vì
**gate chỉ kiểm cấu trúc** (boot/anchor/CSP), lỗi *thị giác* vẫn pass (vẫn boot) nên không có tín
hiệu để feed, và agent viết mù (không xem ảnh). Sửa: gate chụp màn hình → một bước **vision**
(claude đọc ảnh, như `reviewApp`) chấm bố cục (overlap/cắt/tràn/che top bar) → issues nạp vào
repair loop để agent *thấy* mà sửa; vòng cuối vẫn nhận skin boot-được (preview của chủ là chốt
thị giác cuối). `rounds=2` để chặn wall-clock (redesign đã chậm vài phút vì LLM). Verify riêng
từng khâu (full loop chậm): gate xuất `shot` + PNG; vision trên ảnh shell thật trả
`{good:false, issues:[chữ top-bar cắt, nút bị cắt]}` đúng. Mock pipeline 5/5 (vision chỉ chạy đường agent).

## App tự-chẩn + tự-sửa lỗi CHỨC NĂNG (2026-11-18)

chủ máy: prompt kỹ (chỉ rõ root cause) là đi ngược tiền đề — người thường chỉ nói "app X lỗi, sửa".
Trước đó OS chỉ tự-chẩn 2 loại: **trap/crash** (heal) + **lỗi nhìn** (review_app, chỉ gợi ý). Lỗi
CHỨC NĂNG "êm" (app không crash, chỉ hiện trạng thái lỗi/trống — vd widget thời tiết kẹt "không
tải được") thì lọt lưới → phải người báo + nói rõ. Vá:
- `shot.mjs`: mở app qua hook core `window.__openAppById` (handlers đầy đủ → net/ai mediate qua
  orchestrator đang chạy), KHÔNG qua launcher → review được **app widget** (giờ ẩn khỏi launcher)
  và **widget dùng net** (render trạng thái thật). Ephemeral port + chờ net xong mới chụp.
- `verifyAndReport` (server): sau build, chạy app + vision review; nếu *nhìn hỏng* (trống/lỗi) →
  **đẩy issues về agent sửa + dựng lại + review lại**, bounded `MAX_REVIEW_FIX` (mặc định 1,
  chỉ khi có agent). Done thì báo xong; còn thì nêu thẳng cái còn lại. → "nói sơ là đủ".
- Verify live: reviewApp trên widget thời tiết hỏng giờ mở được + vision bắt đúng ("màn trống,
  không hiện thời tiết; lỗi 'Dữ liệu không đọc được'; trông như hỏng"). Root: app parse
  `current_weather_units` thay vì `current_weather`.

Giờ recovery 3 tầng: **trap → heal; chức năng → review-repair loop; nhìn → cùng loop.**

## Sửa file người dùng upload (TODO)

chủ máy muốn: upload 1 file rồi *nhờ sửa*. Hiện master chỉ **đọc/hiểu/hiện** file upload (`read_file`,
`show_file`, `open_files`) — KHÔNG có tool sửa-rồi-lưu. Hình dạng cần: tool **`edit_file`** (đọc
file từ R2 → AI biến đổi theo chỉ dẫn → ghi **bản MỚI** lên R2 + entity `file` mới/version, GIỮ bản
gốc → chủ xem/tải). Khả thi với **văn bản/doc** (AI viết lại nội dung, tái dùng `docread` + r2put);
**ảnh KHÔNG** (chưa có image-editing). Primitive mới (master tool + handler orchestrator) — đúng
mô hình tool-capability. (Sửa file HỆ THỐNG/VM thì KHÔNG bao giờ — AI không có quyền file máy.)

## Câu hỏi còn mở (để mốc sau, chưa chọn)
- DB (D1 / SQLite máy nhà / Postgres) — M3.
- Bộ render host web (bộ render thẻ thuần web ở M2; LVGL/Slint là chuyện host native Bước 1).
- Model cho `customize` tầng 1 (model rẻ qua API hay Claude Code) — M5.
- Hàng đợi khi laptop ngủ (host giữ và gửi lại / điểm trung gian luôn bật) — M3.
- **Scheduling cho người dùng/app (TODO).** Scheduler hiện CHỈ là bảo trì kernel (backup 24h +
  vòng đêm 3am, tất định, master không tắt được). Còn thiếu: *lịch do người dùng/app đặt* — nhắc
  hẹn ("8h sáng nhắc t"), job định kỳ của app ("chạy mỗi giờ"). Hình dạng: một **capability
  `schedule`** (app/master xin một lịch → host-mediated, host chạy đúng giờ → đẩy về app qua
  `on_event`; owner-ký nếu là tác vụ có side-effect). Tức là một *động-từ/primitive mới* → đúng
  mô hình tool-capability (dev thêm primitive, bound quyền). Chưa làm.
- **Widget: khung S/M/L + đặt tự do (TODO).** Hiện widget **auto-cỡ theo nội dung** (mini-app:
  `onWidgetSize` → tile co theo app; lăng kính: min 128px) trong `.soft-row` flex-wrap + kéo-thả
  sắp xếp; fit-check chặn trần ~420×320. CÒN THIẾU: chọn **khung cố định S/M/L** (app vẽ responsive
  theo cỡ) + **đặt toạ-độ tự do** (giờ chỉ trôi trong hàng). (Widget-only giờ đã ẩn khỏi launcher
  — cờ `widget` trong registry entry, chỉ áp cho widget tạo/sửa SAU thay đổi này; widget cũ cần
  dựng lại mới được gắn cờ.)
