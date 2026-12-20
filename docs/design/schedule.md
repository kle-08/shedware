> **Replaced on 2026-12-20 by [`../background-jobs.md`](../background-jobs.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# schedule — chạy nền trên VM (app tự làm việc theo lịch, kể cả khi máy tắt)

## Vấn đề
App hiện chỉ "sống" khi **DISPLAY mở** bơm tick (vd `setInterval` trong trình duyệt). Đóng máy/khoá
màn → app ngừng cập nhật. VM (orchestrator) luôn-bật nhưng thụ động — không tự đánh thức app. Muốn
**nền thật + autonomy** ("OS tự chạy") thì **lịch phải nằm ở VM**. `schedule` là hạ tầng **opt-in**:
KHÔNG retrofit app cũ; app mới khai báo `[capabilities.schedule] every="10m"` + xử lý
`on_event{source:"schedule"}`. Kênh server→client mà widget đọc được là **`data` (entities)** — app
nền ghi entity, widget trên máy hiển thị khi mở.

## Soi gương đúng mô hình trình duyệt
Trình duyệt: `sandbox.js` (shell tin cậy, mediate) ↔ `sdk.js` (dựng imports trong iframe sandbox) qua
postMessage. Server làm **y hệt**:
- **main thread** `app-runtime.mjs` (giữ db/entities, mediate net/ai/files/data, chấm quyền) ↔
- **worker_thread** `sched-worker.mjs` (chạy WASM untrusted, dựng imports) qua `parentPort`.
Tái dùng đúng message shapes + vòng async request-id → `onEvent` của sdk.

**Vì sao mỗi lần đánh thức = 1 worker riêng (bắt buộc):** Node `WebAssembly` **không có
epoch/fuel interruption** (khác wasmtime của host-test) → `loop{}`/OOM trong app **không ngắt hợp tác
được**. Cách kill cứng duy nhất là `worker.terminate()`. Nên: worker riêng/lần + timeout wall-clock
(main `terminate()`) + `resourceLimits` cap RAM (128MB).

## Vòng đời 1 lần đánh thức (worker)
1. `import(app.js)` từ `bundle_dir/web/`; `getCoreModule(name)=WebAssembly.compile(readFile)` (như
   `sandbox.js:51`); `mod.instantiate(getCoreModule, imports)`.
2. `imports` CHỈ dựng cho cap được cấp (sao từ `sdk.js`): ui/view/canvas/log = no-op (không màn,
   log→main); storage = Map seed từ snapshot, `put/delete`→post (quota `VALUE_MAX`); scratch =
   in-memory; data = query/get phục vụ từ snapshot, `commit` áp cục bộ + post→main; net/ai/files = trả
   request-id + post→main, nhận kết quả→`onEvent`.
3. `init()` (cold-start mỗi lần — worker mới; state đến từ storage/data) → `onEvent({source:"schedule"})`
   → chạy vòng async tới khi **hết pending** hoặc `MAX_ROUNDS`(64). Mọi throw → `{error}`; xong → `{done,stats}`.

## Mediator (main thread) — MỘT chỗ enforce
Worker không giữ db, không net/fs trực tiếp. Mọi hiệu ứng đặc quyền đi qua handler **đã có**:
- `net-get`/`net-post` → `handleNetGet/handleNetPost({app_id,...})` → **cap + allowlist host + daily-cap**
  (đọc `db.latestVersion(appId).caps`) — **y hệt đường client**, không nhân bản luật.
- `ai-ask` → `handleAiAsk`; `file-op` → `handleFileOp` (cap + daily-cap).
- `data-commit` → `handleData('commit', {app_id, ops})` (áp **write grants**; broadcast `data-change`).
- `storage-write` → buffer → persist atomic `registry/sched/<id>.json` khi xong.
- `log`/`notify` → `logActivity` (notify nền **chỉ log** — chưa có web-push tới máy đóng).
- Timeout `RUN_TIMEOUT_MS`(30s) → gửi synthetic-error cho request còn treo rồi `terminate()`; `finally`
  luôn `terminate()` + persist + `broadcast({type:"schedule-run"})`.
- Guard **chống chồng** (per-app in-flight) + **trần song song** (2 worker).

## Sweep (kernel scheduler)
`sweepScheduled()` chạy **mỗi 60s** (hạ tick scheduler xuống 60s; backup/nightly/distill vẫn gated theo
everyMs+hour → vô hại). Mỗi lượt: duyệt `db.allApps()`, app có `caps.schedule` + quá hạn
(`now-last>=every`) → **claim last-run TRƯỚC** (`registry/sched-state.json`, chống double-fire) →
`runner.runScheduled(id)` fire-and-forget (runner tự guard overlap). App tạo/xoá xử lý tự nhiên (đọc
allApps mỗi sweep). `every` parse: `30s`/`10m`/`1h`/`1d`. Có `POST /schedule/run {app_id}` cho test/"chạy ngay".

## capabilities.mjs
- Thêm `{ name:"schedule", sensitive:true, granted:(c)=>!!c.schedule }` — **KHÔNG có `import`**
  (schedule là khai báo thuần; app chỉ nhận `on_event{source:"schedule"}`, không import interface).
- Fix `allowedImports`: thêm `&& c.import` (tránh `out.add(undefined)` cho cap không-import).
- `parseManifestCaps`: parse `[capabilities.schedule] every="10m"`.
- `sensitive` → `gainedSensitive` tự buộc **owner duyệt** khi cấp (chạy nền không giám sát chỉ với app chủ đã duyệt).

## Mô hình an toàn
- **Isolation, as it really is (corrected 2026-12-18; see `docs/security-claims.md` §6):** one worker per
  run, ended by a wall-clock timeout (`terminate()`). The worker is a thread of the orchestrator and has the
  whole process's privileges; what limits the app is that it is handed only the import objects for its
  granted capabilities. The RAM limit covers the JS heap, not WASM memory. (This line used to say the
  worker had no database, no network and no filesystem: it does not hold them by convention only.)
- **Caps y hệt client:** imports chỉ dựng cho cap được cấp; net/ai/files qua handler (daily-cap +
  allowlist); data qua write grants — **một chỗ enforce** cho cả interactive lẫn scheduled.
- `schedule` **sensitive → owner device-sign khi cấp**.

## Giới hạn thành thật
- `notify` nền **chưa reach máy đóng** (chưa có web-push backend) → chỉ log (TODO).
- `storage` server-side là KV **riêng** (`sched/<id>.json`), tách IndexedDB của client; kênh
  server→client để widget đọc là **`data` entities**.
- Không retrofit app hiện tại (theo yêu cầu).

## Verify — `orchestrator/tests/sched-runtime-test.mjs` + fixture opt-in
- **A happy:** `runScheduled` → entity được tạo (client đọc được), key vào `sched/<id>.json`,
  `netUsageToday`+1, có SSE `schedule-run`.
- **B daily-cap:** `net.daily_cap=0` → app nhận "quá trần", không tạo entity → **main-thread gate**, không worker.
- **C allowlist:** host ngoài `hosts` → "host not in allowlist", run vẫn xong sạch.
- **D hang-bị-kill (quan trọng nhất):** fixture `loop{}`, `RUN_TIMEOUT_MS` ngắn → trả `{status:"timeout"}`,
  worker terminate, orchestrator vẫn sống. 1 app xấu không treo VM.
- **E sweep:** `every="1s"`, gọi `sweepScheduled()` cách nhau → chỉ fire đúng nhịp, ghi last-run, debounce.

Nguồn sự thật: `app-runtime.mjs` (mediator + timeout + storage), `sched-worker.mjs` (WASM + imports),
`capabilities.mjs` (cap schedule), `server.mjs` (sweep + runner + /schedule/run).
