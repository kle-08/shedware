> **Replaced on 2026-12-20 by [`../services.md`](../services.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Service security — envelope duyệt + secrets + egress deny-default

Khoá nốt lỗ an toàn của service tier: service là **code server do AI viết**, chạy nền, có thể đụng
dữ liệu + khoá của chủ. Ba thứ khớp nhau để việc đó an toàn mà **KHÔNG cần chủ review code**.
Nguồn sự thật: `orchestrator/{services,service-build,server}.mjs`. Bổ sung cho
[design/service-tier.md](service-tier.md) + [design/service-data.md](service-data.md).

## Nguyên tắc: duyệt "chạm được gì", không duyệt "viết gì"
Chủ duyệt **capability envelope** — danh sách nhỏ, hữu hạn: service **chạm được** dữ liệu gì,
khoá nào, host nào. KHÔNG show endpoint/logic (đó là review code — thứ dự án từ chối). Tất định
không đến từ "ai viết đơn" mà từ **orchestrator ép đúng tập đã-duyệt, bất kể code**.

- **Khai báo (đơn xin)** = AI viết trong `service.toml` (`[capabilities.data|secrets|net]`).
- **Ép buộc (dấu)** = orchestrator, buộc vào tập owner-đã-ký.
- Khai **nhiều** → chủ thấy trên thẻ, từ chối được. Khai **ít** → tự thua (kênh trung gian chỉ
  phục vụ cái đã duyệt; đụng ngoài envelope → chạy hỏng, không lách được).

## Luồng
1. `create_service` → `buildServiceApp`: agent viết code (bwrap-confined, [sandbox.md](sandbox.md))
   → build image → **health-check GRANTLESS** (chạy trên internal net, KHÔNG secret/data/net socket —
   chỉ chứng minh "boot + /healthz OK") → **DỪNG container**. Trả `envelope` (`parseEnvelope`).
   **Hệ quả (hợp đồng với builder):** vì health chạy grantless, `GET /healthz` phải là **liveness**
   (trả 200 KHÔNG chạm DB/secret), và service phải **boot được dù backing store/secret chưa có** —
   kết nối **lười** (lazy-connect/retry), không crash lúc khởi động. Đây là 12-factor chuẩn; đã kiểm:
   Task API dùng Postgres vẫn qua health grantless nhờ lazy-connect (tạo Pool nhưng connect ở request
   đầu). Nếu một service hard-require DB lúc boot → health grantless sẽ trượt (đúng: nó chưa "khỏe").
2. Server tạo `pending{kind:"service", bundleHash=sha256(id+envelope)}` + đẩy SSE `job-result`
   `awaiting_approval` → PWA hiện **thẻ envelope** (`serviceApprovalCard`).
3. Chủ **device-sign** `reqId:bundleHash:decision` (đúng cơ chế duyệt app). `handleApproval` verify.
4. Duyệt → `launchApprovedService`: chạy container **với đúng envelope** (data socket + net socket +
   secrets). Trước bước này **không gì được cấp** — service chưa từng chạm dữ liệu/khoá/mạng.

## Ba enforcement tất định (đã verify podman thật — `service-security-verify.mjs` 13/13)
### 1. Egress deny-default
Container chạy trên **netavark internal network** (`SVC_NETWORK=pai-internal`, `--internal`): **không
có gateway ra internet** → raw egress = 0 (proven: `wget` ra ngoài từ trong container → fail).
Inbound vẫn chạy qua `-p 127.0.0.1:<port>` (proven). → service **không tự ra mạng được**.

### 2. Outbound tới host đã duyệt = net socket trung gian
Vì raw egress tắt, đường ra DUY NHẤT là **unix socket** `PAI_NET_SOCK` (mount vào container).
Service `POST /net/get {url}` → orchestrator gọi hộ (`net.mjs`: https + **allowlist host đã duyệt** +
tiêm khoá vault + cap). → dòng "net: api.bank.com" trên thẻ là **thật** — không bypass được (không có
mạng thô). Socket = danh tính (như data socket). Không khai net → không có socket → kín hoàn toàn.

### 3. Secrets mediated
`launchApprovedService` đọc **chỉ các tên secret đã duyệt** từ vault (`secrets.json`) → tiêm làm env
lúc chạy (proven: tên được cấp có trong container; tên khác KHÔNG). Khoá **không** nằm trong
code/image/log; thiếu khoá thì báo `missingSecrets`, không bịa.

## Level 1 — backing store từ catalog (Redis/Postgres)
Không phải mọi service cần AI viết code. **Level 1** = chạy một **image curated tin cậy** làm kho
nền: `add_backing_service {kind:"redis"|"postgres"}` → `startCatalogService`. Khác Level 2:
- **Không build, không agent** — chỉ `podman run` image trong `SERVICE_CATALOG` (chỉ các image này;
  KHÔNG pull image tuỳ ý — đó là chạy code không vet được). `dataPath` theo image (Redis `/data`,
  Postgres `/var/lib/postgresql/data`).
- **Trên internal net** → service khác gọi **bằng tên** `pai-svc-<id>` (vd `pai-svc-redis:6379`) —
  proven container-to-container; chính nó vẫn **không egress**.
- **Password tự sinh**: nếu catalog khai secret (Postgres `POSTGRES_PASSWORD`) mà vault chưa có →
  `ensureVaultSecret` sinh ngẫu nhiên mạnh + lưu vault. Service tiêu thụ nhận **cùng giá trị** qua
  `[capabilities.secrets] env=["POSTGRES_PASSWORD"]` — chia sẻ qua vault, không ai gõ tay.
- **Vẫn owner-approve** (thẻ hiện "image tin cậy: redis") — cùng cổng duyệt; không data/net socket
  (kho nền không chạm entity layer / internet).

→ Hệ quả: thư viện client (redis/pg trong npm) baked lúc build; **server** kho dữ liệu tự-host nội
bộ, offline. Không cần phụ thuộc dịch vụ ngoài.

## Bền + boot
- Envelope (+ grants) **lưu trong registry** → `resumeAllServices` tái-áp đúng khi khởi động lại
  (mở lại data/net socket, tiêm lại secret từ vault). Service cũ (chỉ `dataGrants`) map thành
  envelope data-only.
- `stopService` kiểm **sự-hiện-diện** (`container exists`) chứ không tin exit code: teardown rootless
  của internal-net có thể báo netns-cleanup warning dù container đã xoá (môi trường); không leak
  netns (bounded).

## Bất biến
- Service AI-viết **không chạy** trước owner device-sign envelope.
- Mỗi chiều envelope chỉ đáng tin vì orchestrator trung gian: data (socket), secrets (vault inject),
  net (socket + allowlist). Raw egress luôn tắt.
- Duyệt = envelope (chạm-được-gì), KHÔNG phải code. Thêm quyền = envelope mới = ký lại.

Nguồn sự thật: `services.mjs` (SVC_NETWORK/ensureNetwork/startService/stopService),
`service-build.mjs` (parseEnvelope/buildServiceApp grantless health), `server.mjs`
(openNetSocket/loadVaultSecret/launchApprovedService/handleApproval kind:"service"),
`host-web/js/app.js` (serviceApprovalCard).

## Khoá trong Cài đặt (vault UI)
**Cài đặt → Khoá** là chỗ chủ máy nhập/thay/xoá khoá mà không phải mở `secrets.json`.
- `GET /vault` trả **tên + trạng thái + ai dùng**, không bao giờ trả giá trị (`vault-catalog.mjs`).
- Danh sách đó cũng là **allowlist ghi**: chỉ tên mà một service, connector (MCP/OAuth), bucket hoặc host mạng của
  một app đã khai báo mới đặt/xoá được qua `/secret/set` và `/secret/delete`. Từ 2026-12-28 chủ
  máy thêm được khoá dưới **tên mới** (`"new": true`, ký `secret-new:<tên>:<sha256>`): không ghi đè mục nào, không
  nhận tên hệ thống tự quản.
- Mỗi lần ghi/xoá **ký bằng thiết bị** (`secret-set:<tên>:<sha256 giá trị>`, `secret-delete:<tên>`) → cần https hoặc
  localhost.
- **Khoá của chính Máy** cũng khai báo ở đây: model (OpenAI/Anthropic) và tìm kiếm web (Tavily).
- **Kho tệp R2** là một mục có cấu trúc (`r2`): hai thông tin đăng nhập thay được dưới tên `r2.access_key_id`,
  `r2.secret_access_key`; endpoint/bucket thì không (đổi là mồ côi mọi tệp), và không xoá được.
- **Khoá lại** (hiện tên, không sửa): mật khẩu máy tự sinh cho kho dữ liệu trong catalog (`generated`); mục có cấu
  trúc khác (`system`; riêng `r2` không hiện thành dòng). Mục dạng chuỗi mà **không gì đọc** (`unused`: gõ sai tên, khoá của app đã xoá) chỉ xoá được.
  Token OAuth chỉ được đánh dấu "máy tự làm mới", vẫn nhập được (lần đầu, hoặc sau khi bị thu hồi).
- Kiểm: `orchestrator/tests/vault-test.mjs`, `host-web/e2e/vault-ui.mjs` (vault tạm, không đụng vault thật).
