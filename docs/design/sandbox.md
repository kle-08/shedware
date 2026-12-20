> **Replaced on 2026-12-20 by section 2 of [`security-claims.md`](../security-claims.md). Kept as it was written; it is not a description of the code today.**
> Several statements in it are no longer true.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# OS sandbox (bwrap) — confine compute bán-tin-cậy trên VM

Lớp cô lập **cấp hệ điều hành, nhẹ** cho các tiến trình ngắn bán-tin-cậy chạy trên VM:
bước **agent-viết-file** (`claude -p`) và (sắp tới) **Mode B** xử lý file bằng script.
Nguồn sự thật = `orchestrator/build/sandbox.mjs`. Đây là **bạn song sinh nhẹ** của container
(`services.mjs`/podman — xem [design/service-tier.md](service-tier.md)): cùng một ý "không tin thì
nhốt", hai trọng lượng.

| | bwrap (doc này) | podman (service-tier) |
|---|---|---|
| Dùng cho | run NGẮN, thường xuyên (agent viết file, script Mode B) | service lâu dài, có mạng + build image |
| Khởi động | ~ms | ~giây (image) |
| Cô lập | fs + net namespace | container đầy đủ |

## Vì sao cần (lỗ residual đã đóng)
Agent-viết-file (`file-edit.mjs`, `service-build.mjs`) chạy `claude -p` với **Read/Write/Edit,
KHÔNG Bash**. No-Bash chặn việc chạy lệnh tuỳ ý, NHƯNG tool `Write` vẫn có thể ghi ra đường
dẫn tuyệt đối **ngoài worktree** (vd đè source orchestrator), và `Read` đọc được repo. bwrap
đóng cứng chuyện này ở **tầng filesystem** (không dựa vào toolset hay `.claude/settings.json`).

## Mô hình cô lập
`bwrapArgs({dir, net, extraRw})` dựng namespace:
- **`--ro-bind / /`** — toàn bộ fs **đọc được** (đủ để chạy: binary của chính nó, lib hệ thống,
  `~/.claude` auth) nhưng **không ghi được ở đâu cả**…
- **`--bind dir dir`** — …trừ đúng **một work dir** (ghi được). Bind này đặt **SAU** các tmpfs
  để work dir nằm dưới `/tmp` vẫn hiện (không bị tmpfs /tmp che — lỗi thứ-tự kinh điển).
- **`--tmpfs <vault>`** — che `~/.config/pai-os` (khoá/secret) → **không đọc được** dù fs còn lại đọc được.
- **`--tmpfs /tmp`** + `--dev /dev` + `--proc /proc` — scratch sạch, device/proc tối thiểu.
- **`--die-with-parent`** + `--unshare-pid` — chết theo orchestrator, pid-ns riêng.
- **`--unshare-net`** khi `net:false` — **cắt mạng**. `net:true` thì KHÔNG cắt.

## Net là OPT-IN — hai hồ sơ
- **Agent-viết-file: `net:true`.** `claude` CẦN mạng để gọi model. An toàn vì agent **no-Bash**
  → không tự gọi mạng tuỳ ý được; mạng chỉ để tiến trình claude nói chuyện với API. bwrap vẫn
  khoá fs (ghi chỉ trong worktree, vault ẩn).
- **Chạy script không tin cậy (Mode B): `net:false`.** Script có Bash/python → PHẢI cắt mạng
  (không thì `curl` exfil). Vì vậy **tách đôi**: (1) agent *viết* script (no-Bash, net-cho-model,
  confined) → (2) orchestrator *chạy* script qua `sandboxRun(..., {net:false})`. Agent không bao
  giờ có đồng thời Bash + mạng.

## API (`sandbox.mjs`)
- `sandboxReady()` → bwrap có dùng được không (cache). Without bwrap `wrapCommand` returns the command with
  `sandboxed:false`, and EVERY caller refuses to run it (the build agent, the one-shot model calls, the OS's
  own compile, file scripts): a missing cage is a failure, never a fallback. (This line used to say the
  command then ran unwrapped "so as not to block development"; that has not been true since 2026-12-11.)
- `bwrapArgs(opts)` → mảng args bwrap (nối lệnh + args phía sau).
- `wrapCommand(cmd, args, opts)` → `{cmd, args, sandboxed}` sẵn cho `spawn`. Dùng ở
  `runAgentPrompt` (builder.mjs, cờ `sandbox`) + `runClaude` (file-edit.mjs).
- `sandboxRun(cmd, args, opts)` → chạy tới hết, `{ok,code,out,err,timedOut}`, net OFF mặc định
  + timeout cứng. Dùng để **chạy script Mode B** (`file-edit.mjs runScriptSandboxed`).

## Đã cắm vào
- `runAgentPrompt(..., sandbox=true)` → service-build (viết server + vòng sửa lỗi) confined.
- `file-edit.mjs runClaude` → Mode A confined (temp dir dưới /tmp, net cho model).
- `file-edit.mjs processWithScript` → **Mode B**: author (viết run.sh, no-Bash, net cho model)
  rồi exec (`sandboxRun` net-OFF) — Bash+mạng không bao giờ cùng lúc. Từ chối nếu `!sandboxReady()`.
- **KHÔNG** cắm vào builder WASM (`agentBuilder`): cargo cần ghi `~/.cargo` + mạng tải crate →
  giữ nguyên (nó chỉ có `Bash(cargo:*)`, bán-tin-cậy). Nếu sau này siết, dùng `extraRw:["~/.cargo"]`.

## Bất biến
- Ghi chỉ trong work dir; vault luôn bị che; mạng chỉ bật khi cần model (và chỉ khi agent no-Bash).
- Bash + mạng **không bao giờ** cùng lúc trong một tiến trình không tin cậy (tách author/exec).
- Thiếu bwrap không được ngầm bỏ cô lập cho đường untrusted-script (Mode B phải yêu cầu `sandboxReady`).

## Verify
`orchestrator/sandbox-verify.mjs` (14/14): shape args + **1 run thật** chứng minh ghi-trong-workdir
OK, ghi-ngoài CHẶN, đọc-vault CHẶN, mạng CẮT (net:false), host không nhận file-thoát. Chạy bằng
`node orchestrator/sandbox-verify.mjs`.

Nguồn sự thật: `orchestrator/build/sandbox.mjs`, cắm tại `builder.mjs` (runAgentPrompt) +
`file-edit.mjs` (runClaude) + `service-build.mjs` (sandbox:true).
