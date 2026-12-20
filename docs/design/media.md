> **Design note, first written 2026-11-21. Kept as it was written; it is not a description of the code today.**
> Built in part: media by key, streamed through the orchestrator with a token. Presigned addresses and thumbnails made on the server are not.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# media capability — ảnh/video lớn trong app (host-render, không qua cây view)

App tier hiện **không làm được media thật**: UI gửi cả cây view dạng text mỗi lần vẽ, ảnh hiện inline là
base64 TRONG cây (cap ~256KB, re-serialize mỗi redraw). Ảnh 20MB đã nghẹn, video thì bất khả. Cần đưa
bytes **ra ngoài** cây serialize — đúng cách browser render `<img src>`/`<video src>` mà không nhét bytes
vào DOM text. Tham khảo mô hình của **một dự án riêng khác** (SvelteKit + Cloudflare Worker + R2, đã chạy ổn định — chỉ
HỌC code, KHÔNG đụng worker/bucket của nó).

## Thiết kế: media node
App chỉ **tham chiếu**, không cầm bytes:
- App phát một node media trong view: `{"t":"img"|"video","a":{"media-key":"up/<id>"}}` (attr `media-key`
  thay cho `src` base64). sdk (dựng DOM trong iframe app) nhận `media-key` → tạo `<img>`/`<video>` **thật**,
  `src` = **URL do OS cấp** cho đúng key đó (scoped namespace app).
- **Bytes KHÔNG qua cây view, KHÔNG qua WASM.** App đặt layout + nhận event (loaded/play); pixel/stream do
  browser + OS lo.

## Lấy media — theo mô hình của dự án đó
Dự án đó tách 2 đường, Shedware làm y vậy:
- **Ảnh → presigned R2 URL (redirect thẳng R2).** `<img>` theo 302 tới R2, nhanh, không gánh băng thông
  host. (r2.mjs có SigV4 sẵn → thêm `presignGet` ký URL query-param.)
- **Video/audio → stream SAME-ORIGIN qua Range/206** (KHÔNG redirect cross-origin — media element theo
  redirect cross-origin bị CORS, dự án đó né chính xác chỗ này). Orchestrator phục vụ `Range: bytes=a-b`
  → đọc R2 theo range (`getBytes` + range) → trả **206 Partial** với `Content-Range`/`Accept-Ranges`.
  `<video>` **tự gửi range → stream từng chunk**, seek mượt, không nạp cả file (= "chunk cho ổn định").
- **Upload lớn → multipart.** File ≥ ngưỡng (ở dự án đó: 100MB) → R2 multipart, part ~10MB, vài part song
  song (mở rộng `files::request_upload` hiện có).
- **Thumbnail/decode host-side.** Lưới nhiều ảnh → orchestrator (chrome/lib) sinh thumbnail nhẹ + cache;
  RAW (CR2/NEF…) browser không hiện → **giải mã host-side** sang JPEG trước. Gốc giữ nguyên để xem lớn/tải.

## Luồng dữ liệu (chốt với câu hỏi "thẳng R2 về shell?")
**R2 → (orchestrator cấp phép) → shell.** Không bao giờ đưa credential R2 cho browser; orchestrator luôn
chặn "chỉ đọc `apps/<id>/` của đúng app xin". Hai biến thể: proxy (bytes qua orchestrator) cho video
same-origin; presigned URL (fetch thẳng R2) cho ảnh/file lớn — orchestrator vẫn là chỗ ký + phân quyền.

## Cấp phép URL media (không device-sign mỗi chunk)
Không thể bắt owner ký từng range của video. Thay vào: orchestrator **mint một token ngắn hạn theo key**
(ký bằng khoá host) gắn vào URL media; endpoint verify token + scope `apps/<id>/`. Như capability-URL dùng
một lần/ngắn hạn. sdk/shell mint URL từ key app cung cấp → **app không bịa được URL tuỳ ý**.

## WIT / capability
- Cap mới `media` (hoặc gộp vào `files`): sensitive, owner-duyệt khi cấp (như `files`). App có nó mới phát
  được media node + nhận URL.
- Không cần import mới nếu dùng **view node `media-key`** (sdk route) — app chỉ phát dữ liệu, như hiện tại.
- Server: `GET /app-media/<id>/<key>` (Range-aware, token-auth, scope namespace) + `presign` cho ảnh +
  endpoint thumbnail.

## An toàn (và chỗ CẦN SOI KỸ)
- Phần tử media sống ở DOM nhưng **src do sdk/shell mint từ key** — app không cầm bytes, không bịa URL →
  **không exfil** (nó có gì mà lộ; URL là GET đồ của chính app, không phải chỗ nhận data).
- **Điểm mở duy nhất cần review kỹ:** CSP iframe app phải nới `img-src`/`media-src` thêm **đúng OS origin**
  (để `<img>/<video src>` tải được) — KHÔNG mở host khác. Exfil vẫn chặn (chỉ tải đồ OS của app, connect-src
  vẫn none cho fetch). Nhớ bài học hostile-probe: mọi nới CSP phải test lại bằng app thù địch.
- Endpoint phải **chặn path traversal** + chỉ phục vụ namespace của app xin (không đọc chéo app khác).

## Verify
- **Làm được + verify ở đây:** r2.mjs presign (SigV4), endpoint Range/206 + token + scope, multipart,
  thumbnail/decode host-side — test bằng node (mock/real R2) + có thể curl Range.
- **Cần MÁY THẬT:** render `<img>/<video>` + stream range + CSP mới trong browser (t không chạy browser) —
  chạy trên thiết bị, kèm chạy lại `sandbox-probe` sau khi nới CSP.
- Ở **JS-tier** việc này nhẹ hơn nhiều (shell render `<video>` chỉ là JS, không WIT/bindings) — ghi nhận.


