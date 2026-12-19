> **Design note, first written 2026-11-13. Kept as it was written; it is not a description of the code today.**
> A proposal. The shell that exists took another shape (free windows and a tile mode, a grid of fixed-size tiles).
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Vỏ OS: tiling workspace do LLM quản — `docs/design/shell.md`

> Đọc cùng `spec.md`, `step0.md`, `entity-layer.md`, `master-ai.md`. Tiếng Việt; code/định danh tiếng Anh.
> Trạng thái: **đề xuất, chưa code**. Ngày: 2026-11-13. (Thay bản "home-screen" trước — đã chốt hướng
> **tiling window manager** sau khi dựng mock.)
> Bối cảnh: backend đủ (master điều phối, lớp entity, app = lăng kính, trí nhớ = entity). Thiếu **vỏ**:
> chưa trò chuyện trong vỏ, chưa có không gian/panel linh hoạt, vỏ thô, chưa tự cập nhật.
> Nhãn [CHỐT]/[ĐỀ XUẤT]/[MỞ] như `spec.md`.

---

## 0. Nguyên tắc

1. **Mọi thứ là PANEL trong một layout linh hoạt.** Không gian (workspace), tile nội dung, và cả "Máy"
   (chat/WM) đều là panel: **kéo, ẩn/hiện, resize, đổi chỗ, đổi cột↔hàng**.
2. **Bố cục + giao diện = DATA**, không hardcode. Workspace/panel/theme/nền lưu dạng entity + tokens →
   **master và kéo-thả cùng sửa một thứ**. Mock chỉ là *seed mặc định*; master custom lại được tất cả.
3. **Một chỗ trò chuyện = panel "Máy"** (đặt phải/dưới/ẩn). Không có thanh lệnh riêng.
4. **Vỏ cũng là lăng kính over data.** Màn hình chính = một *workspace*; **widget = tile compact** (lăng
   kính nhỏ over entity). Không đẻ "hệ widget" riêng — widget *là* tile, chỉ khác cỡ.
5. **LLM = window manager hiểu ý định + nội dung:** mở/xếp/resize/treo theo lời, **nối tile qua data**,
   **sinh tile tạm** cho lúc đó. Vòng đời FREE vì data tách khỏi app (treo/đóng/mở lại không mất gì).
6. **Giữ guardrail + tái dùng.** Sửa bố cục/theme (view config) là low-risk → master làm thoải mái; thứ
   chạm bảo mật (policy) vẫn owner ký. Tái dùng master, lớp entity, tier card/canvas, `customize`/theme,
   `home.schema`, pipeline.
7. **Vỏ tốt TRƯỚC, tự-tiến-hoá SAU** (self-update = phase cuối, thiết kế an toàn trước).

---

## Mô hình data (chung cho các phase)

- **`workspace` entity** (kiểu lõi mới): `{ name, kind: home|work, theme?, background?, panels: [panel…] }`.
  Shell đọc entity này mà dựng không gian. Treo workspace = cờ trạng thái; mở lại dựng lại từ entity.
- **panel** (trong `panels[]`): `{ id, source, rect|split, size, state: open|collapsed, ... }` với
  **source** là một trong:
  - *lens khai báo* `{ type, query, template }` — widget/tile không-WASM, shell tự render (reuse card tier);
  - *app* `{ app_id }` — lăng kính WASM (như hiện tại);
  - *generated* `{ spec }` — tile tạm master sinh ra cho lúc đó.
- **Shell settings** (singleton): workspace đang mở, **dock của panel Máy** (phải/dưới/ẩn), theme + nền
  mặc định. Dùng chung cơ chế `customize`/tokens đã có; nền (`background`) là token mới.
- Mọi thay đổi bố cục/theme đi qua **ops trên entity** (có nhật ký, hoàn tác) — dù do master hay kéo-thả.

---

## S1 — Hệ panel + bố cục-là-data + chat-là-panel + polish

**Mục tiêu:** vỏ linh hoạt, một chỗ trò chuyện, nhìn ra hồn.

- **Panel chrome dùng chung:** mỗi panel có grip (kéo/đổi chỗ), nút ẩn, góc resize. Dock được.
- **Bố cục = entity:** vị trí/cỡ/ẩn-hiện/dock lưu vào data → tải lại giữ nguyên; master và kéo-thả cùng sửa.
- **Panel "Máy"** = chat (stream `utterance`, đã có ở E3) + log hành động WM; đặt **phải (cột) / dưới
  (hàng) / ẩn**. Bỏ thanh lệnh trên cùng.
- **Theme + nền là data:** mở rộng `customize`/tokens thêm `background` (nền gradient/màu). Polish lại CSS
  nền tảng (typography, spacing, dark mặc định).
- **Master tool (bước này):** `dock_may`, `set_theme`, `set_background`, `move_panel`/`hide_panel`/
  `resize_panel` (cơ bản).

**Kiểm:** kéo/ẩn/resize panel + đổi dock Máy → lưu (entity) + tải lại còn; master đổi theme/nền/bố cục; chat trong panel Máy chạy (gửi → reply/progress như /say).
**Đụng:** host-web (tách shell thành hệ panel + chat-view); `customize` thêm background; kiểu lõi `shell`/settings. Backend hầu như đủ.

---

## S2 — Workspaces + widget

**Mục tiêu:** không gian theo việc + màn hình chính có hồn.

- **`workspace` entity + rail chuyển không gian.** Hai kiểu:
  - **home (ambient):** nền + theme + **vài widget nhẹ**, thoáng — không dày đặc.
  - **work (tiling):** lăng kính chia ô để làm việc.
- **Widget = tile compact** = *lens khai báo* `{type, query, template}` — **không cần build**, shell render
  (reuse card tier). Tập mẫu tối thiểu: `count` (N món), `list` (3 mục gần nhất), `value` (một số), `clock`.
  Widget đọc kiểu nó khai (capability theo kiểu), bản đầu **chỉ đọc**.
- **Vòng đời:** treo/mở workspace; treo = ngừng render + thả tài nguyên, mở lại dựng từ entity (data còn
  nguyên). App trong tile cũng đóng/mở tự do (state ở entity).
- **Master tool:** `new_workspace`, `switch_workspace`, `suspend_workspace`, `add_panel`/`add_widget`,
  `remove_panel`, `arrange`.

**Kiểm:** tạo/chuyển/treo workspace; home ambient vs work tiling; master thêm/bớt/sắp widget; treo→mở giữ nguyên (đọc entity mới); widget đọc đúng kiểu, bị chặn nếu không có quyền.
**Đụng:** host-web (rail + home ambient + widget renderer khai báo); master tool workspace/widget; kiểu lõi `workspace`; `home.schema` mở rộng.

---

## S3 — Nối-qua-data + tile tự sinh (lõi)

**Mục tiêu:** hai thứ LLM làm được mà WM thường không.

- **Nối qua data:** panel khai phụ thuộc data (subscribe theo kiểu/query); sửa ở panel này → panel kia
  cập nhật live. Master `wire_panels` ("nối tổng hoá đơn vào biểu đồ"). Reuse `subscribe` + data-change SSE.
- **Tile tự sinh:** master phát một *lens generated* `{spec}` — view một-lần cho lúc đó (biểu đồ, bộ lọc,
  bảng) — render không cần cài, bỏ được. Khác app ở chỗ ephemeral + không vào registry.

**Kiểm:** nối 2 panel (sửa → bên kia đổi); master sinh một tile từ yêu cầu ("cho xem biểu đồ chi cạnh danh sách") rồi bỏ.
**Đụng:** host-web (wiring + generated renderer); master tool `wire_panels` + emit generated lens.

---

## S4 — Bản Flip (mobile) rút gọn

**Mục tiêu:** cùng data/bố cục, nhưng hợp màn hẹp.

- Tiling cạnh nhau không hợp Flip → **vuốt giữa workspace full-screen**, mỗi lúc **1–2 tile**; panel Máy =
  bottom-sheet/chat. Cùng `workspace` entity, chỉ **renderer mobile** khác.
- Home ambient hợp Flip sẵn (nền + widget nhẹ).

**Kiểm:** trên Flip thật (Tailscale): vuốt workspace, mở 1–2 tile, chat; cùng data với bản laptop.
**Đụng:** host-web (layout mobile/responsive + swipe); không đụng data model.

---

## S5 — Tự cập nhật (platform self-update) — PHASE RIÊNG, thiết kế an toàn trước

**Mục tiêu:** OS sửa **chính nền tảng** (vỏ host-web, orchestrator), không chỉ app.

**Khác biệt cốt tử:** app sandbox hỏng thì bỏ; **nền tảng TIN CẬY — hỏng = brick thiết bị.** An toàn là số một.

**Mô hình [ĐỀ XUẤT]:** versioning nền tảng (bundle ký owner) · build **cô lập** + test (make check + suites)
phải xanh · **swap nguyên tử + rollback** (luôn giữ bản chạy được, health-check fail thì tự lùi) · **owner
duyệt bắt buộc**, agent chỉ đề xuất · đường **recovery** không-tự-brick. **Shell trước** (file tĩnh + SW, swap/
rollback dễ), **orchestrator sau** (tiến trình đang chạy, rủi ro hơn).

**[MỞ] bàn trước khi code:** agent được sửa tới đâu; health-check + rollback cụ thể; shell-only hay cả orchestrator.
**Chưa commit build S5** — thống nhất thiết kế an toàn trước.

---

## Lộ trình

1. **S1** panel + layout-as-data + chat-là-panel + polish ← bắt đầu.
2. **S2** workspaces + widget khai báo.
3. **S3** nối-qua-data + tile tự sinh.
4. **S4** bản Flip rút gọn.
5. **S5** self-update (thiết kế an toàn trước, code sau).

Mỗi mốc: dừng, tóm tắt, cách kiểm, ghi chọn-tạm (`decisions.md`), chờ chủ máy — như `step0.md`.

---

## Tái dùng vs làm mới

**Tái dùng:** master + dispatcher; lớp entity (workspace/panel/theme = entity + tokens); tier card/canvas;
`customize`/theme (rule engine + undo); `subscribe` + data-change SSE (nối-qua-data); `home.schema`; pipeline
ký-duyệt (app WASM trong tile + S5); chat = stream `utterance` (E3).

**Làm mới:** hệ panel + chrome kéo/ẩn/resize/dock (S1); chat-view trong panel Máy; `background` token; kiểu
lõi `workspace`/`shell`; widget renderer khai báo (S2); wiring + generated renderer (S3); master tool họ
`dock_may`/`set_theme`/`set_background`/`add_panel`/`new_workspace`/`wire_panels`/… ; layout mobile + swipe
(S4); platform versioning + swap/rollback + health-check (S5).

---

## Câu hỏi mở

- [MỞ] Bố cục panel: free-drag (toạ độ tự do) hay split-tree kiểu i3 (chia đôi đệ quy)? (Đề xuất: split-tree
  cho gọn + hợp tiling; free-drag khó lưu/khó LLM-điều-khiển.)
- [MỞ] Tập mẫu widget khai báo tối thiểu + cú pháp `template`/`query`.
- [MỞ] Widget/tile có được GHI data không, hay chỉ đọc ở bản đầu (đề xuất: chỉ đọc).
- [MỞ] Nền (`background`): chỉ gradient/màu (an toàn, nhẹ) hay cho ảnh (nặng, cần lưu)?
- [MỞ] S5: ranh giới agent sửa platform; health-check + rollback; shell-only hay cả orchestrator.
