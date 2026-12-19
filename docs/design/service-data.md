> **Design note, first written 2026-11-18. Kept as it was written; it is not a description of the code today.**
> The volume is built. The data API is built with another mechanism (a socket per service, no token). Snapshots are not.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Service data & storage — volume + data-API cho service (giữ "data = tài sản chung")

## Context
Service (container) hiện **ephemeral** — không ổ bền, mất data khi restart/rebuild. Thêm lưu trữ
thì có nguy cơ **silo**: service ôm user-data trong kho riêng → vô hình với OS/lens/master →
phá mô hình "app = lăng kính, data = tài sản chung". Spec này định nghĩa data story MẠCH LẠC cho
service, nối tiếp docs/design/service-tier.md + docs/design/entity-layer.md.

## Nguyên tắc (1 câu, bất di bất dịch)
> **User DATA (tài sản) → lớp entity của OS (data-API, chung + typed). Volume của service → CHỈ
> state RIÊNG/operational của nó** (cache, index, file làm-việc, thứ dựng-lại-được) — KHÔNG phải
> data chính của user.

- **Service custom (AI dựng cho chủ máy):** ghi user-data qua **data-API** → không silo, widget/master/
  app khác đều thấy.
- **Service fork bên thứ 3 (n8n, wiki…):** giữ DB riêng trong volume (silo **chấp nhận được** — đó
  là thế giới nội khối của nó; chủ máy self-host nguyên cục).

## Ba vai trò lưu trữ (không giẫm nhau)
| Nơi | Vai trò | Backup |
|---|---|---|
| **Entity DB** (sqlite, `entities.mjs`) | user data chung, typed (note/task/…) | → R2 (đã có) |
| **R2** (object) | **bytes**: file blob + backup. Nằm DƯỚI lớp file/entity | — (là sink) |
| **Service volume** (block, mỗi service) | state RIÊNG của service (SQLite/cache/index) | → snapshot R2 (tùy) |

R2 vs volume **khác công nghệ**: R2 = object (không chạy SQL); volume = ổ đĩa sống (cho SQLite/
Postgres). Không trùng. R2 vẫn là **một đích backup chung** (entity DB đã backup lên R2; volume
có thể snapshot lên R2 theo cùng nếp).

## Phần A — Service volume (persistence, NHỎ)
- `services.mjs startService`: thêm volume bền `-v pai-svc-<id>-data:/data` (named volume rootless)
  → service ghi SQLite/file vào `/data`, **sống qua restart/rebuild**. Vẫn **không mount host-fs**
  khác (chỉ /data của riêng nó).
- `service.toml`: `[service.volume] path="/data"` (tùy chỉnh mount point).
- Builder prompt: *"state nội bộ (DB nhỏ/cache/index) → ghi vào /data (bền). ĐỪNG để user-data
  quan trọng ở đây nếu nó nên chia sẻ — dùng data-API (phần B)."*
- (tùy) `snapshotVolume(id)` → tar /data → R2 `svc-backup/<id>/…` theo lịch backup sẵn có.

## Phần B — Data-API cho service (chống silo + chống mạo danh, VỪA)
Để service custom ghi vào **lớp entity chung** thay vì kho riêng:

1. **Grants:** `service.toml` khai `[capabilities.data] read/write/subscribe=["<type>"]` → orchestrator
   đăng ký cho serviceId → `appGrants(serviceId)` (server.mjs:467) hoạt động y như app.
2. **Reach orchestrator:** start container với host-gateway (`host.containers.internal:8790` — podman
   có sẵn; thêm `--add-host` nếu cần). Inject env `PAI_DATA_URL=http://host.containers.internal:8790`.
3. **Token auth (QUAN TRỌNG — bịt lỗ mạo danh):** hiện `/data/*` tin `body.app_id` do caller tự khai
   → service có thể khai id khác để lấy grants rộng hơn. Sửa:
   - Lúc start, orchestrator **sinh token ngẫu nhiên per-service**, giữ map `{token → serviceId}`
     (trong RAM + services.json), inject env `PAI_DATA_TOKEN`.
   - Service gọi `/data/*` kèm header `authorization: Bearer <token>`.
   - `handleData`: nếu có token hợp lệ → **serviceId lấy TỪ token** (bỏ qua body.app_id) → grants của
     service. Không token → đường app/shell cũ (body.app_id) giữ nguyên.
   → Service chỉ đụng được đúng type nó được cấp; không mạo danh app/service khác.
4. **SDK/snippet** cho service: builder được chỉ cách gọi (một hàm `osData.commit/query/get` dùng
   `PAI_DATA_URL` + `PAI_DATA_TOKEN`). Builder prompt dạy: *"user-data → osData (lớp chung); chỉ
   state riêng mới vào /data."*

## Security
- Token **scope đúng grants** của service (read/write/subscribe theo type, owner duyệt khi cấp).
- Volume **riêng từng service**, không mount host-fs khác → service không đọc chéo.
- Data-API vẫn typed + granted + provenance `service:<id>` (như `app:<id>`) → oplog truy vết được.
- Token chỉ hợp lệ khi service đang chạy; thu hồi khi stop.

## Ước cỡ
- **Phần A (volume): NHỎ** — 1 flag `-v` + parse volume trong manifest + prompt + (tùy) snapshot R2.
- **Phần B (data-API cho service): VỪA** — token issue/map + header-auth trong `handleData` + reach-host
  + manifest grants + SDK snippet + prompt. Tái dùng `entities.mjs`/`/data/*`/`appGrants` sẵn có.
- **Tổng: MEDIUM.** Làm **A trước** (service có lưu-trữ-thật ngay), **B sau** (nối vào tài sản chung).

## Verification
- A: start service dùng SQLite /data → ghi → `stop`+`start` lại → data CÒN (volume bền). Không mount
  host-fs khác (exec `ls /` không thấy repo/secret).
- B: service POST /data/commit kèm token → entity tạo với provenance `service:<id>`, widget/query OS
  thấy được (không silo). Token sai/thiếu → từ chối. Service khai body.app_id khác → vẫn chỉ grants của
  chính nó (token thắng). Type ngoài grant → chặn.

## Sequencing
A1 volume (`-v`, manifest, prompt) → A2 (tùy) snapshot R2. → B1 token issue+map+env khi start →
B2 header-auth trong handleData → B3 manifest grants + đăng ký serviceId → B4 SDK snippet + builder
prompt. Verify A rồi B.
