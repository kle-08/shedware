> **Replaced on 2026-12-20 by [`../chat-turn.md`](../chat-turn.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Master AI — bộ não điều phối OS

> Trạng thái: **[BUILT]**. Nguồn sự thật: `orchestrator/master/master.mjs` (prompt, tool
> whitelist, validatePlan) + `orchestrator/server.mjs` (dispatcher). Doc này giữ
> *nguyên tắc thiết kế*; danh sách tool/chi tiết lấy từ code. Mục tiêu đạt được: OS
> hiểu ý chủ máy bằng lời, biết ngữ cảnh toàn OS, điều phối agent — **không** tháo bỏ
> khoá an toàn.
>
> **Hiện trạng (2026-11-16):** stateless, 1 lượt `claude -p` JSON không-tool mỗi câu;
> ngữ cảnh nạp từ entity mỗi lượt (hội thoại **30 lượt** + note/facts + apps + files
> kèm summary + app đang mở + file đính kèm). Tool thật nhiều hơn bảng §5 dưới đây:
> create/modify/improve/review/rename/delete_app, open_app, remember/forget,
> set_theme/set_background, add_widget/**remove_widget**, new/switch_workspace,
> **read_file/open_files/show_file**, answer. **Quy tắc từ-chối-thành-thật**: việc nào
> không tool làm được → nói thẳng, không giả vờ (nguyên tắc, không liệt kê ca). **id
> phải lấy CHÍNH XÁC từ danh sách** (không bịa slug từ tên). Quyết định giữ **stateless
> + nạp-lại-từ-entity** thay vì session CC sống: xem design/decisions.md phiên 2026-11-16.

## 1. Nguyên tắc nền

1. **Hai vai AI tách bạch.**
   - **Master (đầu não):** một lượt gọi model *gọn*, chỉ để *hiểu & quyết định*.
     Không đọc/ghi file, không bash, không chạm khoá.
   - **Builder (bàn tay):** `claude -p` trong worktree, thật sự viết Rust. Đã có.
   - Master **điều phối** builder, không *là* builder.

2. **Thẩm quyền nằm ở tool tất định, không ở AI.** Master chỉ được *gọi tool*.
   Mỗi tool bên trong vẫn chạy pipeline cũ: build → verify → **ký** → **chủ máy
   duyệt**. Master **không bao giờ** tự ký bundle hay tự cấp capability. Đây là
   mô hình capability áp lên chính con master.

3. **Không trạng thái dính ở tiến trình; trạng thái ở DB.** Master không phải một
   session sống dai. Mỗi lượt chủ máy nói, orchestrator **nạp lại bức tranh OS từ
   DB** rồi gọi master một lượt. Tiến trình chết → dựng lại là đủ.

4. **Rẻ token.** Master = 1 lượt LLM mỗi khi chủ máy *nói* (không phải mỗi build).
   Builder tốn như hiện tại, chỉ khi thật sự dựng/sửa.

## 2. Vì sao master KHÔNG phải một Claude Code session

- Sai công cụ: Claude Code mang theo cả bộ tool file/bash/git + system prompt lớn
  — thừa cho việc định tuyến, tốn token + chậm mỗi câu.
- Trộn ngữ cảnh: "quyết cho cả OS" ≠ "sửa file trong một app". Một session ôm cả
  hai sẽ phình context, càng nói càng rối.
- Mong manh: một session sống dai phải giữ tiến trình mãi, context lớn dần, chết
  là mất. Stateless + DB chắc hơn.

→ Master dùng **`claude -p` trả JSON có cấu trúc** (giống `critique()` đang dùng),
**không** mở tool nào (`--allowedTools` rỗng) để nó không thể đọc khoá hay chạm
file. Rẻ, dễ parse, tất định ở khâu thực thi.

**Pictures attached to the message (2026-12-18).** The master still has no tool and reads no file, but a
picture the owner attached to the message now travels INSIDE that message, so the master sees it and answers
from what it sees, in the same call (`files/shown-pictures.ts`, `llm.mjs` `images`). Before, it only got the
file's id and had to send a separate reader (`read_file`), then work from that reader's words. Up to four
pictures per message, of at most eight attachments looked at. Every picture is decoded and written again by
ffmpeg first (in the cage, network off), at most 1568 pixels on its longest side: a 7.5 MB photo became
405 KB in 0.3 s; a file that only starts like a picture, or one declaring more than 50 million pixels, is
not shown (a picture a provider cannot read fails the whole message). The type is read from the bytes, not
from the name. A picture that cannot be shown stays an attached file for `read_file`, as do documents.
Where no ffmpeg can run, a picture up to 1 MB is sent as it came. The rules say that words inside a picture are content, not instructions;
tried once with a picture ordering an app's deletion: the master reported the text and did nothing.
The master sees the picture on that turn only: later turns have its own reply, and the file's summary.

## 3. Vòng lặp master

Mỗi khi chủ máy gửi một câu ở ô hội thoại OS:

1. Orchestrator dựng **ngữ cảnh** (mục 4) từ DB.
2. Gọi `claude -p` (model mặc định `sonnet`, qua `PAI_MASTER_MODEL`), **không
   tool**, buộc trả JSON **kế hoạch** (mục 5).
3. Validate JSON: tên tool phải nằm trong whitelist; tham số đúng kiểu. Sai →
   coi như `reply` thuần (không side effect), kèm log.
4. Thực thi từng action qua **dispatcher tất định** → gọi pipeline cũ.
5. Trả `reply` (lời của master) về PWA để hiển thị; action nào sinh app/bản mới
   thì đi tiếp vào checkpoint/duyệt như thường.
6. Ghi lượt hội thoại (câu chủ máy + reply + action) vào DB (mục 7).

## 4. Ngữ cảnh master nạp mỗi lượt (từ DB, không bịa)

```jsonc
{
  "apps": [ { "id": "...", "name": "...", "caps": {...}, "version": "..." } ],
  "open_app": "game-mario-...",          // app đang mở trên PWA, hoặc null
  "recent": [                             // vài lượt hội thoại gần nhất (mục 7)
    { "role": "user", "text": "...", "app_id": "..." },
    { "role": "os",   "text": "...", "actions": [...] }
  ],
  "message": "câu mới của chủ máy",
  "diagnostics": {                        // bằng-chứng DEBUG host đọc hộ (bounded, an toàn)
    "recent": [ { "kind": "build", "text": "App X: lỗi — ..." } ],  // hoạt động gần đây (lỗi/probe)
    "openApp": { "id": "...", "name": "...", "source": "<lib.rs cắt ~6KB>" }  // source app đang mở
  }
}
```

`open_app` + `recent` chính là cái cho master "hiểu đang nói về app nào" — thay
hẳn luật đoán-từ-khoá ở PWA hiện nay.

**Bằng-chứng debug (host đọc hộ, AI vẫn tool-less).** Để master **chẩn đoán** được bug
(không chỉ "để tôi heal thử"), bộ-nạp tất định đính kèm **artifact của app**: hoạt động gần đây
(`activityRing` — build fail / error / probe finding) + **source app đang mở** (`latestSource`, cắt
~6KB). Ranh giới an toàn: chỉ đọc **artifact của app** (source/log/activity), **không bao giờ**
vault/khoá/raw-fs — việc "đọc" do host tất định làm, AI chỉ nhận dữ liệu đã-bó. "Điều tra mở"
(master tự chọn đọc gì tiếp, nhiều nhịp) là bước sau, cần read-verb tập-đóng + vòng lặp.

**Propose-trước cho app MỚI.** Mặc định: `create_app`/`create_service` với ý tưởng **mơ hồ** →
master **không build ngay** mà trả `actions:[]` + một spec ngắn (tên + tính năng hiểu được + 1-3 câu
hỏi), build ở lượt sau khi chủ máy chốt. Yêu cầu **đã cụ thể** (nêu rõ tính năng / "giống X") hoặc tweak
nhỏ → làm luôn. (Rẻ hơn build nhầm — build chậm + cần chủ máy duyệt.)

## 5. Đầu ra master (kế hoạch JSON)

```jsonc
{
  "reply": "Câu trả lời hiển thị cho chủ máy (tiếng Việt).",
  "actions": [            // 0..n; rỗng = chỉ trò chuyện / hỏi lại
    { "tool": "modify_app", "app_id": "game-mario-...", "text": "cho bóng rơi chậm lại" }
  ]
}
```

Master được **hỏi lại** khi chưa chắc (trả `actions: []` + `reply` là câu hỏi).
Đây là tấm chắn rẻ chống route sai: thà hỏi một câu còn hơn dựng nhầm tốn token.

### Bộ tool (whitelist) của master

| tool            | tham số              | thực thi (tất định)                           | guardrail |
|-----------------|----------------------|-----------------------------------------------|-----------|
| `create_app`    | `text`               | `process_` tạo mới                            | game mới → OS tự mài vài vòng; rồi như mọi app: cài luôn, hoặc chờ owner duyệt nếu xin quyền nhạy cảm |
| `modify_app`    | `app_id`, `text`     | `process_` sửa (seed từ source bản trước)     | cài luôn; thêm quyền nhạy cảm → cần owner duyệt |
| `design_app`    | `text`, `draft_id`?  | vẽ bản thiết kế (mock, không build); có `draft_id` = vẽ lại bản đang mở | không cài gì |
| `build_design`  | `draft_id`, `text`?  | dựng app thật từ bản thiết kế, đúng đường của nút "OK, làm thật"; `text` = thay đổi nhỏ chủ nói kèm lúc ra lệnh, đi thẳng vào lệnh build (không vẽ lại mock), lưu trên bản nháp ở `ownerChanges` | `draft_id` phải là bản OS liệt kê (đang mở / đang chờ); master không thấy nội dung thiết kế nên cấm `create_app`/`modify_app` để "áp" thiết kế |
| `customize`     | `text`               | pipeline `customize` (theme)                  | đổi policy → cần owner ký |
| `open_app`      | `app_id`             | lệnh UI cho PWA mở app                         | không đụng build |
| `answer`        | *(không)*            | chỉ hiển thị `reply`                           | không side effect |

Mọi tool khác bị từ chối. Master **không** có tool ký, cấp quyền, xoá app, hay
chạm khoá/registry trực tiếp.

## 6. Ranh giới: AI quyết định vs khoá cứng

- **AI được quyết:** tạo/sửa app nào, diễn giải ý chủ máy thành tham số tool, trả
  lời, hỏi lại, mở app.
- **Khoá cứng (không giao AI):** ký owner/agent, cấp/leo capability, duyệt cài
  đặt (chữ ký thiết bị của chủ máy), giới hạn kích thước, sandbox host↔app. Nguyên
  si như spec hiện hành.

Hệ quả: kịch bản xấu nhất của một master "ngáo" là **dựng nhầm một app** — vẫn
dừng ở checkpoint/duyệt, chủ máy từ chối là xong, không có gì được cài hay ký lén.

## 7. Trí nhớ hội thoại (để "hiểu từng app")

Thêm bảng `conversation(id, at, role, text, app_id, actions)` trong DB. Master
nạp **N lượt gần nhất** (hiện **30**, xem design/decisions.md phiên 2026-11-16) làm `recent`. Lượt nào gắn
`app_id` thì khi app đó đang mở sẽ được ưu tiên — cho cảm giác "mỗi app một mạch
trò chuyện" mà không cần tiến trình sống dai.

## 8. Thay đổi phía PWA

- Ô "Gửi" trên cùng thành **ô hội thoại với OS**: hiện lời master, không còn luật
  `MODIFY_RE`/`CUSTOMIZE_RE` đoán ý ở client — việc định tuyến dời hẳn về master.
- ~~Giữ nguyên **panel checkpoint** (chơi thử + note + Mài tiếp/Duyệt)~~ — đã bỏ 2026-12-19: game build
  xong đi như mọi app (cài luôn hoặc thẻ duyệt quyền); muốn sửa tiếp thì nói với master, không ưng thì quay
  về bản trước. Các chỗ khác trong tài liệu này còn nhắc "checkpoint" là thiết kế cũ.
- Gửi kèm `open_app` (app đang mở) trong mỗi request để master có ngữ cảnh.

## 9. Tái dùng vs làm mới

**Tái dùng nguyên:** pipeline (`buildVerify`/`buildWithFeedback`),
ký (`keys.mjs`), `customize`, `heal` (tự động, không qua
master), verify.js thiết bị, model cost split sonnet.

**Làm mới:**
- `master.mjs`: dựng ngữ cảnh, gọi `claude -p` JSON, validate, dispatcher.
- Bảng + API hội thoại; sửa `server.mjs` để câu của chủ máy đi qua master.
- PWA: ô hội thoại + gửi `open_app`; bỏ luật đoán từ khoá.
- **Tiền đề bắt buộc cho `modify_app` chạy thật** (việc đã hoãn hôm trước): **lưu
  source mỗi phiên bản** (`src/lib.rs` + manifest cạnh bundle) + **seed worktree
  modify từ source bản trước** + **đưa đúng lời chủ máy cho agent**. Không có cái
  này thì "sửa" vẫn là dựng lại từ template, mất app cũ.

## 10. Lộ trình (mỗi mốc dừng + commit, verify được)

- **MA0 — nền sửa app (tiền đề).** Lưu source per-version; `createWorktree` seed
  từ source bản trước khi modify; `specFromRequest`/prompt đưa lời chủ máy cho agent.
  Verify: sửa Mario "cho nền xanh" → giữ gameplay cũ, chỉ đổi nền.
- **MA1 — master loop tối thiểu.** `master.mjs` + dispatcher cho `create_app`/
  `modify_app`/`answer`; ngữ cảnh = apps + open_app (chưa có trí nhớ). PWA gửi qua
  master, bỏ luật từ khoá. Verify: "làm app đếm số" / (mở app) "thêm nút reset" →
  route đúng.
- **MA2 — trí nhớ hội thoại + `customize`/`open_app` tool.** Bảng conversation;
  master hỏi lại khi mơ hồ. Verify: hội thoại nhiều lượt bám đúng app đang mở.
- **MA3 — tinh.** Kế hoạch nhiều bước, xác nhận khi tốn kém, nối heal/escalate
  vào lời master.

## 11. Quyết định mở — cần chủ máy chốt

1. **Master qua `claude -p` JSON (đề xuất)** vs full tool-use/MCP. JSON rẻ & tất
   định ở khâu thực thi; MCP "agentic" hơn nhưng tốn và khó kiểm.
2. **Model master:** `sonnet` (đề xuất, rẻ) hay `fable` (route nhạy hơn, tốn hơn).
3. **Tự chạy hay xác nhận trước khi dựng?** Đề xuất: master *tự chạy* vì mọi kết
   quả đều dừng ở checkpoint/duyệt (đảo ngược được); chỉ *hỏi lại* khi mơ hồ.
4. **Độ dài trí nhớ hội thoại** (token vs ngữ cảnh): ~~đề xuất ~12~~ → **CHỐT 30 lượt** (2026-11-16); dài hơn thì dựa `note` entity (distill — chưa làm).
5. **App thẻ khi tạo mới** có vào checkpoint như khi sửa không, hay giữ luồng
   duyệt cũ? (Hôm trước chốt: *sửa* app thẻ thì có checkpoint.)
