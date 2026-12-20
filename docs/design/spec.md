> **Design note, first written 2026-11-11. Kept as it was written; it is not a description of the code today.**
> The first design, written before any code. The system that was built is different: a shell in the browser, not a device kiosk; apps in Rust or JavaScript in sandboxed frames; no `layout` tier, no `audio` interface.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Shedware (formerly "Personal AI OS") — Tech + Spec

> Tài liệu cho LLM/agent đọc trước khi làm việc trên dự án. Viết bằng tiếng Việt; tên định danh, code, schema bằng tiếng Anh.
> Trạng thái: **concept, chưa có code**. Phiên bản spec: 0.1 (2026-11-02), mục 12 cập nhật 2026-11-11. Chủ dự án: chủ máy.
> Phạm vi và thứ tự làm việc hiện hành: `docs/design/step0.md`. Khi lệch nhau, `step0.md` thắng.

## 0. Cách đọc file này

Mỗi quyết định được gắn một trong ba nhãn:

- **[CHỐT]**: chủ dự án đã xác nhận. Không tự đổi.
- **[ĐỀ XUẤT]**: hướng mặc định, đã bàn nhưng chưa chốt. Được làm theo, nhưng nếu thấy lý do để đổi thì nêu ra trước khi làm.
- **[MỞ]**: chưa quyết. Không tự chọn. Nếu bắt buộc phải chọn tạm để chạy tiếp thì chọn phương án dễ đổi nhất và ghi rõ trong summary.

Mục 13 tổng hợp các câu hỏi mở.

---

## 1. Mục tiêu

Một hệ thống cá nhân để **tiêu thụ thành phẩm do AI làm ra**, thay cho mô hình "cài app từ store rồi tự vận hành app".

- AI (agent trên VM) làm phần sản xuất: viết app, kéo nội dung từ các nguồn, lọc, chuyển định dạng, sửa lỗi.
- Một thiết bị cực nhẹ chỉ làm phần tiêu thụ: hiển thị, phát âm thanh, nhận thao tác, giữ bộ nhớ đệm offline.
- Không phụ thuộc store, không phụ thuộc APK/DMG, không khoá vào Android hay iOS.

### 1.1 Phi mục tiêu

- Không thay điện thoại. Nghe gọi, ngân hàng, passkey/2FA, app nhắn tin đóng (Zalo, Messenger), streaming có DRM (Netflix, Spotify) vẫn để điện thoại lo. [CHỐT]
- Không tự viết kernel hay driver. Mượn Linux. [CHỐT]
- Không tự host model làm "não". Model nhỏ tự host không đủ sức điều phối ở mức này. [CHỐT]
- Không phải sản phẩm thương mại ở giai đoạn này. Một người dùng là chủ máy.

### 1.2 Hai loại tiêu thụ

- **Vì kết quả** (báo cáo, feed, giấy tờ, việc cần duyệt): co lại thành "nhận thẻ kết quả". Giao diện theo khuôn là ưu điểm.
- **Vì trải nghiệm** (nghe nhạc, đọc sách, xem ảnh, chơi): AI chỉ chuẩn bị nội dung, người dùng tự tiêu thụ. Được phép thoát khỏi khuôn (mục 5.1).

---

## 2. Nguyên tắc bất biến

Mọi thiết kế phải giữ các nguyên tắc sau. Thay đổi nào vi phạm thì phải hỏi chủ dự án trước.

1. **Sở hữu lớp dữ liệu, thuê lớp tính toán.** [CHỐT] Dữ liệu nằm ở kho của chủ máy (một kho file riêng trên Cloudflare R2, sau này có thể là NAS). Model AI và VM là thứ thuê, phải thay được mà không mất dữ liệu.
2. **Não thay được.** [CHỐT] Não là model hàng đầu gọi qua API (Claude, GPT, Gemini...). Không code nào được phụ thuộc vào một nhà cung cấp model cụ thể ngoài một lớp adapter mỏng.
3. **Lõi OS không tin AI.** [ĐỀ XUẤT] Quyền của app được thực thi một cách máy móc bằng sandbox. AI có thể viết sai hoặc bị prompt injection; hậu quả phải bị chặn bởi capability, không phải bởi việc AI "tự giác".
4. **Chủ dự án là cơ quan cấp phép duy nhất.** [ĐỀ XUẤT] Không có store bên thứ ba. Mọi app phải được ký; thay đổi quyền phải có chủ máy duyệt (mục 8.2).
5. **Gửi dạng gọn nhất mà vẫn giữ nghĩa.** [ĐỀ XUẤT] Thứ tự ưu tiên: dữ liệu (JSON) > mô tả UI (cây thẻ) > pixel (stream video). Chỉ stream pixel khi thiết bị không tự làm được (ví dụ game nặng).
6. **Càng chặt càng tốt.** [ĐỀ XUẤT] AI ưu tiên viết dữ liệu theo khuôn (token, layout, luật, cây UI) hơn là code. Việc nào làm được ở tầng chặt thì không đẩy xuống tầng lỏng (mục 7).
7. **Offline-first trên thiết bị.** [ĐỀ XUẤT] Không có mạng thì những gì đã đồng bộ vẫn dùng được. Thao tác của người dùng ghi vào hàng đợi cục bộ, đẩy lên khi có mạng.

---

## 3. Kiến trúc tổng thể

### 3.1 Thành phần

```
┌──────────────────────── Cloud / máy Linux ở nhà ────────────────────────┐
│  VM agent        Lớp tích hợp     Kho file          Database             │
│  (Claude Code)   (adapter)        (kho file, R2)      (state, hộp nhận)    │
│                                                                          │
│  Kho app đã ký   Scheduler        Backup            Kho bí mật           │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ Mạng riêng (Tailscale) + kênh đẩy
┌───────────────────────────────┴──────────────────── Thiết bị ────────────┐
│  Linux tối giản + cage  │  Daemon  │  Runtime WASM  │  Bộ render  │       │
│  Dịch vụ OS (player, notify, storage, net)  │  Bộ nhớ đệm offline        │
└──────────────────────────────────────────────────────────────────────────┘
```

| Thành phần | Vai trò | Ghi chú |
|---|---|---|
| VM agent | Chạy Claude Code: viết app, build WASM, sửa lỗi, chạy job | Không cần GPU (mục 9.1) |
| Lớp tích hợp | Các adapter tới nguồn bên ngoài (API, MCP, RSS, yt-dlp, CUA) | Mỗi nguồn một adapter, đầu ra là `ContentItem` (mục 6) |
| Kho file | File media, bundle app, tài liệu | kho R2 đã có |
| Database | Trạng thái: hộp nhận thẻ, vị trí nghe, hàng đợi hành động, log, báo lỗi | [MỞ] chọn DB (mục 13) |
| Kho app đã ký | Bundle app theo phiên bản, chữ ký, cho phép rollback | Có thể là một prefix trên R2 + bảng trong DB |
| Scheduler | Chạy adapter và job của agent theo lịch | Cron trên VM là đủ ở giai đoạn đầu |
| Backup | Bản sao thứ hai của kho file và DB | Ví dụ R2 sang NAS hoặc bucket khác |
| Kho bí mật | Token OAuth, cookie, khoá R2, khoá ký | Không để bí mật trong file cấu hình hay trong repo |
| Mạng riêng | Nối thiết bị, VM, máy ở nhà, không mở cổng ra internet | [ĐỀ XUẤT] Tailscale |
| Kênh đẩy | VM báo thiết bị "có thẻ mới / có bản app mới" | [ĐỀ XUẤT] WebSocket qua Tailscale; ntfy nếu cần đơn giản |
| Daemon (thiết bị) | Kéo app và nội dung, kiểm chữ ký, cài/rollback, gửi log và báo lỗi về VM | Mục 4.5 |
| Runtime | Chạy app WASM, cấp capability theo manifest | [ĐỀ XUẤT] `wasmtime` + Component Model |
| Bộ render | Đọc cây UI theo schema, vẽ ra màn hình | [MỞ] LVGL hay Slint (mục 5.6) |
| Dịch vụ OS | Player audio/video, thông báo, lưu trữ, mạng | Player là dịch vụ hệ thống, không phải thẻ (mục 4.4) |

### 3.2 Luồng chính

**A. Nội dung vào hộp nhận**

1. Scheduler gọi adapter (ví dụ YouTube).
2. Adapter lấy dữ liệu từ nguồn, chuẩn hoá thành `ContentItem`, tải media lên R2.
3. Bộ lọc LLM đọc `preferences.md` và các `ContentItem` mới, chấm điểm và chọn.
4. App tương ứng (WASM, chạy trên thiết bị) đọc item từ storage, sinh cây thẻ.
5. Kênh đẩy báo thiết bị; daemon kéo dữ liệu và media cần thiết về bộ nhớ đệm.
6. Người dùng thao tác trên thẻ; sự kiện ghi vào hàng đợi cục bộ, đẩy lên DB khi có mạng.

**B. Tạo hoặc cập nhật app**

1. chủ máy yêu cầu (bằng chữ hoặc giọng nói), hoặc agent phát hiện cần sửa lỗi.
2. Agent viết code, build ra `app.wasm`, chạy test và kiểm tra schema.
3. Ký bundle (mục 8.2), đẩy lên kho app.
4. Kênh đẩy báo; daemon kéo, kiểm chữ ký, đổi app ngay (hot swap). Lỗi khi khởi động thì tự rollback về bản trước.

**C. Tự sửa lỗi**

1. App trên thiết bị lỗi (trap WASM, thẻ sai schema, timeout).
2. Daemon gửi báo lỗi về VM: `{app, version, error, stack, last_events, schema_errors}`.
3. Agent đọc báo lỗi, sửa, build lại, đi tiếp luồng B.
4. Nếu bản sửa cần thêm quyền thì tạo thẻ `decision` cho chủ máy duyệt, không tự cấp.

---

## 4. Thiết bị và OS

### 4.1 Ngăn xếp

| Lớp | Thành phần | Tự làm hay mượn |
|---|---|---|
| Nhân và driver | Linux tối giản (Alpine hoặc postmarketOS; trên Pi có thể dùng Raspberry Pi OS Lite) | Mượn |
| Hiển thị | `cage` (Wayland kiosk, chỉ chạy một chương trình là shell) | Mượn |
| Audio | PipeWire (Bluetooth A2DP: AAC, aptX) | Mượn |
| Runtime | `wasmtime`, Component Model, WIT | Mượn |
| Thư viện UI | LVGL hoặc Slint | Mượn |
| Shell, bộ render, daemon, dịch vụ OS | | **Tự làm** |
| Định dạng app, manifest, schema thẻ | | **Tự làm** |

Không có trình duyệt mặc định. Nếu cần web tổng quát thì thêm sau như một app riêng có quyền `canvas`. [MỞ]

### 4.2 Định dạng app

Một app là một thư mục (đóng gói thành `.tar.zst` khi phân phối):

```
<app-id>/
├── manifest.toml
├── app.wasm
├── style.toml        # tuỳ chọn, mục 5.5
└── assets/           # tuỳ chọn: ảnh, font, chuỗi i18n
```

### 4.3 Manifest

```toml
id = "yt-feed"
name = { en = "YouTube feed", vi = "Feed YouTube" }
version = "0.3.1"
tier = "cards"                 # cards | layout | canvas (mục 5.1)

[signature]
key = "agent"                  # agent | owner (mục 8.2)

[capabilities]
storage = "own"                # own | ["own", "shared:content"]
net = []                       # danh sách host được gọi; rỗng = không có mạng
audio = true                   # được đưa hàng đợi cho player của OS
notify = true
ai = false                     # gọi LLM qua proxy trên VM, không giữ API key
schedule = { when = ["wifi", "charging"], every = "6h" }
stream = false                 # vùng hiển thị video stream từ máy khác
canvas = false                 # vùng vẽ tự do
```

Quy tắc:

- Thiếu một capability thì runtime **không cung cấp import tương ứng**; app khai báo import đó sẽ không khởi tạo được. Không có popup xin quyền. [ĐỀ XUẤT]
- `net` chỉ nhận host cụ thể, không nhận wildcard toàn cục.
- `ai` không bao giờ đưa API key xuống thiết bị. Mọi lời gọi LLM đi qua proxy trên VM, có ngân sách theo app.

### 4.4 Giao diện giữa app và OS (WIT, bản phác)

```wit
package pai:os@0.1.0;

interface ui {
  // tree: JSON theo schema ở mục 5. Trả lỗi nếu không hợp lệ.
  render: func(tree: string) -> result<_, string>;
}

interface storage {
  get: func(key: string) -> option<list<u8>>;
  put: func(key: string, value: list<u8>) -> result<_, string>;
  list: func(prefix: string) -> list<string>;
}

interface audio {
  record track { src: string, title: string, artwork: option<string>, start-s: u32 }
  play: func(queue: list<track>, start-index: u32) -> result<_, string>;
  position: func() -> option<tuple<u32, u32>>;   // (index, giây)
}

interface notify { post: func(title: string, body: string, card-id: option<string>); }
interface net    { fetch: func(req: string) -> result<string, string>; }  // JSON request/response
interface ai     { complete: func(req: string) -> result<string, string>; }

world app {
  import ui; import storage; import audio; import notify; import net; import ai;
  export init: func() -> result<_, string>;
  export on-event: func(event: string);   // JSON, mục 5.4
}
```

Đây là bản phác. Agent được phép chỉnh cú pháp cho đúng WIT hiện hành, nhưng giữ ngữ nghĩa.

**Player là dịch vụ OS** [ĐỀ XUẤT]: OS giữ một player duy nhất, có mini player trên mọi màn hình, nhận nút tai nghe Bluetooth (play/pause/next/prev), điều khiển trên màn khoá, và nhớ vị trí phát. App chỉ đưa hàng đợi qua `audio.play` và nhận sự kiện `progress` / `ended` qua `on-event`.

### 4.5 Daemon

- Theo dõi kho app và kênh đẩy; tải bundle mới; kiểm chữ ký; cài; giữ bản trước để rollback.
- Rollback tự động nếu `init` lỗi hoặc app trap nhiều lần trong một khoảng thời gian ngắn.
- Đồng bộ dữ liệu và media xuống bộ nhớ đệm theo quy tắc của từng app (category giữ offline, điều kiện wifi/sạc).
- Hàng đợi sự kiện cục bộ: ghi trước, đẩy lên DB khi có mạng.
- Gửi log và báo lỗi về VM (luồng C).

### 4.6 Bộ nhớ đệm offline

- Phát media chỉ từ file cục bộ, không stream từ R2. [ĐỀ XUẤT]
- Thẻ và dữ liệu cuối cùng nhận được vẫn hiển thị khi mất mạng; thẻ cần mạng để hành động thì ghi hành động vào hàng đợi.

---

## 5. UI: schema thẻ

### 5.1 Ba tầng

| Tầng | Nguyên tố | Dùng cho | Ước lượng tỉ lệ |
|---|---|---|---|
| `cards` | 6 loại thẻ (5.2) | Gần như mọi thứ dạng kết quả | ~80% |
| `layout` | `stack`, `row`, `grid`, `text`, `image`, `spacer`, `gesture` | Màn cần cá tính riêng (ví dụ Đang phát) | ~15% |
| `canvas` | Vùng vẽ tự do | Game, bản đồ, chỉnh ảnh | ~5% |

Mặc định dùng `cards`. Chỉ xuống tầng thấp hơn khi tầng trên không diễn đạt được, và phải khai báo `tier` trong manifest.

### 5.2 Sáu loại thẻ [ĐỀ XUẤT, sẽ thay đổi khi ráp app thật]

Trường chung: `id` (bắt buộc), `type` (bắt buộc), `title`, `subtitle`, `style` (tham chiếu biến thể, 5.5), `actions`.

| `type` | Trường riêng | Dùng cho |
|---|---|---|
| `info` | `body`, `image`, `stats[] {label, value}`, `status` (`ok`/`warn`/`error`) | Thông tin chỉ cần đọc, dòng tình trạng |
| `decision` | `items[] {id, title, subtitle, thumb, meta}`, `actions[] {id, label, kind}`, `gestures {swipe_left, swipe_right}`, `undo` | Duyệt, chọn, lưu/bỏ |
| `media` | `media {src, kind, duration_s, position_s}`, `artwork` | Một mục nghe/xem |
| `doc` | `blocks[]`: `heading`, `paragraph`, `list`, `table`, `chart`, `quote` | Đọc dài, báo cáo |
| `collection` | `layout` (`list`/`grid`), `items[] {id, title, subtitle, thumb, progress, badge}`, `filters[] {id, label}`, `sort`, `ordered` | Thư viện, danh sách chương, hộp thư |
| `form` | `fields[] {id, kind, label, value, options}` với `kind` ∈ `toggle`, `checkbox`, `select`, `text`, `textarea`; `submit` | Cài đặt, sửa preferences |

`actions[].kind` ∈ `primary`, `secondary`, `destructive`.

### 5.3 Ví dụ

```json
{
  "type": "screen",
  "cards": [
    {
      "id": "yt-new",
      "type": "decision",
      "title": "3 video mới",
      "items": [
        { "id": "abc123", "title": "Nhà Lê sơ...", "subtitle": "Kênh Sử", "meta": "42:10" }
      ],
      "actions": [
        { "id": "save", "label": "Để sau", "kind": "primary" },
        { "id": "skip", "label": "Bỏ qua", "kind": "secondary" }
      ],
      "gestures": { "swipe_right": "save", "swipe_left": "skip" },
      "undo": true
    }
  ]
}
```

### 5.4 Sự kiện trả về app

```json
{ "card_id": "yt-new", "action_id": "save", "item_id": "abc123", "values": null, "ts": "2026-11-02T08:00:00Z" }
```

`values` dùng cho `form` (map `field_id → value`). Sự kiện của player: `{ "source": "audio", "event": "ended", "index": 2 }`.

### 5.5 Lớp style

Schema quy định cấu trúc; style quy định dáng vẻ. Tách riêng.

- **Token toàn hệ thống** (`/system/tokens.toml`): màu, cỡ chữ, khoảng cách, bo góc, chế độ sáng/tối. AI được sửa theo yêu cầu bằng lời ("lên máy bay thì tối hơn, chữ to hơn").
- **Style của app** (`style.toml`): màu nhấn, độ dày đặc, biến thể thẻ (`flat` / `raised` / `outlined`). Không được ghi đè token hệ thống về độ tương phản tối thiểu và cỡ chữ tối thiểu.
- Font phải hiển thị đúng tiếng Việt có dấu. [ĐỀ XUẤT] Be Vietnam Pro, giống app audio trước đây.

### 5.6 Bộ render

- [MỞ] **LVGL** (C, rất nhẹ; dịch cây JSON thành widget lúc chạy) hay **Slint** (đẹp hơn; có interpreter nạp markup `.slint` lúc chạy).
- [ĐỀ XUẤT] Schema JSON riêng + LVGL. Bộ render là lớp duy nhất biết về thư viện UI; đổi thư viện thì chỉ viết lại bộ render, app giữ nguyên.
- Bố cục tự thích ứng kích thước màn hình (một cột / hai cột). App không xử lý bố cục màn hình.

### 5.7 Kiểm tra hợp lệ

- Mọi cây UI được kiểm bằng JSON Schema trước khi vẽ. Sai thì không vẽ phần sai, hiện thẻ lỗi gọn, và gửi lỗi về VM (luồng C).
- Không chấp nhận `type` lạ. Muốn loại thẻ mới thì đi quy trình 7.5.

---

## 6. Nội dung và adapter

### 6.1 `ContentItem`: dạng chung cho mọi nguồn

```json
{
  "source": "youtube",
  "id": "abc123",
  "kind": "video",
  "author": "Kênh Sử",
  "title": "...",
  "text": null,
  "lang": "vi",
  "published": "2026-11-01T12:00:00Z",
  "duration_s": 2530,
  "media": "r2://youtube/audio/abc123.m4a",
  "thumb": "r2://youtube/thumb/abc123.webp",
  "url": "https://www.youtube.com/watch?v=abc123",
  "tags": [],
  "fetched_at": "2026-11-02T03:00:00Z",
  "adapter_version": "0.2.0"
}
```

`kind` ∈ `video`, `audio`, `article`, `post`, `image`, `episode`. Khoá duy nhất: `(source, id)`.

### 6.2 Hợp đồng adapter

- Vào: `config` (nguồn, danh sách tài khoản/kênh, giới hạn) và `state` của lần chạy trước.
- Ra: `items[]`, `new_state`, `errors[]`, `health {ok, last_success, message}`.
- Idempotent: chạy lại không tạo trùng.
- Media tải lên R2 theo quy ước `<source>/<kind>/<id>.<ext>`.
- Lỗi thì ghi `health`, không làm hỏng dữ liệu cũ. Adapter vỡ là chuyện bình thường; agent sửa theo luồng C.

### 6.3 Adapter tham chiếu: YouTube

Một pipeline có sẵn của chủ máy (lọc bằng LLM theo `preferences.md`, tải audio lên kho) là adapter đầu tiên.

| Pipeline cũ | Trong kiến trúc này |
|---|---|
| Script yt-dlp trên máy ở nhà | Adapter `youtube` |
| Chạy định kỳ | Scheduler |
| `library.json`, `state.json` trên R2 | Database (media vẫn ở R2) |
| `preferences.md` + LLM lọc | File sở thích chung (7.1) |
| Tab Mới | Danh sách thẻ `decision` |
| Tab Để sau, Thư viện | Thẻ `collection` |
| Phát audio | Player của OS |

Nếu một repo cũ có `docs/pipeline.md`, đó là hợp đồng với một hệ thống khác: không tự đổi schema hay đường dẫn; cần chuyển đổi thì viết adapter đọc định dạng cũ.

### 6.4 Mức độ mở của các nguồn

| Mức | Nguồn | Cách lấy |
|---|---|---|
| Mở | Podcast, blog, Substack, báo | RSS |
| Mở | Bluesky, Mastodon | API mở |
| Mở (đã chạy) | YouTube | yt-dlp |
| Nửa mở | Reddit | RSS subreddit hoặc API mức dùng cá nhân |
| Nửa mở | Bài công khai TikTok, Instagram, X | yt-dlp, gallery-dl theo danh sách tài khoản do chủ máy liệt kê |
| Đóng | Feed cá nhân sau đăng nhập | Không làm. |

Chỉ đọc một chiều. Không like, không bình luận, không nhắn tin thay người dùng.

---

## 7. Các tầng tuỳ biến bằng AI

| Tầng | Ai viết | Ví dụ |
|---|---|---|
| Văn xuôi | chủ máy | `preferences.md` |
| Dữ liệu có khuôn | AI | Token, layout màn chính, luật tự động hoá, cây UI |
| Code trong sandbox | AI | WASM |
| Lõi OS | Viết một lần, ít khi đổi | Runtime, bộ render, daemon |

### 7.1 `preferences.md`

Một file văn xuôi chung cho cả hệ thống, mọi app và bộ lọc đều đọc. chủ máy sửa bằng tay hoặc qua thẻ `form`. (Ví dụ cụ thể về sở thích đã được lược bỏ khỏi bản lưu này.)

### 7.2 Token hệ thống

Xem 5.5.

### 7.3 Màn hình chính là dữ liệu

`/system/home.json` mô tả màn chính hiện thẻ nào, ở đâu. AI được viết lại theo ngữ cảnh (giờ trong ngày, lịch, sắp bay).

### 7.4 Luật tự động hoá

```yaml
- when: bluetooth.connected("Headphones")
  if: network.offline
  do: player.open("offline-queue")
```

Luật chỉ gọi được hành động có sẵn trong danh mục của OS. Không có hành động "chạy code tuỳ ý".

### 7.5 Schema lớn dần có duyệt

Khi cần loại thẻ hoặc trường mới, agent tạo một đề xuất mở rộng schema (kèm lý do và ví dụ), hiện thành thẻ `decision`. chủ máy duyệt thì mới cập nhật schema và bộ render. Ưu tiên thêm nguyên tố dùng chung, không thêm thẻ riêng cho một app.

### 7.6 App dùng một lần

Yêu cầu bằng lời ("hẹn giờ nấu ăn ba mốc") → agent build một app nhỏ, `ttl` trong manifest, tự gỡ khi hết hạn.

---

## 8. Bảo mật

### 8.1 Mô hình đe doạ chính

- AI viết sai hoặc bị prompt injection từ nội dung kéo về (ví dụ mô tả video có câu lệnh).
- Bundle bị sửa trên đường truyền hoặc trong kho.
- Lộ bí mật (token, cookie).

### 8.2 Ký app [ĐỀ XUẤT]

- Hai khoá: `owner` (chủ máy giữ, không bao giờ nằm trên VM) và `agent` (nằm trong kho bí mật trên VM).
- Bản cập nhật **không đổi capability** có thể chỉ cần khoá `agent`.
- Bản cập nhật **thêm hoặc mở rộng capability**, hoặc app mới, phải có chữ ký `owner`. Agent tạo thẻ `decision` liệt kê quyền thay đổi; chủ máy duyệt trên thiết bị thì thiết bị (giữ khoá owner hoặc một khoá con) ký.

### 8.3 Giới hạn của chính agent

- Không tự cấp quyền mới cho app.
- Không tự chi tiền, không tự đặt chỗ, không gửi tin nhắn thay chủ máy. Mọi hành động có hậu quả thật đi qua thẻ `decision`.
- Không đọc hay ghi ngoài các vùng đã cấp trên kho file.
- Ngân sách gọi LLM theo app và theo ngày.

### 8.4 Bí mật

Kho bí mật trên VM. Thiết bị chỉ giữ khoá thiết bị để xác thực với VM qua Tailscale. Không commit bí mật vào repo.

---

## 9. Hạ tầng

### 9.1 VM

Không cần GPU (model gọi qua API). Tài nguyên tốn nhất là compile Rust ra WASM, trình duyệt headless cho CUA (~1–2GB RAM mỗi phiên), ffmpeg.

| Mức | CPU | RAM | Ổ đĩa | Đủ cho |
|---|---|---|---|---|
| Tối thiểu | 2 vCPU | 4GB | 50GB | Agent, build WASM, yt-dlp, không CUA |
| Thoải mái | 4 vCPU | 8–16GB | 100GB SSD | Thêm CUA song song, build nhanh |

[ĐỀ XUẤT] Dùng máy Linux ở nhà trước, chưa thuê VM. Ổ đĩa VM chỉ là chỗ làm việc tạm; dữ liệu thật ở kho file và DB.

### 9.2 Game nặng (tuỳ chọn, sau này)

Stream từ máy có GPU bằng Sunshine (máy chủ) và Moonlight (thiết bị). Trên OS là capability `stream`. Cần mạng ổn định; không chạy offline.

### 9.3 Model

- Não (agent, viết app, CUA): model hàng đầu qua API. [CHỐT]
- Việc hẹp (lọc nội dung, phân loại): model rẻ qua API. [ĐỀ XUẤT]
- Trên thiết bị offline (tuỳ chọn): chuyển giọng nói thành chữ (Whisper cỡ nhỏ), đọc văn bản thành giọng nói. [MỞ]

---

## 10. Phần cứng

| Giai đoạn | Phần cứng | Ghi chú |
|---|---|---|
| Bước 0 | Không. Chạy shell, runtime, daemon trong một cửa sổ trên Linux | Bắt đầu ở đây |
| Bước 1 | Raspberry Pi 5 (1GB đủ, 2GB dư dả) + Touch Display 2 (5" hoặc 7") + nguồn + pin + vỏ | Khoảng 150–250 USD (giá tháng 11/2026; giá Pi biến động vì giá RAM) |
| Bước 2 | Handheld ARM chạy Linux, hoặc thiết bị e-ink cho đọc | [MỞ] |

Giới hạn đã biết:

- Pi 5 không có chế độ ngủ tử tế: hao pin khi để không. Đây là giới hạn lớn nhất cho bản mang theo người.
- Pi 5 chỉ giải mã phần cứng HEVC; H.264 do CPU làm (1080p vẫn ổn); không có AV1.
- Gõ tiếng Việt trên shell kiosk khó: ưu tiên nhập bằng giọng nói, bàn phím ở mức tối thiểu.
- Camera trên Linux di động kém: không dựa vào camera.

---

## 11. Ngoài phạm vi và giới hạn đã biết

- DRM (Netflix, Spotify streaming): không làm được.
- Nhắn tin, gọi điện hai chiều thời gian thực (Zalo, Messenger): để điện thoại.
- Ngân hàng, passkey, 2FA: để điện thoại.
- iOS: không có đường cài app tự do; hệ thống này không nhắm iOS.
- Feed cá nhân sau đăng nhập của mạng xã hội đóng: chỉ làm khi được duyệt từng trường hợp (6.4).

---

## 12. Lộ trình

> **Đã thay thế (2026-11-11).** Lộ trình Bước 0 hiện hành nằm ở `docs/design/step0.md`; khi lệch nhau, `step0.md` thắng. Thay đổi chính so với bản 0.1: thiết bị Bước 0 là host web (PWA) trên Android thay vì cửa sổ trên laptop; trọng tâm là luồng tạo/sửa app, schema thẻ + host web, và tuỳ biến OS tầng 1; adapter nội dung, player, điều khiển tai nghe và phương thức nhập đặc biệt được hoãn.

| Bước | Nội dung |
|---|---|
| 0 | Xem `docs/design/step0.md` (M0–M5) |
| 1 | Host native (Rust + `wasmtime` + bộ render) trên Pi 5 hoặc điện thoại cũ chạy postmarketOS |
| 2 | Adapter nội dung, player dịch vụ OS, schema lớn dần, tuỳ biến tầng 2 |

Hết mỗi bước: dừng lại, tóm tắt những gì đã làm, chờ chủ máy xác nhận.

---

## 13. Câu hỏi mở

- [ ] Database: D1, SQLite trên máy ở nhà, hay Postgres?
- [ ] Bộ render: LVGL hay Slint?
- [ ] Ngôn ngữ viết app WASM mặc định: Rust, TinyGo, hay AssemblyScript/JS qua công cụ của Component Model?
- [ ] Ngôn ngữ cho shell, daemon, bộ render: C (khớp LVGL), Rust, hay hỗn hợp?
- [ ] Có kèm engine web làm app riêng để duyệt web tổng quát không?
- [ ] Khoá `owner` nằm ở đâu: trên thiết bị, trên điện thoại, hay khoá phần cứng?
- [ ] Gộp hay giữ riêng dữ liệu nhạc/sách nói (`manifest.json`) và YouTube (`library.json`) khi chuyển sang `ContentItem`?
- [ ] Phần cứng Bước 2: handheld ARM nào, hay e-ink?
- [ ] Có cần kênh liên lạc riêng (ví dụ dựa trên Matrix) không, hay để hẳn phần liên lạc ngoài phạm vi?
