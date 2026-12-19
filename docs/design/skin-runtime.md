> **Replaced on 2026-12-19 by [`docs/shell.md`](../shell.md) ("The shell"), written from the code.** This page was
> first written 2026-11-18 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Skin runtime (nạp / cache / an toàn cho "mặt tiền" OS regen được)

Chi tiết runtime của skin — bổ sung cho [design/shell-self-update.md](design/shell-self-update.md) (S5, mô hình
kernel›core›skin). Doc này gom phần **nạp + cache + tự-hồi + picker** (nhiều thứ thêm ở phiên sau S5).
Nguồn sự thật = `host-web/js/app.js` + `host-web/js/kernel.js` + `host-web/js/skin.js` (baseline).

## 3 lớp (nhắc lại)
- **KERNEL** (`kernel.js`) — immutable: ký/duyệt/recovery/command-bar/CSP. Master không chạm.
- **CORE** (`app.js`) — window-manager/tiling/chat/SSE/data/boot; dev-owned, ổn định.
- **SKIN** (`skin.js` baseline + bản master) — chỉ CÁI NHÌN (chrome/rail/stage); **regen được**.
  `initSkin(core)` → `{ applyChrome, renderRail, renderStage }`.

## Con trỏ + registry
- `localStorage skin.active` = id skin đang dùng (mặc định `"baseline"`).
- `skin.versions` = danh sách bản đã biết (`{id,label,url,status,origin}`); **baseline = sàn** (static
  import `skin.js`, luôn chạy được).
- Bản master nạp theo URL `${ORCH_URL}/presentations/<id>/skin.js` (tự-chứa, đăng ký
  `globalThis.__PAI_SKIN`). `registerSkinVersion` thêm bản; `/skins` discovery lúc boot.

## Nạp (loadSkin) + CACHE cục bộ (quan trọng)
Mỗi boot `loadSkin()` nạp skin `skin.active`:
1. **Nguồn = cache trước, mạng sau.** `cacheSkinSrc`/`loadSkinSrc`: lần đầu fetch source từ
   orchestrator → **lưu `localStorage["skin.src.<id>"]`**; boot sau chạy TỪ CACHE.
2. **Nạp qua blob URL** (`new Blob([src]) → URL.createObjectURL`): same-origin blob → CSP cho phép
   (`script-src blob:`) + **miễn nhiễm mixed-content** (http-orchestrator ↔ https-shell). Skin master
   tự-chứa (không import) nên blob chạy tốt.
3. `buildSkin(initFn)` kiểm **shape** (`applyChrome/renderRail/renderStage` là hàm) + gọi
   `applyChrome()` như probe (chứng tỏ chạy không throw) trước khi commit. Thành công → set
   `_renderedSkinId` = id (picker dùng để biết cái gì THỰC SỰ đang hiển thị).

→ Hệ quả: **applied shell DÍNH** — sống qua restart/offline/SW churn, không cần orchestrator sau lần
nạp đầu. (Trước đây re-fetch mỗi boot nên một trục trặc là mất shell.)

## Tự-hồi: phân biệt tải-hụt-tạm-thời vs skin-hỏng-thật
`loadSkinModule` trả `{fn}` (nạp được; fn null nếu module lỗi lúc eval) hoặc `{transient:true}`
(KHÔNG fetch được source + chưa cache).
- **transient** (orchestrator restart/offline/cache-miss) → **KHÔNG revert, giữ `skin.active`**, chỉ
  hiện baseline boot này; reload sau (server lại) tự nạp. (Trước đây coi mọi lỗi là hỏng → 1 lần tải
  hụt là revert vĩnh viễn + mất shell.)
- **hỏng thật** (nạp được nhưng `buildSkin` throw / fn null) → `revertSkin` (set active=baseline + mark
  `status:"failed"` + reload, tối đa 2 lần rồi dừng), ghi `skin.failed` để offer sửa boot sau.
Đây là **bản sao tầng-skin của recovery kernel** (sàn = baseline, không thể thấp hơn).

## Đổi/khôi phục skin — danh sách trong Cài đặt
- **Cài đặt (⚙ cuối rail) → Cấu hình → "Bộ giao diện (skin)"** (`app.js renderSkinList`) — phần tử CORE.
  Top bar không còn nút 🎨 (và không còn nút đổi vị trí khung chat: vị trí phải/dưới cũng nằm trong Cấu hình).
  Nút ⚙ được CORE gắn lại mỗi lần skin vẽ rail, nhưng skin vẫn có thể ẩn nó bằng CSS.
- **Chỉ một khung duyệt**: shell chạy bên trong khung duyệt (`?skin=`) không tự mở khung/không tự reload;
  nó nhắn cho shell ngoài (`postMessage` `pai-skin-review`: `open` / `dismiss` / `baseline`). Bỏ skin đang
  duyệt thì khung duyệt đóng.
- `renderSkinList` liệt kê baseline + mọi skin biết/khả dụng, **nhận biết trạng thái thật** nhờ
  `_renderedSkinId`: "✓ đang dùng" (active VÀ đang render) vs "đã chọn (chưa tải)" → nút **"Dùng lại"**
  (không phải nút chết) → tải-hụt không thành ngõ cụt.
- `previewSkin(id)` — xem thử trong iframe `?skin=<id>` + nút **Áp dụng** = **chủ ký** `apply-skin:<id>`
  (OS.confirm, device-sign) → set `skin.active` + **cache source ngay** → reload.
- `skinOfferCard` (báo "skin mới dựng xong, xem thử?") + `skinFailedCard` (skin hỏng → "Dùng lại /
  Thử sửa" gọi `/skin/repair`). Boot discovery `/skins` chỉ báo bản MỚI chưa biết.

## Master dựng skin (redesign_shell)
`redesign_shell` → orchestrator `skin-builder.mjs`: agent viết skin **tự-chứa** → **gate headless**
(render thử, bắt panel-overlap bằng vision) → serve `/presentations/<id>/skin.js` → offer → preview
iframe thật → **chủ ký apply**. Auto-revert bảo vệ nếu bản mới hỏng lúc swap.

## Bất biến
- Baseline (`skin.js`) là SÀN — luôn nạp được, không phụ thuộc mạng.
- Tải-hụt ≠ hỏng: không bao giờ revert vì fetch fail.
- Đổi skin = chủ ký; danh sách skin nằm trong Cài đặt của CORE.
- Bump `CACHE` trong `host-web/sw.js` khi đổi asset precache (hiện ~v72).

Nguồn sự thật: `host-web/js/app.js` (loadSkin/cacheSkinSrc/loadSkinModule/openSkins/previewSkin/
registerSkinVersion/revertSkin), `host-web/js/kernel.js` (command-bar + recovery), `orchestrator/
skin-builder.mjs` + `server.mjs` (redesign/skins/skin-repair).
