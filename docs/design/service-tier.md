> **Design note, first written 2026-11-18. Kept as it was written; it is not a description of the code today.**
> Built in part. The manifest described here is not the real one, and running a forked repository or an arbitrary image was never built. What is enforced today: `docs/service-security.md` and `docs/security-claims.md`.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Service tier — backend/server apps trên VM (container + proxy)

## Context (vì sao)
App hiện tại đều là **WASM frontend** (chạy iframe trình duyệt) + dùng capability do OS mediate
(net/ai/files/data) + entity DB làm state chung. **Không app nào có server riêng.** Nhiều thứ
cần backend sống-lâu: DB thật, API, job nền, hoặc **fork một repo open-source về self-host**
(tool có web UI riêng). Những cái đó không chạy được dưới dạng WASM-frontend.

Server chạy **trên VM** — máy always-on duy nhất (laptop Linux chạy orchestrator 24/7; display
ngủ, VM không). Nên cần **tầng app MỚI: "service"** — backend chạy trong **container** trên VM,
cô lập, nối tới frontend/user qua orchestrator làm **reverse-proxy**.

## Hai tầng song song (không thay cái cũ)
```
WASM app  : Rust→WASM, iframe trình duyệt, capability-sandbox, trust tí hon      (mặc định)
service   : container trên VM (rootless), isolation cấp OS, trust lớn → owner duyệt  (mới)
```
App "có server" = frontend WASM (browser) + service container (VM) + orchestrator proxy nối 2 cái.
Service thuần (self-host tool có UI riêng) = chỉ container + proxy; shell mở UI nó trong iframe
sandbox (origin riêng, không chạm được shell).

> **Cập nhật:** phần an toàn runtime (secrets mediated, egress deny-default, owner-approval envelope)
> đã LÀM — xem [service-security.md](../service-security.md). Mục spec bên dưới là bản thiết kế gốc.

## Hai MỨC service (đã build) — [BUILT L1 + L2]
- **Level 1 — kho nền từ catalog** (`add_backing_service {kind}`): chạy một **image curated tin cậy**
  (Redis/Postgres) làm backing store. Không build, không agent — chỉ `podman run` image trong
  `SERVICE_CATALOG`; **chỉ các image này** (không pull tuỳ ý). Service khác gọi nó **bằng tên**
  `pai-svc-<id>` trên internal net (vd `pai-svc-redis:6379`). Password tự-sinh vào vault; chi tiết
  [service-security.md](../service-security.md).
- **Level 2 — server tuỳ biến** (`create_service`): agent (claude -p, bwrap-confined) viết
  server+Dockerfile → `podman build` → health-check grantless → envelope → owner duyệt → chạy.
  `service-build.mjs`.

### Hợp đồng builder (service-build.mjs basePrompt — những gì agent được bảo)
- Listen trên `process.env.PORT`; **`GET /healthz` = LIVENESS, phải trả 200 KHÔNG chạm DB/dep** và
  server phải boot được **kể cả khi backing store / secret chưa có** (kết nối **lười**, không crash
  lúc khởi động). ← bắt buộc vì health-check chạy **grantless** (xem service-security.md). Đã kiểm
  thực tế: Task API dùng Postgres vẫn qua health grantless nhờ lazy-connect.
- State riêng → `/data` (volume bền). User-data chung → **data socket** `PAI_DATA_SOCK`
  ([service-data.md](service-data.md)). Host ngoài đã duyệt → **net socket** `PAI_NET_SOCK` (không
  có mạng thô). Secret → `process.env.<NAME>` + khai `[capabilities.secrets]`. Backing store →
  `pai-svc-<id>`. Agent **không có Bash** (chỉ Read/Write/Edit; host build+chạy hộ).

### Đã kiểm end-to-end (real podman + real agent)
- URL shortener (dep-free, lưu `/data`): build → CRUD → 302 redirect → dedupe → 404 ✓.
- Task API + Postgres (npm `pg`, Level 1+2, secret chia sẻ): build → health grantless → CRUD →
  **data sống qua restart** (persist Postgres) ✓.
- `service-security-verify.mjs` 18/18: egress chặn, secret chỉ-cái-cấp, redis reach-by-name.

## Đã có — tái dùng
- Docker trên VM (29.6). **Khuyến nghị rootless** (podman rootless / rootless-docker): docker
  socket mặc định = root-tương-đương → tránh. Container runtime phải **rootless** mới giữ được
  guarantee "service không leo quyền ra host".
- Orchestrator HTTP (`server.mjs createServer`, route theo `url.pathname`, có sẵn mẫu
  `/file/blob/`, `/presentations/` prefix) → cắm **proxy `/svc/<id>/*`**.
- Secrets vault `~/.config/pai-os/secrets.json` (700) + mẫu `loadR2` (đọc `.r2`) → thêm
  `.services.<id>` secrets, **inject vào env container, không bao giờ vào repo/request/log**.
- Approval owner (device-sign) + pipeline sign → **chạy service = sensitive → owner duyệt**.
- Idea sandbox từ file-edit Mode B (no host-fs, no owner-key, cap tài nguyên) — nâng lên container.

## Thành phần cần xây

### 1. Container runtime (rootless) + lifecycle
`orchestrator/runtime/services.mjs`: wrap runtime (podman/rootless-docker): `build(spec)`, `start(id)`,
`stop(id)`, `status(id)`, `logs(id)`, `remove(id)`. Mỗi service = 1 container, tên `pai-svc-<id>`,
restart-policy, **resource caps** (`--memory --cpus --pids-limit`), **không mount host-fs**
(chỉ volume riêng của service), **network** riêng (bridge hạn chế egress nếu cần).

### 2. Service manifest (`service.toml` trong bundle service)
```
id, name, kind="service"
[service]
image = "..."            # HOẶC build = "Dockerfile" / repo
port = 8080              # cổng NỘI BỘ container
health = "/healthz"      # endpoint health-check
[service.resources] memory="512m" cpus="1" disk="1g"
[service.secrets] needs = ["OPENAI_KEY", ...]   # tên secret, lấy từ vault, inject env
[service.net] egress = "none|allowlist|open"     # chính sách mạng lúc CHẠY
[service.data] read/write = ["<entity type>"]    # (tuỳ) bridge tới entity DB qua proxy + grant
```

### 3. Build flow (fork repo → build → chạy)
- Nguồn: image có sẵn, HOẶC **clone repo + build** (`docker build` trong builder cô lập).
- **Build cần MẠNG** (kéo dep) → chạy build trong container **không mount secret/DB/host-fs**;
  mã độc postinstall/build.rs chỉ thấy chính nó → không chạm đồ của anh. Supply-chain **contained**.
- Artifact = image → `start` trong container runtime chạy (isolation như trên).

### 4. Orchestrator = reverse-proxy + supervisor
- Route `ALL /svc/<id>/*` → forward tới `127.0.0.1:<hostPort>` của container (map port nội bộ).
  Kiểm **owner/device auth** ở proxy (service không phơi ra ngoài trực tiếp, chỉ qua orchestrator).
- Supervisor: start khi boot (nếu enabled), health-check + restart, stop/remove; log vào activity.
- Frontend WASM gọi service qua `${ORCH_URL}/svc/<id>/...` (same-host → CSP connect-src đã cho).
  Self-host-UI: shell mở iframe sandbox tới `/svc/<id>/` (origin riêng, không chạm shell).

### 5. Secrets mediated
Service cần key (OpenAI, DB pass…) → khai báo tên trong manifest; orchestrator đọc từ **vault**,
**inject vào env container lúc start**, KHÔNG để trong repo/image/log/request. Đổi key = sửa vault,
service không đụng. (Y hệt nguyên tắc ai/net key hiện tại.)

### 6. Master + device
- Master tool `run_service {repo|image, ...}` / `stop_service` / `service_status` (owner duyệt
  lúc start lần đầu — sensitive). Hoặc giai đoạn đầu chỉ CLI/manifest thủ công.
- Device: tile/cửa sổ "service" — trạng thái (chạy/dừng/health), nút Start/Stop/Mở, log. Mở =
  iframe sandbox tới `/svc/<id>/`.

## Security model (phần quan trọng nhất)
- **Rootless container** (không dùng docker-socket-root) → service không leo ra host.
- **Không mount**: host-fs, `~/.config/pai-os` (khoá/secret), DB Shedware, repo, service khác.
  Chỉ volume riêng của chính service.
- **Resource caps** (mem/cpu/pids/disk) → không DoS VM.
- **Network policy**: mặc định egress hạn chế/allowlist; "open" chỉ khi owner chấp nhận (service
  phone-home là lựa chọn của anh, nhưng vẫn không chạm được đồ anh).
- **Owner duyệt** chạy service (sensitive) + duyệt network "open" + duyệt từng secret cấp.
- **Build cô lập**: supply-chain độc chỉ hại được trong hộp build, không ra ngoài.
- **Proxy-only exposure**: service không bind cổng public; chỉ orchestrator (auth) tới được.
- Rủi ro còn lại: container escape (lỗ kernel — rootless + profile siết giảm mạnh); app anh chọn
  chạy thì hành vi của nó là của nó (trong hộp). Đây là **trust model của container**, khác hẳn
  capability-sandbox của WASM — chấp nhận có ý thức.

## Fork-repo-build-xài (trả lời trực tiếp)
An toàn CHO DỮ LIỆU anh **vì container isolation** (không thấy khoá/DB/đồ anh), build-net
contained, resource-capped, proxy-only. KHÔNG phải tầng WASM — là "chạy service tin-cậy-vừa
trong hộp". Rootless là điều kiện cần.

## Scope + ước cỡ (LỚN — tầng lớn nhất từ trước tới giờ)
- **MVP (medium-large):** 1 service từ image/Dockerfile → rootless container isolated + resource
  cap + supervisor start/stop/health + proxy `/svc/<id>/` (auth) + manifest tối thiểu + owner
  duyệt. Đủ self-host 1 tool / chạy server 1 forked repo, mở từ shell. Manifest thủ công (chưa master).
- **Full (large):** + build-from-repo cô lập + secrets mediated + network policy + data-API bridge
  (service đọc entity qua proxy + grant) + master tools + device UI + autonomy/schedule tie-in + logs/metrics.
- **Tổng = LARGE.** Tái dùng orchestrator HTTP + approval + vault; phần mới nặng là **container
  lifecycle + reverse-proxy + isolation hardening + rootless setup**.

→ Khuyến nghị: làm **MVP mỏng trước** (chạy 1 container + proxy + stop, rootless, manifest tay) để
chứng minh hình dạng + rootless isolation THẬT, rồi mới xây máy móc PaaS (build-repo, master, UI).

## Verification
- Rootless: service chạy KHÔNG đọc được `~/.config/pai-os` + KHÔNG thấy DB/host-fs (exec vào
  container thử `cat` → fail / không tồn tại).
- Isolation: container escape test cơ bản; resource cap chặn fork-bomb/OOM (service chết, VM sống).
- Proxy: `/svc/<id>/healthz` qua orchestrator OK; truy cập trực tiếp cổng container từ ngoài = chặn.
- Secrets: key chỉ có trong env container, KHÔNG trong image/log/`docker inspect` của người ngoài vault.
- Build cô lập: build repo có postinstall "đọc ~/.config/pai-os" → fail (không mount).

## Sequencing (MVP trước)
1. `services.mjs` rootless wrapper (podman/rootless-docker) + resource caps + no-mount.
2. Proxy `/svc/<id>/*` trong server.mjs + auth. 3. manifest `service.toml` tối thiểu + 1 service
mẫu (vd 1 API nhỏ). 4. supervisor start/stop/health + activity log. 5. verify isolation/proxy/caps.
→ (sau) 6. build-from-repo cô lập. 7. secrets mediated. 8. master tools + device UI. 9. data bridge + autonomy.

## Operating a service after it is built

A service that only boots is not a working service. These pieces let the owner and the master run one.

- **Source store.** The agent's worktree is saved to `orchestrator/registry/services-src/<id>/` on a
  successful build (a service built earlier is copied out of its image once). The master is shown the
  source and recent logs of the service in focus.
- **Probe container.** The build-time health check runs as `<id>--probe` and never touches the registry
  row, so a live service keeps running while its next version is verified.
- **modify_service.** Seeds the worktree from the stored source. If the new envelope reaches nothing new
  (no new secret, host, data type or connector name) it swaps in without approval. Otherwise the owner
  signs again.
- **Settings.** `service.toml` `[config]` lists non-secret env settings with defaults. The owner changes
  them with `set_service_config` (stored on the registry row, injected at launch, no rebuild).
- **Readiness.** `GET /readyz` returns 200 `{ok:true}` or 503 `{ok:false, missing:[...]}`. The approval
  and restart messages report this together with missing vault names, instead of "running".
- **Secrets.** `ask_secrets` shows a form on the owner's device. Each value is device-signed and posted to
  `/secret/set`, which accepts only names that service was approved to use, then restarts it.
- **Net socket.** `body_base64` uploads exact bytes, `binary:true` returns `body_base64`. Limits are
  64 MiB each way and 5 minutes. A cut response carries `truncated:true`. Known providers get their own
  auth header (`HEADER_AUTH` in `net.mjs`).
- **WebSocket.** `[capabilities.net] ws=["host"]` is a separate allowlist, shown on its own line of the
  approval card. `POST /net/ws {url, headers, send:[{text}|{base64}], until}` runs one bounded exchange
  (`wsExchange` in `net.mjs`): connect, send, collect frames until a text frame contains `until`, the
  remote closes, 5 minutes or 64 MiB. The reply carries `ended`; anything but the expected ending is an
  incomplete result. No long-lived stream. Adding a ws host on modify needs the owner's signature again.
- **Apps call services by connector.** `[connector] name="x"` in `service.toml` makes the service
  reachable by an app holding the `x` connector cap. Result shape is `{status, body}`.
- **Agent runs its code.** The service agent has `Bash(node:*)` in the bwrap cage and must run its tests.

Tests: `node orchestrator/tests/service-tier-test.mjs`, `node orchestrator/tests/net-test.mjs`.
- **Bucket capability.** `[capabilities.bucket] name="<registered id>" read=[...] write=[...]` gives the
  service a `PAI_BUCKET_SOCK` unix socket (`/bucket/list|head|get|put`). The orchestrator signs with vault
  creds and enforces the prefixes (`service-bucket.mjs`). Empty prefix lists grant nothing, `put` refuses to
  replace an existing object without `overwrite:true`, and there is no delete. A manifest that declares the
  bucket cap and also asks for `R2_*`/`S3_*`/`AWS_*` secrets is rejected at build time.
