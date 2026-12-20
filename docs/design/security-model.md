> **Replaced on 2026-12-20 by [`security-claims.md`](../security-claims.md). Kept as it was written; it is not a description of the code today.**
> Several statements in it are no longer true.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Security & capability model (how Shedware stays safe)

Gom lại cốt lõi an toàn (trước đây tản trong design/decisions.md + code). Nguyên tắc: **mọi thẩm quyền
an toàn là TẤT ĐỊNH/kernel — ký, cấp quyền, duyệt, enforce; LLM chỉ PHÁN ĐOÁN.** AI tệ nhất =
đề xuất sai → vẫn bị chặn ở tầng tất định. Nguồn sự thật = code; doc mô tả ý định.

## 1. Capability registry — một nguồn
`orchestrator/runtime/capabilities.mjs` `CAPABILITIES[]` là nơi DUY NHẤT định nghĩa quyền. Mỗi mục:
`{ name, import?, sensitive?, granted(caps) }`.
- **always** (ui/view/log): luôn có, không cần cấp.
- **grantable** (data/scratch): cấp qua manifest, không nhạy cảm.
- **sensitive** (storage/notify/canvas/ai/net/files/**schedule**): cấp = cần **chủ ký**.
- `import` = WIT interface tương ứng (vd `pai:os/net@0.1.0`); cap khai-báo-thuần (schedule) không có import.

Ba hàm cổng:
- `allowedImports(caps)` → tập import được phép (chỉ thêm `c.import` khi có + granted). Pipeline
  enforce **imports ⊆ allowedImports** (app import gì không cấp → build bị từ chối).
- `gainedSensitive(prev, next)` → có cap nhạy cảm MỚI so với bản trước không.
- `pickCaps` / `parseManifestCaps` → đọc `[capabilities]` từ manifest.toml.

→ Thêm 1 capability = thêm 1 dòng vào mảng (tự vào import-whitelist + luật owner-sign).

## 2. Khoá & chữ ký (`orchestrator/security/keys.mjs`)
- **ed25519**, 2 khoá: **owner** + **agent**. Khoá PRIVATE sống **ngoài repo** ở vault
  `~/.config/pai-os` (hoặc `$PAI_KEY_DIR`), quyền 700. **Chỉ tiến trình orchestrator giữ + ký** —
  KHÔNG phải agent dựng app. `.claude/settings.json` DENY đọc `~/.config/pai-os/**`.
- `signAs("owner"|"agent", data)` → base64 sig; `verifyWith(pubPem, data, sig)`; `sha256sums(files)`
  (manifest băm bundle); `ensureKeys()` sinh khoá nếu thiếu. Public key copy sang `host-web/keys/`
  để thiết bị verify.
- **Device key** (WebCrypto trên PWA): cặp khoá thiết bị, **pair** với orchestrator; dùng để
  **ký lệnh của chủ** (duyệt/xoá/upload/purge). Server verify device-sig.

## 3. Ai được ký cái gì (`requiredSigner`, pipeline.mjs)
```
requiredSigner(prevCaps, newCaps):
  app MỚI (không prevCaps)          → "owner"
  gainedSensitive(prev, new)        → "owner"   (cấp cap nhạy cảm mới)
  còn lại (sửa trong quyền đã có)   → "agent"   (tự publish)
```
- **owner** → `process_` trả `awaiting_approval`; thiết bị **ký bundleHash** (device-sig) →
  `finalizeApproval` verify device-sig → owner-sign → publish. Hash lệch / sig sai → từ chối.
- **agent** → tự ký + publish (vd sửa nhỏ, không thêm quyền nhạy cảm).
- Lệnh destructive của chủ cũng device-signed: `upload:<hash>`, `delete:<app_id>`, purge — verify
  trước khi làm (self-heal: sig fail → PWA `rePairDevice` + thử lại 1 lần).

## 4. Enforce lúc CHẠY (host làm hộ, app không chạm tài nguyên)
- **Build-time:** `verifyImports` (imports ⊆ caps) + fuzz (không trap/schema-error) trước khi ký.
- **Runtime capability handlers** (`server.mjs`): `handleNetGet/handleAiAsk/handleFileOp` đọc caps
  từ `db.latestVersion(app_id)`, kiểm **cap có + trần-ngày** (`db.*UsageToday/*Bump`), net theo
  **host allowlist** (`net.mjs`). Key ở vault, KHÔNG trả về app, KHÔNG vào request/log.
- **Data:** `handleData` + `appGrants(app_id)` (read/write/subscribe theo type). Service dùng
  data-API qua **unix socket per-service** → danh tính từ SOCKET (`{actor,grants}` override), không
  từ `body.app_id` → chống mạo danh (xem design/service-data.md).

## 5. Hai lớp sandbox (app không tin cậy)
- **WASM / frontend:** iframe **opaque-origin** (`sandbox="allow-scripts"`), CSP `default-src 'none'`,
  `connect-src 'none'` (app không tự ra mạng); WASM component chỉ link được import ⊆ caps (host-test
  wasmtime verify trước cài, sandbox.js verify lúc chạy). App emit UI dạng DATA → host render.
- **Service / backend:** **container rootless** (podman) — không mount host-fs/khoá/DB, resource cap,
  port 127.0.0.1-only, chỉ qua orchestrator proxy. Tin cậy = container isolation (xem design/service-tier.md).
- **Agent dựng app** (`claude -p`): toolset bó (Read/Write/Edit [+Bash(cargo) cho WASM]); **cấm khoá
  owner**; file-edit/service-build agent = **no Bash** (chỉ viết file) VÀ chạy trong **bwrap OS
  sandbox** (ghi chỉ trong worktree, vault bị che, mạng chỉ để gọi model) → một `Write` không thể
  thoát worktree hay đọc khoá, không phụ thuộc toolset/settings. Build service chạy trong podman.
  Xem [sandbox.md](sandbox.md).

## 6. Vault & bí mật
`~/.config/pai-os/secrets.json` (700): key R2/AI/net. Orchestrator đọc lúc gọi host-side; **không
bao giờ** vào bundle/image/request/log/chat. Đổi provider = sửa vault, app không đụng.

## Bất biến (giữ khi thêm tính năng)
- Không nới `capabilities.mjs`/`keys.mjs`/đường ký-duyệt mà không có chủ đồng ý.
- Cap nhạy cảm MỚI → luôn owner-sign. Destructive → luôn device-sign. (Since 2026-12-18 a WIDER scope of a
  permission already held counts as new too. What is and is not enforced today, row by row, is in
  `docs/security-claims.md`; where this page and that one differ, that one is right.)
- Khoá private không rời vault; không log secret; app không chạm mạng/khoá trực tiếp.
- Nguồn sự thật: `capabilities.mjs`, `keys.mjs`, `pipeline.mjs` (signer), `server.mjs` (handlers).
