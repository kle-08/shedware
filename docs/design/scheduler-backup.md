> **Replaced on 2026-12-20 by [`../background-jobs.md`](../background-jobs.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Scheduler, backup & R2 (hạ tầng kernel)

Status: **[BUILT] + verified**. Nguồn sự thật: `orchestrator/runtime/scheduler.mjs`,
`orchestrator/storage/backup.mjs`, `orchestrator/storage/r2.mjs`. Đây là hạ-tầng **tất định (kernel)**:
chạy bất kể master; master có thể cưỡi lên trên cho *nội dung* tuỳ ý nhưng không tắt được
job an toàn.

## Scheduler (`scheduler.mjs`)

`createScheduler({logActivity})` → `register(name, everyMs, run, {hour?})`, `start(tickMs=15p)`,
`runNow`, `stop`. `lastRun` persist ở `registry/scheduler.json` (restart không spam job).
- `hour` (0–23) **ghim giờ** cho job (vd pass đêm 03:00) — chỉ nổ trong giờ đó,
  **trừ khi quá hạn** (lỡ ~2 chu kỳ, vd VM tắt lúc đó) thì catch-up bất kể giờ.
- Job registered: `backup` (24h) + `nightly` (20h, hour=3 → [design/overnight-improver.md](design/overnight-improver.md)).

## Backup (`backup.mjs`)

`snapshot(db)` (async) dump **entities + oplog + types + registry** →
- ghi **local** `orchestrator/backups/pai-<ts>.json` (prune giữ 7 bản) — sống qua DB hỏng,
- **upload R2** `backups/<file>` nếu R2 cấu hình — sống qua **VM chết**.
Phục hồi: `restoreInto(db, dump)` dựng lại vào DB trống; `fetchFromR2(file)` tải bản từ R2.
`POST /backup/run` chạy tay.

**Đã verify** end-to-end trên bucket thật: snapshot (22 entity, 52 oplog) → R2 uploaded →
tải lại từ R2 → restore vào DB rỗng → **đếm khớp**. Đóng rủi ro "mất VM là mất sạch".

## R2 (`r2.mjs`)

Client S3-compatible, **ký AWS SigV4 bằng tay** (node:crypto), không SDK. Creds đọc từ vault
`~/.config/pai-os/secrets.json` `.r2 {endpoint, access_key_id, secret_access_key, bucket}`
tại lúc gọi — **không vào request/log/chat**. Exports: `put/get/getBytes/del/list`
(`getBytes` = bytes nhị phân byte-exact, cho ảnh/blob; `list` = ListObjectsV2).
Dùng bởi: backup, files-capability (`file.mjs`), file-ingest (upload + blob + index).

**Lưu ý:** R2 chưa tự prune backup/blob cũ (local prune 7; R2 thì không) — đặt lifecycle
rule trên bucket hoặc thêm prune sau.
