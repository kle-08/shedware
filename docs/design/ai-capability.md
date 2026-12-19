> **Design note, first written 2026-11-14. Kept as it was written; it is not a description of the code today.**
> Built in part: asking a model, the tiers, the daily limit and the vault are; the token limit, streaming and the provider shown at approval are not.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Capability `ai`: app gọi LLM qua host — `docs/design/ai-capability.md`

> Đọc cùng `spec.md`, `step0.md`, `entity-layer.md`, `master-ai.md`. Tiếng Việt; code/định danh tiếng Anh.
> Trạng thái: **đề xuất, chưa code**. Ngày: 2026-11-14.
> Mục tiêu: cho app dùng LLM ở runtime (tóm tắt, dịch, chatbot, form thông minh…) **mà vẫn giữ sandbox**
> — app không chạm mạng/khoá; host gọi hộ; **provider-agnostic**; key **chỉ ở VM, không bao giờ vào request**.
> Bỏ qua model local (máy yếu). Nhãn [CHỐT]/[ĐỀ XUẤT]/[MỞ] như `spec.md`.

---

## 0. Nguyên tắc

1. **App không tự gọi LLM.** App bị khoá mạng (iframe CSP `connect-src 'none'`, WIT không có `net`). App gọi
   `pai:os/ai.ask(prompt)`; **orchestrator mới thực sự gọi provider** rồi trả kết quả. Giống `data`/`notify`.
2. **Provider-agnostic.** App không chọn provider/model — chỉ (tuỳ chọn) xin một *tier*. Owner cấu hình
   provider + model. Đổi model = đổi config, app giữ nguyên.
3. **Key chỉ ở VM, không vào request.** Key sống duy nhất trong vault local (cùng chỗ + deny-list với khoá
   owner). Request chỉ chứa **prompt**; orchestrator đọc key tại chỗ, gọi provider. Key không rời máy, không
   tới device/app/LLM. Owner đặt key **trực tiếp trên VM**, master không bao giờ thấy key (chỉ biết
   "provider X đã cấu hình").
4. **Owner duyệt từng app + có trần.** `ai` là capability nhạy cảm (tốn token + gửi nội dung ra provider) →
   owner ký khi cấp. Mỗi app có **trần token/tần suất**; model theo tier (rẻ mặc định).
5. **Chống prompt-injection.** Lời gọi LLM **không có tool** (chỉ sinh text); kết quả là *dữ liệu* app vẽ,
   không phải chỉ thị (D7). Nội dung file/entity nhét vào prompt là dữ liệu.

---

## 1. Interface (WIT, phác)

LLM mất vài giây → **bất đồng bộ qua sự kiện** (như data-change), không chặn app:

```wit
interface ai {
  /// Ask the model. Returns a request-id immediately; the answer arrives via on-event
  /// as {source:"ai", id, text} on success or {source:"ai", id, error} on failure.
  /// The model/provider is chosen by the host from the app's granted tier.
  /// Limit: prompt <= 32768 bytes. Over the limit -> Err, host stays up.
  ask: func(prompt: string) -> result<string, string>;  // -> request-id
}
```

- App: gọi `ask` → nhận `request-id` → vẽ "đang nghĩ…" → cập nhật khi `on-event {source:"ai", id}` về.
- Trả một lần (không stream) ở bản đầu [ĐỀ XUẤT]; stream để sau.

---

## 2. Capability (manifest)

```toml
[capabilities.ai]
tier = "fast"          # "fast" (rẻ) | "smart" — host map ra model thật
daily_cap = 50         # số lần gọi tối đa/ngày (tuỳ chọn; host có mặc định)
```

- Thiếu quyền → host không cấp import `ai` (như các cap khác).
- Cấp `ai` cho một app cần **chữ ký owner** (nhạy cảm, như notify/canvas/storage gained → owner sign ở
  `requiredSigner`). Khi duyệt, hiện rõ **provider nào** (nội dung sẽ gửi đi đâu).

---

## 3. Provider abstraction + vault

- **`~/.config/pai-os/providers.json`** (không bí mật): định tuyến.
  ```json
  { "default": "fast",
    "tiers": {
      "fast":  { "provider": "claude-cli", "model": "haiku" },
      "smart": { "provider": "anthropic", "model": "claude-sonnet-5" }
    } }
  ```
- **`~/.config/pai-os/secrets.json`** (bí mật, 700, deny-list như owner.key): `{ "anthropic": "sk-…", "openai": "sk-…" }`.
- **Adapters** (orchestrator):
  - `claude-cli`: spawn `claude -p` (đã login, **không key**, no tools) — mặc định, rẻ.
  - `anthropic` / `openai` / …: POST tới API, **key đọc từ vault tại chỗ**, không vào request.
- Routing: `ask(prompt)` → tier của app → providers.json → adapter → (nếu cần) key từ vault → gọi → text.
- Thêm provider = thêm adapter + dòng config. App không đổi.

---

## 4. Kiểm soát chi phí (chủ máy để ý token)

- **Model theo tier**: fast = model rẻ (haiku/claude-cli) mặc định; smart chỉ khi app được cấp.
- **Trần mỗi app**: `daily_cap` lần/ngày + (tuỳ chọn) trần token. Orchestrator đếm dùng theo app (một bộ đếm/
  entity `ai_usage`), **từ chối khi quá trần** (trả Err, app xử lý). Owner thấy mức dùng.
- **Owner duyệt** mới bật được `ai` cho app → không app nào tự ý đốt token.

---

## 5. Bảo mật

- **Key**: chỉ VM, deny-list, không vào request/response/device/LLM. Owner đặt trực tiếp (file/env), master
  không thấy (chỉ biết provider đã cấu hình true/false).
- **Prompt-injection**: lời gọi LLM không-tool → model chỉ trả chữ, không hành động; kết quả là data app vẽ.
- **Rò rỉ dữ liệu**: `ai` gửi prompt ra provider → vì vậy **owner duyệt từng app** + biết provider nào.
  Giới hạn kích thước prompt; log lần gọi (không log key).
- **host↔app**: mọi chuỗi có giới hạn, kiểm hai phía, quá thì Err không sập (`step0.md` 5.2).

---

## 6. Luồng

```
App: ai.ask(prompt) ──► SDK (iframe) ──postMessage──► Shell ──HTTP /ai/ask {app_id, prompt}──► Orchestrator
                                                                                                   │ kiểm cap+trần theo app_id
                                                                                                   │ tier → providers.json → adapter
                                                                                                   │ (nếu cần) key từ vault LOCAL
                                                                                                   ▼ gọi provider (no tools)
App ◄── on-event {source:"ai", id, text} ◄── Shell ◄── kết quả ──────────────────────────────────┘
```

---

## 7. Tái dùng vs làm mới

**Tái dùng:** capability model + requiredSigner (owner sign cho `ai`); runMaster-pattern (`claude -p` no tools)
cho adapter claude-cli; vault/deny-list đã có cho khoá owner; SDK import-gating + on-event; giới hạn kích thước.

**Làm mới:** WIT `ai` + host impl (async qua event); provider registry + adapters + đọc vault; `[capabilities.ai]`
trong manifest schema + verifyImports whitelist; `/ai/ask` endpoint + bộ đếm trần; SDK bridge `ai` (ask→event);
providers.json/secrets.json; app demo dùng `ai`.

---

## 8. Mốc (mỗi mốc dừng + kiểm + chờ chủ máy, như step0)

- **A0 — Hợp đồng.** WIT `ai`; `[capabilities.ai]` (tier, daily_cap) trong manifest schema; định dạng
  providers.json/secrets.json; ví dụ hợp lệ/không hợp lệ; validator. *Chưa runtime.*
- **A1 — Host + provider + vault.** Adapter `claude-cli` + một adapter API (anthropic) đọc key từ vault;
  routing theo tier; `/ai/ask` async → sự kiện; bộ đếm trần; no-tools. Test: gọi qua claude-cli trả text;
  quá trần bị chặn; key không xuất hiện trong request/log.
- **A2 — Thiết bị + app.** SDK cấp `ai` (ask→on-event); verifyImports + manifest; **owner duyệt** khi app
  gained `ai`; app demo (vd "tóm tắt ghi chú") build + chạy, hiện provider lúc duyệt.
- **A3 — Tinh.** Trần token (không chỉ số lần); nhiều provider; (sau) streaming.

---

## 9. Câu hỏi mở

- [MỞ] Tier cố định {fast, smart} hay cho owner tự định tên tier?
- [MỞ] Trần: theo số-lần (dễ) hay token (chính xác, cần đếm token trả về)?
- [Mỏ] `ask` một-lần hay cần stream ngay từ đầu?
- [MỞ] Có cho app xin `ai` kèm "mục đích" (hiện lúc duyệt để owner hiểu app gửi gì đi) không?
- [MỞ] Default provider: `claude-cli` (đang login, rẻ, không key) — ổn làm mặc định chứ?
