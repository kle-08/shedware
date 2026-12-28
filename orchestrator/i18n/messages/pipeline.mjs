// Strings pipeline.mjs shows the owner: errors returned to the shell, build-card phases, and the findings of
// the run-and-use probe (which reach chat, and are also handed to the build agent as what went wrong).
// English is the source text; Vietnamese is a translation of it.
export const MESSAGES = {
  // delete / restore / revert
  "app.notFound": { vi: 'không thấy app "{id}"', en: 'app "{id}" not found' },
  "trash.empty": { vi: "thùng rác trống", en: "the trash is empty" },
  "trash.notFound": { vi: 'không thấy "{id}" trong thùng rác', en: '"{id}" is not in the trash' },
  "trash.exists": { vi: '"{id}" đang tồn tại — không ghi đè', en: '"{id}" already exists — not overwriting it' },
  "approve.changed": {
    vi: 'bản build của "{id}" mà thẻ này nói tới không còn nguyên trên máy; không cài gì cả. Hãy yêu cầu lại.',
    en: 'the build of "{id}" this card is about is no longer on the machine as it was built; nothing was installed. Ask for it again.',
  },
  "build.awaitsApproval": {
    vi: '"{id}" đang chờ bạn duyệt trong chat; hãy duyệt hoặc từ chối thẻ đó trước',
    en: '"{id}" is waiting for your approval in the chat; approve or reject it there first',
  },
  "approve.stale": {
    vi: 'app "{id}" đã bị xoá sau khi bản này được build; bản này không cài được nữa',
    en: 'the app "{id}" was deleted after this version was built; it can no longer be installed',
  },
  "trash.busy": {
    vi: 'có một app khác tên "{id}" đang được build hoặc đang chờ duyệt; xong việc đó rồi mới khôi phục được',
    en: 'an app called "{id}" is being built or is waiting for approval; restore the old one once that is settled',
  },
  "revert.noPrevious": { vi: "không có bản trước để hoàn tác", en: "no earlier version to undo to" },
  "revert.noVersion": { vi: "không thấy bản {version}", en: "version {version} not found" },
  "revert.noApp": { vi: 'app "{id}" không tồn tại', en: 'app "{id}" does not exist' },
  "revert.same": { vi: "đang ở bản này rồi", en: "already on this version" },
  "revert.sensitive": {
    vi: "bản này cần quyền nhạy cảm bản hiện tại không có — cần duyệt lại bằng thiết bị, không revert thẳng được",
    en: "that version needs a sensitive permission the current one doesn't have — it must be approved again on the device, it can't be reverted to directly",
  },
  "revert.noBundle": { vi: "bundle của bản này không còn trên đĩa", en: "that version's bundle is no longer on disk" },

  // what the interactive probe found (one press per control)
  "explore.press": { vi: "bấm «{control}»", en: "press «{control}»" },
  "explore.runtimeError": { vi: "{name} → lỗi lúc chạy: {error}", en: "{name} → runtime error: {error}" },
  "explore.blank": { vi: "{name} → màn hình trống", en: "{name} → blank screen" },
  "explore.netFailed": { vi: "{name} → gọi mạng lỗi ({status}) {url}", en: "{name} → network call failed ({status}) {url}" },
  "explore.nearEmpty": {
    vi: '{name} → màn hình gần như rỗng ({before}→{after} ký tự): "{text}"',
    en: '{name} → the screen is almost empty ({before}→{after} chars): "{text}"',
  },
  "explore.clipped": { vi: '{name} → chữ bị cắt cứng: "{text}"', en: '{name} → text cut off hard: "{text}"' },
  "explore.brokenImgs": { vi: "{name} → {count} ảnh không tải được", en: "{name} → {count} image(s) failed to load" },
  "explore.firstClipped": { vi: 'màn hình đầu: chữ bị cắt cứng: "{text}"', en: 'first screen: text cut off hard: "{text}"' },
  "explore.firstBrokenImgs": { vi: "màn hình đầu: {count} ảnh không tải được", en: "first screen: {count} image(s) failed to load" },
  "explore.firstOverflow": { vi: "màn hình đầu: nội dung tràn ngang", en: "first screen: content overflows sideways" },
  "explore.deadCopy": {
    vi: 'nút «{label}» trông như nút sao chép nhưng không gắn thuộc tính "copy"/"copy-from" nên bấm vào không chép gì (bỏ qua nếu nút này không phải để chép vào clipboard)',
    en: 'the button «{label}» looks like a copy button but carries no "copy"/"copy-from" attribute, so pressing it copies nothing (ignore this if the button is not meant to copy to the clipboard)',
  },
  "net.not2xx": { vi: "không 2xx", en: "not 2xx" },

  // why a built app counts as broken for the user
  "func.quota": { vi: "quá trần (quota) — bỏ qua self-heal", en: "over the daily cap (quota) — skipping self-heal" },
  "func.netFailed": { vi: "gọi mạng lỗi: {error}", en: "network call failed: {error}" },
  "func.runtimeError": { vi: "lỗi lúc chạy: {error}", en: "runtime error: {error}" },
  "func.errorState": {
    vi: "giao diện báo thiếu quyền / cap bị gỡ (hoặc thay tính năng bằng thông báo 'cần quyền/chưa hỗ trợ'): {text}",
    en: "the UI reports a missing permission / a removed capability (or a feature replaced with a 'permission needed/not supported' notice): {text}",
  },
  "func.connectorFailed": {
    vi: "gọi connector {name} không được ({what}): {reason}",
    en: "the call to connector {name} failed ({what}): {reason}",
  },
  "func.connectorUnread": {
    vi: "connector đã trả dữ liệu về nhưng giao diện báo không tải được",
    en: "the connector returned its data, yet the UI says it could not load",
  },
  "func.blank": { vi: "giao diện trống", en: "blank UI" },
  "func.tried": { vi: "dùng thử: {findings}", en: "when used: {findings}" },
  "func.parse": {
    vi: "fetch 200 có dữ liệu thật nhưng UI toàn số 0 — parse sai (đọc nhầm object *_units thay vì giá trị)",
    en: "the fetch returned 200 with real data but the UI shows only zeros — wrong parse (it read the *_units object instead of the values)",
  },

  // interaction flows / headless playtest
  "flow.stepFailed": { vi: 'bước "{step}" {detail}', en: 'step "{step}" {detail}' },
  "flow.failedWord": { vi: "thất bại", en: "failed" },
  "flow.error": { vi: "flow lỗi", en: "flow failed" },
  "play.initPanic": { vi: "panic khi khởi tạo: {error}", en: "panic at start-up: {error}" },
  "play.hungControl": { vi: "treo/không hồi đáp (timeout) khi bấm control", en: "hung/unresponsive (timeout) when a control was pressed" },
  "play.onEventThrew": { vi: "onEvent ném lỗi khi tương tác cơ bản", en: "onEvent threw during basic interaction" },
  "play.hung": { vi: "treo/không hồi đáp (timeout)", en: "hung/unresponsive (timeout)" },
  "play.stepFailed": { vi: "bước {step} — {detail}", en: "step {step} — {detail}" },
  "play.notPassed": { vi: "không đạt", en: "did not pass" },
  "play.flowFailed": { vi: "flow không đạt", en: "the flow did not pass" },

  // build gates + build-card phases
  "build.scopeBlocked": { vi: "diff-scope chặn: {summary}", en: "diff-scope blocked: {summary}" },
  "build.scopeError": { vi: "diff_scope (ngoài phạm vi cho phép): {summary}", en: "diff_scope (outside the allowed scope): {summary}" },
  "build.manifestNotPlain": {
    vi: "manifest.toml là một liên kết hoặc không còn là tệp thường: bản dựng bị dừng, không đọc hay ghi qua nó",
    en: "manifest.toml is a link or not a plain file: the build was stopped without reading or writing through it",
  },
  "build.noChange": {
    vi: "no_change: agent không sửa gì (app code + manifest y nguyên)",
    en: "no_change: the agent changed nothing (app code + manifest untouched)",
  },
  "phase.flowTry": { vi: "chạy thử flow → {reason}", en: "test flow → {reason}" },
  "phase.flowAdvisory": {
    vi: "flow còn lỗi sau ngân sách — vẫn xuất bản (advisory)",
    en: "the flow still fails after the round budget — publishing anyway (advisory)",
  },
  "phase.review": { vi: "dùng thử → xem lại: {finding}", en: "tried it → reviewing: {finding}" },
  "phase.design": { vi: "xem lại thiết kế trước khi đưa bạn xem", en: "reviewing the design before you see it" },
  "phase.designNotes": { vi: "chỉnh thiết kế: {finding}", en: "adjusting the design: {finding}" },
  "phase.apiDocs": { vi: "tra docs API: {host}", en: "looking up API docs: {host}" },
  "phase.testRun": { vi: "chạy thử → {reason}", en: "test run → {reason}" },
  "phase.picture": { vi: "tạo ảnh {n}/{total}: {name}", en: "making picture {n}/{total}: {name}" },
  "phase.fix": { vi: "sửa lỗi (vòng {round}/{total}{model})", en: "fixing (round {round}/{total}{model})" },
  "phase.reviewKept": {
    vi: "xem lại không cải thiện — giữ bản trước khi xem lại",
    en: "the review didn't improve it — keeping the pre-review build",
  },
};
