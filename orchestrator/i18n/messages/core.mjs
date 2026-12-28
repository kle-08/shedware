// Strings the smaller orchestrator modules show the owner (activity lines, build phases, errors that reach
// the shell or an app, default names). Keys are prefixed with the module that uses them. English is the
// source text; Vietnamese is a translation of it.
export const MESSAGES = {
  // build-agents.mjs — what the coding agent is doing, as a build-card phase
  "agent.run": { vi: "chạy: {cmd}", en: "run: {cmd}" },
  "agent.edit": { vi: "sửa {file}", en: "editing {file}" },
  "agent.read": { vi: "đọc {file}", en: "reading {file}" },
  "agent.search": { vi: "tìm trong mã", en: "searching the code" },

  // app-runtime.mjs — scheduled runs
  "sched.timeout": { vi: "{name}: hết giờ ({ms}ms) — dừng", en: "{name}: timed out ({ms}ms) — stopped" },
  "sched.error": { vi: "{name}: lỗi — {message}", en: "{name}: error — {message}" },
  "sched.notifyLimited": { vi: "{name}: gửi quá nhiều thông báo — bỏ bớt", en: "{name}: too many notifications — some were dropped" },
  "sched.noDevice": { vi: "chạy nền không có thiết bị để hỏi vị trí", en: "a background run has no device to ask for a location" },
  "sched.noBucket": { vi: "bucket không khả dụng", en: "bucket unavailable" },
  "sched.noConnector": { vi: "connector không khả dụng", en: "connector unavailable" },

  // scheduler.mjs
  "job.failed": { vi: "job {name} lỗi: {error}", en: "job {name} failed: {error}" },

  // backup.mjs
  "backup.r2Error": { vi: "r2 lỗi", en: "r2 error" },

  // files: file.mjs, docread.mjs, file-edit.mjs, import-file.mjs, export.mjs
  "file.storeNotConfigured": { vi: "kho file chưa cấu hình (R2)", en: "file storage is not set up (R2)" },
  "file.sharedKeyShape": { vi: "shared key phải dạng shared/<type>/<path>", en: "a shared key must look like shared/<type>/<path>" },
  "file.sharedPrefixShape": { vi: "shared prefix phải dạng shared/<type>/…", en: "a shared prefix must look like shared/<type>/…" },
  "file.noSharedRead": { vi: 'không có quyền đọc ngăn chung "{type}"', en: 'no permission to read the shared space "{type}"' },
  "file.noSharedWrite": { vi: 'không có quyền ghi ngăn chung "{type}"', en: 'no permission to write the shared space "{type}"' },
  "file.notFound": { vi: "không thấy file", en: "file not found" },
  "file.downloadFailed": { vi: "không tải được file (r2 {status})", en: "couldn't download the file (r2 {status})" },
  "file.downloadFailedNamed": { vi: "không tải được {name} (r2 {status})", en: "couldn't download {name} (r2 {status})" },
  "file.saveFailed": { vi: "không lưu được (r2 {status})", en: "couldn't save (r2 {status})" },
  "file.saveFailedNamed": { vi: "không lưu {name} (r2 {status})", en: "couldn't save {name} (r2 {status})" },
  "file.noPrevious": { vi: "không có bản trước để hoàn tác", en: "no earlier version to undo to" },
  "file.noneSelected": { vi: "chưa chọn file", en: "no file selected" },
  "file.editing": { vi: "Sửa {name}…", en: "Editing {name}…" },
  "file.editFailed": { vi: "Sửa {name} lỗi: {error}", en: "Editing {name} failed: {error}" },
  "file.edited": { vi: "Đã sửa {name} (v{version})", en: "Edited {name} (v{version})" },
  "file.reverted": { vi: "Hoàn tác {name}", en: "Undid the edit to {name}" },
  "file.sandboxMissingB": {
    vi: "sandbox OS (bwrap) không khả dụng — không thể chạy Mode B an toàn",
    en: "the OS sandbox (bwrap) is unavailable — Mode B cannot run safely",
  },
  "file.processing": { vi: "Xử lý {count} file: {instruction}…", en: "Processing {count} file(s): {instruction}…" },
  "file.agentFailed": { vi: "agent lỗi: {error}", en: "agent failed: {error}" },
  "file.noRunSh": { vi: "agent không tạo run.sh", en: "the agent did not create run.sh" },
  "file.scriptTimeout": { vi: "script chạy quá lâu, đã dừng", en: "the script ran too long and was stopped" },
  "file.noOutput": { vi: "script không tạo file output. {detail}", en: "the script produced no output file. {detail}" },
  "file.created": { vi: "Đã tạo {count} file từ xử lý", en: "Created {count} file(s) from processing" },
  "import.jsonOnly": {
    vi: "chỉ import được file JSON (có cấu trúc) thành entity — file khác dùng process_files",
    en: "only a (structured) JSON file can be imported as entities — use process_files for other files",
  },
  "import.badJson": { vi: "file không phải JSON hợp lệ", en: "the file is not valid JSON" },
  "import.empty": { vi: "JSON rỗng, không có gì để import", en: "the JSON is empty, nothing to import" },
  "import.shape": { vi: "JSON phải là một object hoặc một mảng các object", en: "the JSON must be an object or an array of objects" },
  "export.sandboxMissing": { vi: "sandbox (bwrap) không khả dụng", en: "the sandbox (bwrap) is unavailable" },
  "export.renderFailed": { vi: "render lỗi: {detail}", en: "render failed: {detail}" },
  "export.emptyPdf": { vi: "PDF rỗng", en: "empty PDF" },
  "export.tooLong": {
    vi: "nội dung dài {pages} trang (cần đúng 1 trang) — hãy rút ngắn lại",
    en: "the content is {pages} pages long (it must be exactly 1) — please shorten it",
  },
  "export.badHtml": { vi: "model không trả HTML hợp lệ", en: "the model did not return valid HTML" },
  "export.noData": { vi: "không thấy dữ liệu {what}", en: "no data found for {what}" },

  // research.mjs
  "research.tavilyMissing": { vi: "web search (Tavily) chưa được cấu hình", en: "web search (Tavily) is not set up" },
  "research.searchMissing": {
    vi: "web search chưa được cấu hình (cần Tavily key cho backend ngoài Claude)",
    en: "web search is not set up (a Tavily key is needed for a non-Claude backend)",
  },

  // improver.mjs
  "improve.errored": { vi: "từng lỗi lúc chạy", en: "has failed at runtime" },
  "improve.fuzz": { vi: "fuzz phát hiện: {faults}", en: "fuzz found: {faults}" },
  "improve.oldTier": { vi: "tier cũ (có thể nâng lên view)", en: "old tier (could be upgraded to view)" },
  "improve.noShot": { vi: "không chụp được màn hình", en: "couldn't take a screenshot" },

  // review-store.mjs
  "review.failed": { vi: "Chưa xem lại được {name}: {error}.", en: "Couldn't review {name}: {error}." },
  "review.unknownError": { vi: "lỗi không rõ", en: "unknown error" },
  "review.good": { vi: "Xem lại {name} xong: ổn, không có gì cần sửa.", en: "Reviewed {name}: looks good, nothing to fix." },
  "review.issues": { vi: "Xem lại {name} xong: {count} vấn đề.", en: "Reviewed {name}: {count} issues." },
  "review.issuesOne": { vi: "Xem lại {name} xong: {count} vấn đề.", en: "Reviewed {name}: {count} issue." },
  "review.tail": { vi: 'Muốn sửa cái nào thì nói, hoặc bảo "sửa hết".', en: 'Tell me which ones to fix, or say "fix all".' },

  // services.mjs, service-build.mjs
  "svc.redisDesc": { vi: "Redis — kho key-value / cache (nội bộ, không auth)", en: "Redis — key-value store / cache (internal, no auth)" },
  "svc.postgresDesc": { vi: "PostgreSQL — cơ sở dữ liệu SQL", en: "PostgreSQL — SQL database" },
  "svc.reservedEnv": {
    vi: "service đặt biến môi trường dành riêng cho hệ thống ({names}); đổi tên biến đó",
    en: "the service sets an environment variable reserved for the system ({names}); give it another name",
  },
  "svc.noNetwork": { vi: "không tạo được mạng cô lập", en: "couldn't create the isolated network" },
  "svc.started": { vi: "Khởi động service {id} (:{port})", en: "Started service {id} (:{port})" },
  "svc.startFailed": { vi: "Service {id} lỗi: {error}", en: "Service {id} failed: {error}" },
  "svc.noAnswer": { vi: "không trả lời", en: "not answering" },
  "svc.noReadyz": { vi: "service không có /readyz", en: "the service has no /readyz" },
  "svc.phase.modify": { vi: "sửa server", en: "editing the server" },
  "svc.phase.write": { vi: "viết server", en: "writing the server" },
  "svc.phase.probe": { vi: "chạy thử (chưa cấp quyền)", en: "test run (no permissions yet)" },
  "svc.phase.awaiting": { vi: "chờ duyệt", en: "awaiting approval" },
  "svc.phase.fix": { vi: "sửa lỗi (vòng {round}/{total})", en: "fixing (round {round}/{total})" },

  // skin-builder.mjs
  "skin.newLook": { vi: "Giao diện mới", en: "New look" },
  "skin.noFile": { vi: "agent không tạo skin.js", en: "the agent did not create skin.js" },
  "skin.phase.modify": { vi: "chỉnh trên bản hiện tại", en: "adjusting the current look" },
  "skin.phase.repair": { vi: "sửa giao diện", en: "fixing the look" },
  "skin.phase.write": { vi: "viết skin", en: "writing the skin" },
  "skin.phase.gate": { vi: "kiểm tra giao diện", en: "checking the look" },
  "skin.phase.board": { vi: "kiểm tra lưới widget", en: "checking the widget grid" },
  "skin.phase.vision": { vi: "soi bố cục", en: "inspecting the layout" },
  "skin.layoutIssues": { vi: "bố cục còn lỗi khi nhìn ảnh: {issues}", en: "the layout still has problems in the screenshot: {issues}" },
  "skin.gateFailed": { vi: "không qua kiểm tra sau {rounds} lần: {error}", en: "did not pass the checks after {rounds} tries: {error}" },
  "skin.noOldSkin": { vi: "không thấy skin cũ để sửa", en: "the old skin to fix was not found" },
  "skin.revertedReason": {
    vi: "giao diện tự revert khi chạy — sửa cho boot/render ổn định",
    en: "the look reverted itself at runtime — fix it so it boots/renders reliably",
  },

  // vault-catalog.mjs — who uses a key, in Settings → Keys
  "vault.tavily": { vi: "tìm kiếm web (Tavily)", en: "web search (Tavily)" },
  "vault.model": { vi: "nhà cung cấp mô hình AI", en: "AI model provider" },
  "vault.pictures": { vi: "mô hình tạo ảnh", en: "picture maker" },
  "vault.speech": { vi: "nhận giọng nói (Groq)", en: "dictation (Groq)" },
  "vault.r2": { vi: "kho tệp R2", en: "R2 file store" },

  // entities.mjs — the two workspaces every install starts with
  "ws.home": { vi: "Trang chủ", en: "Home" },
  "ws.work": { vi: "Việc", en: "Work" },

  // master.mjs — replies when the model gave nothing usable
  "master.notUnderstood": { vi: "Mình chưa hiểu rõ ý, bạn nói lại giúp nhé?", en: "I didn't quite get that — could you say it again?" },
  // master.mjs — replies when the model could not be called at all (the message was never read)
  "master.modelSignIn": {
    vi: "Mình không gọi được mô hình: phiên đăng nhập của nó đã hết hạn hoặc không hợp lệ. Bạn đăng nhập lại trên máy đang chạy OS (với Claude CLI: chạy claude rồi gõ /login), sau đó gửi lại tin nhắn nhé.",
    en: "I could not reach the model: its sign-in has expired or is not valid. Sign in again on the machine the OS runs on (with the Claude CLI: run claude, then /login), then send your message again.",
  },
  // …and when there is no model to call: nothing was ever set up (llm/model-status.ts)
  "master.noModel.signed-out": {
    vi: "Mình chưa trả lời được vì OS chưa có mô hình nào: Claude CLI chưa đăng nhập. Trên máy đang chạy OS, bạn chạy claude auth login, rồi gửi lại tin nhắn nhé.",
    en: "I cannot answer yet, because the OS has no model: the Claude CLI is not signed in. On the machine the OS runs on, run claude auth login, then send your message again.",
  },
  "master.noModel.cli-missing": {
    vi: "Mình chưa trả lời được vì OS chưa có mô hình nào: máy đang chạy OS chưa cài Claude CLI. Bạn cài nó và đăng nhập, rồi gửi lại tin nhắn nhé.",
    en: "I cannot answer yet, because the OS has no model: the Claude CLI is not installed on the machine the OS runs on. Install it and sign in, then send your message again.",
  },
  "master.noModel.no-key": {
    vi: "Mình chưa trả lời được vì nhà cung cấp mô hình đã chọn chưa có khoá. Bạn thêm khoá trong Cài đặt → Khoá, rồi gửi lại tin nhắn nhé.",
    en: "I cannot answer yet, because the chosen model provider has no key. Add it in Settings → Keys, then send your message again.",
  },
  "master.noModel.unknown-provider": {
    vi: "Mình chưa trả lời được vì OS không biết nhà cung cấp mô hình đã cấu hình. Bạn kiểm lại PAI_LLM_PROVIDER hoặc providers.json (claude-cli, anthropic hoặc openai).",
    en: "I cannot answer yet, because the OS does not know the model provider it is configured with. Check PAI_LLM_PROVIDER or providers.json (claude-cli, anthropic or openai).",
  },
  "master.modelBusy": {
    vi: "Mình không gọi được mô hình: nó không trả lời kịp (đang bận hoặc bị giới hạn lượt gọi). Bạn gửi lại sau ít phút nhé.",
    en: "I could not reach the model: it did not answer in time (busy, or rate-limited). Send your message again in a few minutes.",
  },
  "master.modelFailed": {
    vi: "Mình không gọi được mô hình nên chưa làm gì cả. Lý do nằm trong nhật ký của OS. Bạn thử gửi lại nhé.",
    en: "I could not reach the model, so nothing was done. The reason is in the OS log. Try sending your message again.",
  },
  "master.working": { vi: "Đang xử lý…", en: "Working on it…" },
  "master.unclear": { vi: "Mình chưa rõ ý lắm.", en: "I'm not sure what you mean." },
  "review.noVerdict": { vi: "bộ xem lại không trả lời", en: "the reviewer gave no answer" },
  "import.reservedType": {
    vi: "“{type}” là loại dữ liệu của hệ thống, không nhập vào đó được — hãy cho biết nên gọi dữ liệu này là gì",
    en: "“{type}” is one of the system's own data types and cannot be imported into — say what this data should be called",
  },
};
