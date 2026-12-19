> **Replaced on 2026-12-19 by [`docs/shell.md`](../shell.md) ("The shell"), written from the code.** This page was
> first written 2026-11-18 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Widget system (home tiles: lăng kính dữ liệu + mini-app)

Tài liệu hoá widget (trước đây tản trong `host-web/js/{app,skin,sdk}.js`). Widget = **ô nhỏ trên
home board**, hai loại: **lăng kính khai báo** (đọc entity, read-only) và **mini-app** (view-app
chạy trong tile). Nguồn sự thật = code.

## Mô hình: panel trên workspace entity
Bố cục là DATA. Mỗi workspace (entity `workspace`) có `data.panels[]`; mỗi panel:
`{ id, title, span, size?, source }` (`size` = tên một cỡ ô cố định, xem dưới) với `source` một trong:
- `{ widget: "count|list|value|clock", type: "<entity type>" }` → **lăng kính khai báo**.
- `{ app: "<app id>" }` → **mini-app widget** (một view-app).

Master sửa panel qua tool: `add_widget` / `remove_widget` / `move_widget` / `resize_widget` (server.mjs, commit vào
workspace entity + broadcast `shell-change`). Khi xoá app: `removeWidgetsForApp(id)` gỡ panel trỏ
tới nó; lúc boot `sweepDanglingWidgets()` dọn panel trỏ app không-còn-tồn-tại (hết "không thấy app").

## Render (skin.js `renderWidget(panel, body)`)
- `src.app` → `mountWidgetApp(body, appId)` (mini-app; xem dưới).
- `src.widget === "clock"` → giờ/ngày.
- `"count"` → đếm entity theo `type`; `"list"` → liệt kê; `"value"` → một field.
  Dữ liệu đọc qua core service `shellQuery` (→ orchestrator `/shell/query`, read-only).
Lăng kính khai báo **chỉ đọc** — không ghi (ghi là việc của app/master).

## Mini-app widget (`app.js mountWidgetApp`)
Một **view-app** mount như tile home (không phải cửa sổ):
- `launchApp(manifest, baseUrl, handlers, bust)` với `widget: true`.
- **Handlers chia sẻ với đường cửa sổ** — `hNetGet/hAiAsk/hFileOp` (mediated) + `onDataCommit` +
  `fetchEntities`. (QUAN TRỌNG: trước đây mini-app widget THIẾU net/ai/file → widget
  cần mạng kẹt "--°"; giờ dùng chung handler với cửa sổ nên không lệch nữa.)
- **Tick thời gian**: shell bơm `{source:"timer", h24,h12,minute,second,ampm,weekday,day,month,year}`
  mỗi giây (`widgetTick` + `setInterval(…,1000)`) cho MỌI mini-app widget đang hiển thị → app tự lọc
  (vd đồng hồ cập nhật giây; thời tiết refetch mỗi 10 phút). **Chỉ chạy khi OS mở + widget hiện**
  (display bơm, không phải VM) — nền thật khi máy đóng cần schedule capability (xem self-check.md/plan).

## Cỡ ô cố định + bảng widget (`host-web/js/widget-sizes.mjs`)
Widget KHÔNG tự định cỡ ô. Shell cấp cho mỗi ô một trong 9 cỡ cố định, tính bằng ô lưới 80px cách nhau 12px:

| Tên | Ô (cột×hàng) | px |
|---|---|---|
| chip | 2×1 | 172×80 |
| small | 2×2 | 172×172 |
| strip | 4×1 | 356×80 |
| wide | 4×2 | 356×172 (mặc định cho app) |
| tall | 2×4 | 172×356 |
| large | 4×4 | 356×356 |
| banner | 6×2 | 540×172 |
| panel | 6×4 | 540×356 |
| poster | 4×6 | 356×540 |

- **Cỡ của một ô** = `panel.size` (chủ máy/master ghim) › `manifest.widgetSize` (app khai `widget_size = "<tên>"`
  trong manifest.toml) › mặc định (`wide` cho app, `chip` cho lăng kính).
- **App biết ô của nó**: sự kiện đầu tiên là `{source:"env", widget:true, size, w, h}`. `<html>/<body>` cao 100%
  ô (y như cửa sổ) nên `height:100%` chạy bình thường; phần tràn bị CẮT, không cuộn, ô không lớn theo nội dung.
- **Bảng (CORE, không phải skin)**: skin vẽ các ô vào MỘT phần tử `.soft-row`, mỗi ô mang `data-pid`. Sau mỗi
  `renderStage`, `app.js adoptWidgetBoards()` biến hàng đó thành lưới (`.w-board` / `.w-tile`): ô chiếm trọn số ô
  lưới nên không đè nhau; số cột theo bề rộng hàng (`boardCols`): đủ 4 ô 80px → cột cố định 80px, hẹp hơn →
  4 (hoặc 2) cột co giãn — tức tự xếp lại trên điện thoại hay trong cột hẹp; cỡ rộng hơn số cột thì bị kẹp.
  Skin chỉ quyết định ô TRÔNG thế nào, không đặt kích thước/vị trí (CSS của bảng dùng `!important`).
- **Vị trí = ô lưới**: mỗi panel có `at: {c, r}` (cột, hàng, tính từ 0). Không có gì "chảy": ô đặt đâu nằm đó,
  dời một ô không xê dịch ô khác. `layoutPanels(panels, cols)` trong `widget-sizes.mjs` là hàm DUY NHẤT biến
  panel thành vị trí: ô có `at` hợp lệ giữ chỗ; ô chưa có `at` (mới thêm), hoặc `at` không vừa bảng này (điện
  thoại ít cột hơn) hay bị trùng, thì tự xếp vào chỗ trống đầu tiên (ô từng có chỗ giữ thứ tự hàng→cột, nên bố
  cục desktop đọc từ trên xuống trên màn hẹp). `app.js layoutBoard` ghi kết quả thành `grid-column/grid-row`.
- **Kéo thả** (`enableBoardDrag`): giữ một ô thì LƯỚI HIỆN RA — ô trống vẽ nét đứt, ô đang kéo đi theo con trỏ,
  "dấu chân" của nó bám vào các ô lưới bên dưới: xanh = thả được (chỗ cũ của chính nó cũng tính là trống), đỏ =
  đang có ô khác. Thả trên xanh thì nằm đúng đó; thả trên đỏ không đổi gì. Lần dời đầu tiên ghim (`pinBoard`)
  vị trí hiện tại của MỌI ô để về sau không gì tự dịch. Nắm bằng tay nắm `.wgrip`, hoặc bất kỳ chỗ nào trên ô
  lăng kính / lớp chạm của ô app mở rộng được (kéo quá 6px mới tính; bấm thường vẫn mở rộng). Pointer event nên
  chạy cả cảm ứng.
- **Master dời ô**: `move_widget` với `to: above|below|left_of|right_of` + `of: "<tên ô khác>"`, hoặc
  `to: first|last`. Server KHÔNG biết bảng rộng mấy cột trên màn hình đó, nên chỉ ghi nguyện vọng
  `panel.want = {to, of}`; shell (`resolveWants` → `resolveWant`) tính ra ô lưới trên bố cục thật — đúng ô mong
  muốn nếu trống, không thì ô trống gần nhất CÙNG PHÍA ("dưới X" không bao giờ nhảy lên trên X) — rồi lưu `at`.
- **Ô ngoài bảng** (pane ở không gian làm việc, skin không dùng `.soft-row`): `applyTileBox` đặt đúng px của cỡ.
- **Kiểm vừa ô**: `host-web/e2e/widget-fit.mjs <app> [--size] [--fixtures]` gắn app vào đúng hộp của cỡ (và
  hộp hẹp nhất trên điện thoại), phát lại net/ai đã ghi nếu có, báo phần tử nào lọt ra ngoài hộp.
  `verifyAndReport` dùng nó + `fitInstruction` để tự sửa.
- **Kiểm bảng**: `host-web/e2e/widget-board.mjs [skin.js]` — shell thật + orchestrator tạm: đúng cỡ, không đè,
  không tràn ngang, kéo-thả lưu thứ tự, đổi cỡ, ở desktop và điện thoại.

## CSS tile (`host-web/css/widgets.css`)
- `.soft` = thẻ nền (rgba mờ + bo góc); `.soft.soft-app` = tile mini-app (dùng `background:var(--bg)`
  để KHỚP widget tự-tô var(--bg) như đồng hồ → blend board).
- Iframe view app: `.app-frame.view { background:#fff }` (cho cửa sổ) **NHƯNG** `.soft-app .app-frame.view
  { background:transparent }` → widget trong suốt, blend board (không hộp trắng).

## Widget-app vs app thường
- Manifest `widget: true` → app **ẩn khỏi launcher** (`renderLauncher` lọc `a.widget`), sống như tile.
  Cờ `widget` giữ qua modify (installToWeb đọc prev manifest).
- Một view-app có thể mở CẢ dạng cửa sổ (full handlers) LẪN tile widget (cùng handler nay).

## Giới hạn hiện tại (ghi ở README gaps)
- Widget khai báo **read-only**; chưa ghi.
- Chưa tự cuộn bảng khi kéo ô ra ngoài vùng nhìn thấy; chưa hoán đổi hai ô bằng một lần thả (phải dời một ô ra chỗ trống trước). Đổi cỡ qua master (`resize_widget`), chưa có nút trên ô.
- Widget dựng trước khi có cỡ cố định (tự đặt chiều cao bằng px) vẫn chạy nhưng có thể dư chỗ/bị cắt → nhờ master sửa lại.
- Tick **client-only** (OS đóng → ngừng); nền thật = schedule capability (chưa làm).

Nguồn sự thật: `host-web/js/app.js` (mountWidgetApp, widgetTick, handlers, sweep), `host-web/js/skin.js`
(renderWidget/renderStage), `host-web/js/sdk.js` (widgetMode/widgetBox), `host-web/js/widget-sizes.mjs`
(bảng cỡ), `orchestrator/server.mjs` (add/remove/move/resize_widget, removeWidgetsForApp, /shell/query).

## Khung chat nổi trên bảng (không chiếm chỗ)
Khung chat (`#may`) **nổi đè lên stage** thay vì chiếm một cột/hàng của bố cục (`app.js layoutChat`, đặt inline
`!important` nên skin chỉ tô được vẻ ngoài, không đổi được vị trí). Bề ngang stage — và số cột của bảng — vì vậy
không đổi khi khung chat hiện, ẩn hay được kéo rộng: ô **không bao giờ xếp lại vì khung chat**. Ô nằm dưới khung
chat thì ẩn/thu hẹp khung chat để với tới. Chỉ lớp cửa sổ app (`#windows`) được thụt vào để cửa sổ không mở dưới
khung chat. Phone giữ chế độ chat toàn màn hình riêng. Kiểm: `host-web/e2e/shell-smoke.mjs`.

## Workspace = một không gian đầy đủ
Mọi workspace được vẽ bằng **bố cục home của skin** (lõi đưa cho skin `activeWs()` với `kind: "home"`), nên cái nào
cũng có lời chào, lưới icon (nếu skin có) và **bảng ô riêng**. Thứ thuộc riêng từng workspace:
- **Widget** (`panels` của workspace).
- **Cửa sổ app đang mở** (`win.ws` = id workspace, `app.js` mục "a window belongs to ONE workspace"): chuyển
  workspace thì cửa sổ của nơi khác bị **ẩn chứ không tắt** (app vẫn chạy); thanh app thu nhỏ, xếp lưới và phiên
  lưu (`pai-session`) đều theo workspace. Một app chỉ có **một cửa sổ** trong cả máy: mở lại từ workspace khác thì
  shell chuyển sang workspace đang giữ nó. Kéo thanh tiêu đề cửa sổ thả lên tên workspace ở thanh bên để chuyển nó.
- Danh sách app đã cài là chung; widget chưa kéo được giữa các workspace.

Tạo / đổi tên / xoá: nút "+" và menu chuột phải ở thanh bên, hoặc máy (`new_workspace`, `rename_workspace`,
`delete_workspace`) — cùng một hàm `workspaceOp` ở server (`POST /workspace`). Tên là duy nhất; xoá là archive,
không xoá cái cuối cùng; cửa sổ đang mở ở workspace bị xoá chuyển về workspace đang xem.
Kiểm: `host-web/e2e/workspace.mjs [skin.js]`.

**Chuyển workspace không nạp lại widget.** Mỗi workspace có **phần tử stage riêng** (`app.js` `stageCache`,
`showActiveStage`): rời workspace thì stage của nó bị ẩn (iframe widget vẫn nằm trong trang nên vẫn chạy), quay lại
thì hiện lại. Chỉ phần tử mang `id="stage"` là stage đang sống — skin và lõi đều tìm stage qua id đó. Stage đã cất bị
bỏ (`renderStageFresh`) mỗi khi nội dung có thể đã đổi: thêm/bỏ widget, đổi cấu hình, app có bản mới, dữ liệu lăng
kính đổi. Test dùng `#stage.home`, không dùng `.stage.home` (sẽ khớp cả stage đang ẩn).
