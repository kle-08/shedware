> **Design note, first written 2026-11-13. Kept as it was written; it is not a description of the code today.**
> Built in part, and differently: apps now declare and own their data types (`docs/data-contracts.md`); there is no offline queue of operations and no replay of the log.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Lớp entity tối thiểu, local-first — `docs/design/entity-layer.md`

> Tài liệu cho LLM/agent đọc cùng `docs/design/spec.md`, `docs/design/step0.md`, `docs/data-model.md`.
> Tiếng Việt; định danh/code/schema tiếng Anh. Trạng thái: **đề xuất, chưa có code**. Ngày: 2026-11-13.
> Đây là **lát cắt tối thiểu, local-first** của `data-model.md` — đủ để biến "mỗi app một kho riêng"
> thành "một kho chung, app là lăng kính", **không** kéo theo R2, Understand/ingest, index/embedding,
> hay migration. Những cái đó là mốc sau, không chặn lớp này. Nhãn [CHỐT]/[ĐỀ XUẤT]/[MỞ] như `spec.md`.

---

## 0. Mục tiêu và ranh giới

**Làm:** một kho dữ liệu có kiểu, dùng chung giữa app; app chỉ đọc/ghi kiểu được cấp; dữ liệu sống
lâu hơn app; master nhớ bằng entity thay vì kho riêng. Chạy **local trên laptop** (không cloud),
thiết bị giữ bản đệm để offline.

**KHÔNG làm trong lớp này (để mốc sau):** R2/đồng bộ nhiều thiết bị; pipeline Understand (trích xuất
từ tệp); index toàn văn/vector; công cụ migration schema tự động; hợp nhất xung đột phức tạp.

**Bốn tính chất phải đạt** (nếu không đạt thì lớp này vô nghĩa):
1. Xoá app → entity do nó tạo vẫn còn.
2. Hai app đọc chung một kiểu mà không biết nhau.
3. App xin quyền **theo kiểu** (`read type T`), host chặn nếu không cấp.
4. Master trả lời được từ entity, không cần bảng nhớ riêng.

**Kỷ luật tổng quát (từ `data-model.md` mục 0):** lõi (host/orchestrator/data layer) **không được**
chứa tên kiểu cụ thể (`shopping_item`, `invoice`…). Kiểu là **dữ liệu**, nạp từ registry lúc chạy.
Mỗi trường/thao tác thêm vào lõi phải qua **bài kiểm tra ba miền** (nêu ≥3 miền không liên quan cần nó),
ghi vào `decisions.md`.

---

## 1. Kiến trúc local-first

```
WASM app (iframe, network-sealed)
   │  import pai:os/data  (query/get/commit/subscribe)
   ▼
SDK trong iframe  ──postMessage──►  Shell (host-web)
                                      │  - entity cache + op queue (IndexedDB)  → trả lời offline
                                      │  - scratch riêng từng app
                                      ▼  HTTP/SSE khi online
                                 Orchestrator (laptop)
                                      │  - KHO CANONICAL: node:sqlite
                                      │    (entities, oplog, types)
                                      │  - kiểm quyền theo kiểu, đóng dấu provenance
                                      └  master đọc/ghi trực tiếp kho này (D6)
```

- **Nguồn sự thật = orchestrator node:sqlite trên laptop.** "Local-first" ở đây = **máy của chủ máy**,
  không cloud. Thiết bị **không** fetch thẳng (sandbox giữ nguyên, `connect-src 'none'`); mọi lời gọi
  `data` của app đi qua SDK → shell → orchestrator, y như `storage` hiện mirror qua shell.
- **Offline:** shell giữ bản đệm + hàng đợi op trong IndexedDB; `query/get` trả từ đệm; `commit` ghi đệm
  + xếp hàng; đẩy lên orchestrator khi có mạng; `subscribe` = shell đẩy sự kiện thay đổi vào iframe.
- **Vì sao kho canonical ở orchestrator, không ở thiết bị:** master chạy ở orchestrator và cần đọc
  entity (D6). Để truth ở đó thì master đọc trực tiếp; thiết bị chỉ là lăng kính + đệm. [ĐỀ XUẤT]

---

## 2. Mô hình dữ liệu (tối thiểu)

### 2.1 Entity (phong bì)

```json
{
  "id": "ent_<ulid>",
  "type": "<tên kiểu đã đăng ký>",
  "type_version": 1,
  "data": { },
  "links": [ { "rel": "part_of", "to": "ent_..." } ],
  "provenance": { "created_by": "owner | master | app:<id> | adapter:<name>" },
  "status": "active | archived",
  "created_at": "...",
  "updated_at": "..."
}
```

- `id` = ULID ổn định. Lõi **không diễn giải** `data` — chỉ lưu/lấy/lọc theo `type`.
- Cắt so với `data-model.md` 2.2 cho MVP: bỏ `from_sources/method/locator/confidence` (thuộc Understand),
  giữ chỗ thêm lại sau. `status` chỉ `active|archived` (chưa `superseded` vì chưa có merge).
- Giới hạn: một entity ≤ 64KB — **nay ÉP Ở HOST** trong `entities.commit` (create + patch; `tooBig`,
  env `PAI_ENTITY_MAX`), trả lỗi "too large" chứ không sập. Trước chỉ "kiểm hai phía" trên giấy (SDK),
  host không ép → app/service có thể nhét blob base64 vào entity. Nay chặn → **blob phải dùng `files`**.

### 2.2 Nhật ký chỉ-thêm (oplog) — nguồn sự thật của thay đổi

```json
{ "op_id": "<ulid>", "ts": "...", "actor": "owner|master|app:<id>|adapter:<name>",
  "kind": "create | patch | link | unlink | archive",
  "target": "ent_...", "payload": { }, "inverse": { }, "reason": "..." }
```

- Trạng thái hiện tại = **gộp oplog**; bảng `entities` là bản chụp (cache) để query nhanh.
- `inverse` cho hoàn tác (D3). MVP: **chỉ-thêm, không xoá cứng**; "xoá" = `archive`.
- Xung đột hai op cùng trường: MVP **last-writer-wins theo `ts`, ghi cảnh báo vào log**; merge tử tế để [MỞ] (mốc sau). Không giả vờ giải quyết.

### 2.3 Type registry

```json
{ "name": "<type>", "version": 1, "description": "...", "json_schema": { }, "sensitivity": "normal|sensitive" }
```

- **Kiểu lõi đi kèm (tối thiểu):** `file` (bọc metadata một tệp), `note` (văn bản tự do), `utterance`
  (một lượt hội thoại owner↔master, mục 4.1). `content_item` để lại cho khi làm adapter. [ĐỀ XUẤT] — các
  kiểu này qua được bài kiểm tra ba miền (mọi miền đều cần "tệp", "ghi chú tự do", và hội thoại hiện được).
- Kiểu khác **do master đề xuất** → thành thẻ `decision` (lý do + schema + ví dụ) → **chủ máy duyệt + ký owner**
  mới đăng ký (D5). App không tự đăng ký kiểu.
- MVP **chưa làm đổi schema/migration**; `type_version` cố định 1. Đổi schema = mốc sau.

### 2.4 Quan hệ (links)

Tập lõi nhỏ: `part_of`, `refers_to`, `derived_from`. Quan hệ khác dùng tên có tiền tố miền, không thêm
vào lõi. [ĐỀ XUẤT]

---

## 3. Lăng kính: quyền và interface

### 3.1 Manifest (thay `storage = "own"`)

```toml
[capabilities.data]
read      = ["<type>", "..."]   # danh sách kiểu; "*" CHỈ master, app không được
write     = ["<type>", "..."]
subscribe = ["<type>", "..."]
scratch   = true                # ngăn nhỏ riêng app, chỉ cho trạng thái giao diện (không phải dữ liệu chung)
```

- Thiếu quyền → host **không cấp import** tương ứng (nguyên tắc capability hiện có).
- Kiểu `sensitive`: cấp cho một app cần chữ ký **owner** (không chỉ agent).
- `scratch` = kế thừa `storage` cũ, thu hẹp phạm vi: chỉ trạng thái UI của riêng app (vd tab đang mở),
  không dùng để chứa dữ liệu người dùng.

### 3.2 Interface host ↔ app (WIT, phác)

```wit
interface data {
  query:     func(filter: string) -> result<string, string>;   // phân trang + giới hạn kích thước
  get:       func(id: string) -> result<option<string>, string>;
  commit:    func(ops: string) -> result<string, string>;       // host kiểm quyền theo kiểu + đóng dấu provenance
  subscribe: func(filter: string) -> result<string, string>;    // thay đổi đến qua on-event
}
interface scratch {   // thay cho storage cũ, phạm vi riêng app
  get: func(key: string) -> result<option<string>, string>;
  set: func(key: string, value: string) -> result<_, string>;
  delete: func(key: string) -> result<_, string>;
}
```

- App **không tự đặt** `provenance.created_by`; host đóng dấu `app:<id>`.
- `filter` = JSON nhỏ `{type, where?, limit?, cursor?}`; host từ chối filter chạm kiểu ngoài quyền.
- Mọi chuỗi qua ranh giới có giới hạn, kiểm hai phía, quá thì trả lỗi (không sập host).

### 3.3 Chia sẻ + xoá app

- App chia sẻ **qua entity chung + sự kiện `subscribe`**, không nói chuyện trực tiếp.
- Xoá app: host xoá bundle + `scratch`, ghi op `app_removed`. **Entity do app tạo giữ nguyên**,
  `created_by` vẫn là `app:<id>` dù app không còn.

---

## 4. Master nhớ bằng entity (D6) — thay bảng `conversation`

D6 cấm **kho nhớ ẩn**, không cấm hội thoại. Tách hai loại nhớ, cả hai đều là entity (không giấu):

**4.1 Ngữ cảnh làm việc (transcript) — giữ, nhưng thành entity.**
- Thêm kiểu lõi **`utterance`**: mỗi lượt owner nói / master đáp = một entity `utterance`
  (`{role, text, refers_to?}`, provenance `owner` hoặc `master`). Qua bài kiểm tra ba miền: bất kỳ
  hệ có hội thoại người↔trợ-lý đều cần một "lượt nói" hiện được, xoá được.
- Master đọc **vài `utterance` gần nhất** làm ngữ cảnh (resolve "nó/vừa nãy/sửa tiếp", fallback) — y như
  bảng `conversation` của MA2, nhưng giờ **chủ máy xem/xoá được, nằm trong kho chung** → đúng D6.

**4.2 Trí nhớ bền — entity riêng.**
- "Nhớ giùm X" = master **tạo/sửa một entity** (kiểu `note`/`fact`…), provenance `created_by: master`,
  hiện trong lịch sử, chủ máy xem/sửa/xoá. Không chôn trong transcript.

**4.3 Fallback dùng ground-truth từ oplog (tốt hơn MA2).**
- Công cụ master **đọc**: `search`, `get`, `neighbors`, `history`. `history` = đọc **oplog** (mục 2.2):
  master/app **thực sự đã làm gì** (op + actor). Không có công cụ ghi vào kho nhớ riêng.
- Để sửa chữa, master kết hợp **`utterance` (đã nói gì)** + **`history` (đã làm gì thật)** → thấy cả ý định
  lẫn kết quả. Cái này chữa đúng điểm yếu MA2: transcript cũ chỉ ghi lời đáp, không ghi có hành động hay
  không, nên master từng "nói Ok sẽ sửa mà không phát action" (bug a235fba); với oplog, master thấy
  "lần trước nói sửa nhưng KHÔNG có op" → biết hỏng, làm lại.

**Hệ quả:** bỏ bảng `conversation` của MA2 (kho ẩn), chuyển thành entity `utterance`. [ĐỀ XUẤT] — hoà giải
chi tiết ở mục 6.

**4.4 Khung chat bền (không chỉ thanh lệnh).**
- Hiện tại chỉ có **thanh lệnh** (`/say`: one-shot "làm X", thẻ hiện rồi mất). Cần thêm **khung chat
  truyền thống**: luồng `utterance` cuộn lại được như LLM-chat — để master *trò chuyện, hỏi lại, gợi ý,
  hiểu chủ máy dần*, không chỉ thực thi.
- **Hợp nhất UX [ĐỀ XUẤT]:** luồng chat là giao diện chính; cùng một master vừa trò chuyện vừa ra tay
  (build/sửa/mở). Thanh-lệnh cũ = ô nhập của luồng này. Kết quả hành động hiện ngay trong thread.
- **Cá nhân hoá / preference:** master **chắt lọc** từ chat thành entity bền, vd kiểu `preference`
  (`{key, value}`: "thích theme tối", "trả lời ngắn gọn"). Low-risk thì tự tạo (có provenance, chủ máy
  thấy/sửa/xoá — đúng D6); đổi cấu trúc thì theo D5 (đề xuất → duyệt). Mỗi lượt master đọc `preference`
  + lịch sử liên quan → recommend hợp gu. **Đây là cách OS "học chủ máy" mà không có kho ẩn.**
- **Quy mô [MỞ→mốc index]:** chat dài không nhét hết vào context. MVP = cửa sổ gần đây + `preference`
  entity (đủ cá nhân hoá cơ bản). "Nhớ mọi thứ đã nói" = **truy hồi ngữ nghĩa** (search/embedding trên
  `utterance`+entity) — mốc index hoãn; vì utterance đã là entity nên index cắm lên được, không thiết kế lại.

**4.5 Bản chất của LLM chat.**
- **Một bộ não duy nhất = master đã có**, không đẻ "AI chat" riêng. Khác biệt chỉ là `reply` thành lời
  trò chuyện thật + được nạp thêm ngữ cảnh để cá nhân hoá.
- **Stateless mỗi lượt.** Một lượt `claude -p` (không tool ghi) được nạp gói ngữ cảnh: vài `utterance`
  gần đây + `preference` của owner + vài mẩu entity liên quan (orchestrator truy hồi) → trả `{reply,
  actions, remember?}`. **"Hiểu người dùng" nằm ở ENTITY, không ở model/session** — tắt bật lại vẫn hiểu
  vì entity còn. Đây là lý do cá nhân hoá được mà vẫn đúng D6 (trí nhớ là dữ liệu owner thấy/sửa được).
- **Cập nhật preference không tự ghi:** model **đề xuất** qua action `remember` (một `preference` entity);
  lớp tất định **commit** + đóng dấu provenance (low-risk tự commit, đổi cấu trúc thì duyệt — D5). Giữ
  ranh giới "AI quyết, lớp tất định thực thi, thẩm quyền khoá cứng".
- **Model đổi tier được** (`PAI_MASTER_MODEL`, mặc định sonnet) vì trí nhớ không dính vào model.

---

## 5. Lộ trình (mốc nhỏ, mỗi mốc dừng + tóm tắt + cách kiểm + chờ chủ máy; không bịa số)

- **E0 — Hợp đồng.** `contracts/entity.schema.json`, định dạng type-registry, `oplog.schema.json`,
  interface `data` + `scratch` trong WIT, `[capabilities.data]` trong manifest schema. Validator
  (Node+ajv như M0) + ví dụ hợp lệ/không hợp lệ cho **≥2 miền** (bộ dữ liệu tổng hợp, không dữ liệu thật).
  Áp bài kiểm tra ba miền cho từng trường lõi, ghi `decisions.md`. *Chưa có runtime.*
- **E1 — Kho canonical + API (orchestrator).** node:sqlite: `entities`, `oplog`, `types`. Endpoint
  `query/get/commit/subscribe`; kiểm quyền theo kiểu; đóng dấu provenance; seed kiểu lõi `file`,`note`.
  host-test fuzz giới hạn kích thước. Test từ bộ dữ liệu tổng hợp ≥2 miền (cùng một đường code).
- **E2 — Lăng kính trên thiết bị.** SDK cấp import `data`/`scratch` theo manifest; shell proxy sang
  orchestrator + cache IndexedDB + hàng đợi offline; `storage` cũ → `scratch`. **Chuyển một app có sẵn
  (đi-chợ) sang entity** làm bằng chứng; biểu diễn: xoá app → data còn; app thứ hai đọc chung.
- **E3 — Master nhớ bằng entity (D6).** Thay bảng `conversation`; công cụ `search/get/neighbors/history`;
  "nhớ" = tạo entity. Hoà giải MA2.

**Để mốc sau (không trong lớp này):** R2/đồng bộ; Understand/ingest; index/embedding; migration schema;
merge xung đột tử tế; `content_item`/adapter.

---

## 6. Đụng gì ở code hiện có

- `spec.md` 4.3 `storage="own"` → `[capabilities.data]` + `scratch`. `step0.md` 5.1 tương tự.
- Interface `storage` → tách thành `data` (chung) + `scratch` (riêng). App hiện dùng `storage` phải chuyển.
- **MA2 `conversation` table → entity** (D6). Cần hoà giải: giữ tạm song song rồi chuyển, hay thay thẳng — [MỞ].
- **DB registry hiện tại** (bảng `registry` của app/version) **khác** kho entity: registry là siêu dữ liệu
  *app* (bundle, chữ ký, version), entity là *dữ liệu người dùng*. Giữ riêng, nhưng cùng một node:sqlite.
  Vụ lệch DB↔host-web trước đây là ở registry app, không phải entity — lớp này không tự sửa nó.
- Template app: ví dụ no_std hiện ghi `storage` → cần ví dụ mới ghi `data` (một kiểu khai báo).

---

## 7. Câu hỏi mở (chốt khi làm, ghi `decisions.md`)

- [MỞ] Entity envelope 2.1 đã đủ tối thiểu chưa — thiếu trường nào cần ≥3 miền?
- [MỞ] `filter` của `query`: cú pháp where tối thiểu tới đâu (bằng/chứa/khoảng)?
- [MỞ] Offline: đóng gói op thành lô + thứ tự áp lại khi online; last-writer-wins có đủ cho MVP không.
- [MỞ] Hoà giải MA2: thay thẳng `conversation` hay chạy song song.
- [MỞ] Kho cục bộ ở thiết bị: IndexedDB thuần hay SQLite-wasm (chọn cái dễ đổi, ghi lý do).
- [MỞ] `scratch` có cần giới hạn tổng dung lượng riêng không.
