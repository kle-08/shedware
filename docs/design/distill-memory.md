> **Replaced on 2026-12-20 by [`../chat-turn.md`](../chat-turn.md). Kept as it was written; it is not a description of the code today.**
> Written while the thing was being built; several statements in it are no longer true. The new page was checked against the code.
> What is true now: the reference pages listed in [`docs/README.md`](../README.md).

# Distill memory — trí nhớ dài hạn tự tích luỹ

> Trạng thái: **[BUILT]**. Nguồn sự thật: `orchestrator/master/distill.mjs` + `server.mjs` (runDistill,
> nightly). Test `orchestrator/tests/distill-test.mjs` 10/10; live-verify: model chắt đúng fact bền
> (nghề/tìm-việc/sở-thích-UI) và bỏ đúng nhiễu ("trời đẹp", "đã dựng app").

## Context (vì sao)
Trí nhớ master hiện có 2 phần: **cửa sổ 30 lượt** (`utterance` entity, `recentUtterances(30)`) trượt
đi, cũ thì rớt khỏi context; và **note** (`remember`/`forget`) nhưng master phải **tự quyết "đáng
nhớ" ngay lúc đó** → lossy + thủ công. Sau vài tuần master **quên gần hết**. Distill = một **job nền
chắt lọc lịch sử thô → fact bền**, để kiến thức sống qua cửa sổ 30 lượt mà không cần bắt kịp từng cái.

**Không phải "append vào json".** Vỏ là background job; ruột là **chắt lọc + bảo trì vòng đời trí
nhớ** (giữ gì/bỏ gì, gộp-không-nhân-đôi, cập-nhật-khi-fact-đổi, chống phình/mâu thuẫn). Và chỗ lưu là
**`note` entity** (xem/sửa/backup được), **không phải hộp đen**.

## Nguyên tắc (giữ đúng luận điểm)
- **AI phán đoán, code tất định áp.** Distiller = `claude -p --allowedTools ""` trả **JSON các op trí
  nhớ**; một bước **apply tất định** mới ghi vào entity (validate op + cap size). Không nới thẩm quyền
  — nó chỉ chắt **dữ liệu của chủ** thành **trí nhớ của chủ**.
- **Memory = entity**, không json ẩn. Tái dùng `note` (master đã nạp sẵn + `remember`/`forget` quản).
- **Incremental**: chỉ xử utterance MỚI từ lần chạy trước (cursor), không quét lại toàn bộ.
- **Tách khỏi trí nhớ thủ công**: distiller **chỉ động vào note của chính nó** (`source:"distill"`),
  không giẫm lên note anh `remember` tay.

## Luồng (nightly, như backup/overnight)
1. `scheduler.register("distill", 24h, runDistill)` (tái dùng scheduler hiện có).
2. `runDistill`: đọc **utterance mới** (từ cursor) + **activity gần đây** + **memory hiện tại**
   (các note `source:"distill"`).
3. **Distill** (`claude -p` JSON, tool-less): input = memory hiện tại + nguyên liệu thô → output
   `{ops:[{op:"add|update|remove", id?, topic, text, reason}]}`. Cursor do HOST tính (max utterance
   id đã xử), không để LLM bịa.
4. **Apply tất định** (`applyMemoryOps`): `add`→create note; `update`→patch theo id/topic;
   `remove`→archive. Validate op + text ≤ cap entity (64KB — đã có). Cap tổng số note-distill (vd
   ≤ N) → quá thì prompt bảo prune cái giá-trị-thấp.
5. Lưu cursor (`registry/distill-state.json`, như `sched-state.json`). Log activity
   ("Distill: +2 fact, cập nhật 1, bỏ 1 cũ"). Broadcast `data-change`.

## Chất lượng (phần đáng làm, ép bằng prompt distiller)
- Chỉ chắt **fact BỀN/ổn định** — bỏ qua nhắc-một-lần, đừng bịa suy diễn. **Thà nhớ thiếu hơn nhớ sai.**
- **Gộp, không nhân đôi**: được đưa memory hiện tại → ra op `update`/`remove` thay vì `add` trùng
  (vd "đang tìm việc" → khi thấy "đã nhận việc" thì `update`/`remove`, không để hai fact cãi nhau).
- **Ngắn gọn mỗi fact**; chống phình (cap tổng + prune).

## Files
- **NEW `orchestrator/master/distill.mjs`**: `distillMemory({current, raw, run})` → gọi LLM, trả `{ops}`
  (inject `run` = hàm claude-p để test mock được) + `applyMemoryOps(entities, grants, ops)` tất định.
- **EDIT `orchestrator/server.mjs`**: `runDistill()` (nạp utterance-mới + activity + memory → distill →
  apply → cursor + log) + đăng ký nightly + (tuỳ) `POST /distill/run` cho test/"chắt ngay".
- Tái dùng: `entities` (note/utterance/query/commit), `scheduler`, `activityRing`, cap entity (64KB).

## Verification — `orchestrator/tests/distill-test.mjs` (mock LLM, tất định)
- **A (chắt)**: seed utterance ("làm backend", "thích theme tối", "đang tìm việc"), mock trả `add` →
  note `source:"distill"` được tạo; master context (query note) gồm chúng.
- **B (gộp/cập nhật)**: lần 2 có "đã nhận việc" + memory cũ "đang tìm việc" → mock trả `update`/`remove`
  → fact cũ bị thay, **không nhân đôi**.
- **C (cursor)**: lần 2 chỉ xử utterance MỚI (assert không chắt lại cái đã xử).
- **D (validate/cap)**: op text quá cap → bị từ chối (dùng lại cap entity); op kind lạ → bỏ.
- **E (không giẫm)**: note `remember` tay (`source≠distill`) **không bị distiller đụng**.

## Scope / giới hạn (thành thật)
- MVP chắt từ **utterance + activity** (chưa từ data app).
- Fact lưu dạng **note** (chưa có `profile` entity có cấu trúc — nới sau).
- **Nightly** (chưa real-time).
- Distiller **chỉ quản note của nó** (`source:"distill"`).
- Chất lượng phụ thuộc prompt distiller → giữ bảo thủ + cap + prune là lưới an toàn.

## Sequencing
1. `distill.mjs` (distill + apply, test bằng mock). 2. cursor/state. 3. server: `runDistill` + đăng ký
nightly + log. 4. (tuỳ) `/distill/run`. 5. test A–E. 6. (sau) `profile` entity + màn "Trí nhớ" để xem/sửa.
