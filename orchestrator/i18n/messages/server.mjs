// Every line server.mjs shows the owner (activity log, chat lines, errors the shell puts in a toast or card,
// default names), in both OS languages. English is the source text; Vietnamese is a translation of it.
// `{x}` is filled from the vars passed to t(key, vars). Keys are grouped by the area of server.mjs they serve.

export const MESSAGES = {
  // ── shared fragments ──
  "common.error": { vi: "lỗi", en: "error" },
  "name.error": { vi: "{name}: lỗi — {error}", en: "{name}: error — {error}" },

  // ── request / build status words (activity log) ──
  "status.published": { vi: "xong", en: "done" },
  "status.awaiting_approval": { vi: "chờ duyệt", en: "awaiting approval" },
  "status.awaiting_feedback": { vi: "chờ góp ý", en: "awaiting feedback" },
  "status.failed": { vi: "lỗi", en: "error" },
  "status.needs_owner": {
    vi: "cần bạn duyệt quyền mới, nên chưa cài",
    en: "needs your approval for a new permission, so it was not installed",
  },
  "status.exists": { vi: "đã có sẵn", en: "already exists" },
  "status.queued": { vi: "đang xếp", en: "queued" },
  "status.no_change": { vi: "không đổi gì (đã có sẵn)", en: "no change (already there)" },

  // ── the built-in browser (browser/browser.ts) ──
  "browser.none": {
    vi: "Không tìm thấy trình duyệt nào trên máy chủ. Cài Brave, Chrome hoặc Chromium, hoặc đặt PAI_BROWSER_PATH.",
    en: "No browser was found on the server. Install Brave, Chrome or Chromium, or set PAI_BROWSER_PATH.",
  },
  "browser.closed": { vi: "Trình duyệt đã đóng.", en: "The browser has closed." },
  "browser.asRoot": {
    vi: "Trình duyệt không chạy được bằng quyền root, và máy này không có người dùng “pai-browser” để chạy nó.",
    en: "The browser cannot run as root, and this machine has no “pai-browser” user to run it as.",
  },
  "browser.noAnswer": { vi: "Trình duyệt không trả lời.", en: "The browser did not answer." },
  "browser.failed": { vi: "Trình duyệt không làm được việc đó.", en: "The browser could not do that." },
  "browser.noWindow": {
    vi: "Trình duyệt chỉ nhận lệnh khi cửa sổ của nó đang mở.",
    en: "The browser takes commands only while its window is open.",
  },
  "browser.badAddress": {
    vi: "Chỉ mở được địa chỉ web (http hoặc https).",
    en: "Only web addresses (http or https) can be opened.",
  },
  "browser.agentDriving": {
    vi: "Trợ lý đang dùng trình duyệt này. Bấm Dừng trên thẻ của nó, hoặc chờ nó giao lại cho bạn.",
    en: "The assistant is using this browser. Press Stop on its card, or wait until it hands the browser to you.",
  },

  // ── the browser agent (browser/agent.ts) ──
  "browse.ask.title": { vi: "Trợ lý cần bạn trong trình duyệt", en: "The assistant needs you in the browser" },
  "browse.started": { vi: "Trợ lý bắt đầu dùng trình duyệt: {task}", en: "The assistant started using the browser: {task}" },
  "browse.done.log": { vi: "Trợ lý dùng xong trình duyệt ({n} bước)", en: "The assistant finished in the browser ({n} steps)" },
  "browse.done.empty": { vi: "Trợ lý đã xong việc trong trình duyệt.", en: "The assistant has finished in the browser." },
  "browse.stopped": { vi: "Đã dừng việc trong trình duyệt.", en: "The browser task was stopped." },
  "browse.failed": { vi: "Việc trong trình duyệt không xong được: {error}", en: "The browser task could not be finished: {error}" },
  "browse.unknown": { vi: "Không còn việc trình duyệt này nữa.", en: "This browser task is no longer here." },
  "browse.notWaiting": { vi: "Việc này không chờ bạn nữa.", en: "This task is not waiting for you any more." },
  "browse.notRunning": { vi: "Việc này không còn chạy.", en: "This task is not running." },
  "browse.saved.log": { vi: "Trợ lý lưu vào Tệp: {name} ({kb}KB)", en: "The assistant saved to Files: {name} ({kb}KB)" },
  "browse.busy": {
    vi: "Trợ lý đang làm một việc khác trong trình duyệt. Dừng việc đó trước, hoặc chờ nó xong.",
    en: "The assistant is doing another task in the browser. Stop it first, or wait until it is done.",
  },

  // ── settings ──
  "picture.noKey": {
    vi: "Trình tạo ảnh chưa có khoá của mô hình ảnh. Thêm khoá GEMINI trong Cài đặt, mục khoá.",
    en: "The picture maker has no key for the image model. Add the GEMINI key in Settings, under keys.",
  },
  "say.repeated": {
    vi: 'Mình vừa nhận đúng tin này và đang làm rồi, nên không làm lần thứ hai. Nếu bạn muốn làm lại thật thì nói "làm lại".',
    en: 'I just got this same message and am already on it, so I am not doing it a second time. If you do want it again, say "do it again".',
  },
  "pictures.made": {
    vi: "Đã tạo {count} ảnh cho {name}: {list}.",
    en: "Made {count} picture(s) for {name}: {list}.",
  },
  "design.notGraphics": {
    vi: 'Game đồ họa thì mình không dựng bản thiết kế tĩnh: nó không cho thấy nét vẽ, tỉ lệ, góc nhìn hay cảm giác điều khiển. Thay vào đó mình dựng một bản thử nhỏ chơi được (một cảnh, vài ảnh) để bạn duyệt rồi mới làm đầy đủ. Bạn nói "dựng bản thử" là mình làm.',
    en: 'A graphics game gets no still design from me: it would show nothing of the drawings, the scale, the camera or how the controls feel. Instead I build a small trial you can play (one place, a few pictures) for you to judge before the full game. Say "build the trial" and I will.',
  },
  "pictures.flawed": {
    vi: 'Mấy ảnh này của {name} đã vẽ nhưng nền chưa đúng, kể cả sau khi vẽ lại một lần: {list}. Muốn vẽ lại thì bảo mình "vẽ lại ảnh <tên>", và tả phong cách mà không nhắc tới giấy hay phông nền.',
    en: 'These pictures of {name} were drawn but their background is not right, also after one more try: {list}. To have one drawn again, tell me "draw <name> again", and describe the style without speaking of paper or a backdrop.',
  },
  "pictures.notMade": { vi: "Chưa tạo được ảnh cho {name}: {list}.", en: "Could not make these pictures for {name}: {list}." },
  "picture.missing": { vi: 'App không có ảnh tên "{name}".', en: 'The app has no picture named "{name}".' },
  "picture.blocked": {
    vi: "Nhà cung cấp mô hình ảnh đang từ chối tài khoản này ({error}). Kiểm tra số dư, khoá hoặc hạn mức ở trang của nhà cung cấp.",
    en: "The image model's provider is refusing this account ({error}). Check the credit, the key or the quota on the provider's side.",
  },
  "picture.failed": { vi: "Không tạo được ảnh: {error}", en: "The picture could not be made: {error}" },
  "speech.noKey": {
    vi: "Chưa có khoá của mô hình nhận giọng nói. Thêm khoá GROQ trong Cài đặt, mục khoá.",
    en: "There is no key for the speech model. Add the GROQ key in Settings, under keys.",
  },
  "speech.type": { vi: "Định dạng ghi âm này không dùng được.", en: "This recording format cannot be used." },
  "speech.empty": { vi: "Bản ghi âm trống.", en: "The recording is empty." },
  "speech.tooLong": { vi: "Bản ghi âm quá dài.", en: "The recording is too long." },
  "speech.blocked": {
    vi: "Nhà cung cấp mô hình nhận giọng nói đang từ chối tài khoản này ({error}). Kiểm tra khoá, số dư hoặc hạn mức ở trang của nhà cung cấp.",
    en: "The speech model's provider is refusing this account ({error}). Check the key, the credit or the quota on the provider's side.",
  },
  "speech.failed": { vi: "Chưa chuyển được giọng nói thành chữ: {error}", en: "The speech could not be turned into text: {error}" },
  "picture.shape": {
    vi: "Dải khung hình không xếp lại được thành một hàng (mô hình ảnh này cần ffmpeg trên máy chủ).",
    en: "The sheet of frames could not be put in one row (this image model needs ffmpeg on the server).",
  },
  "picture.provider.invalid": { vi: "Nhà cung cấp ảnh không hợp lệ.", en: "That is not a picture provider." },
  "picture.model.invalid": { vi: "Tên mô hình ảnh không hợp lệ.", en: "That is not a valid image model name." },
  "picture.quality.invalid": {
    vi: "Chất lượng ảnh phải là low, medium hoặc high.",
    en: "The picture quality must be low, medium or high.",
  },
  "picture.model.set.log": { vi: "Mô hình tạo ảnh: {provider} · {model}", en: "Image model: {provider} · {model}" },
  "picture.made.log": { vi: "Tạo một ảnh cho {app} ({model})", en: "Made a picture for {app} ({model})" },
  "err.model.invalid": { vi: "model không hợp lệ (sonnet/opus/haiku)", en: "invalid model (sonnet/opus/haiku)" },
  "err.provider.unknown": { vi: "không có nhà cung cấp này", en: "there is no such provider" },
  "err.provider.format": {
    vi: "địa chỉ không hợp lệ (ví dụ đúng: https://openrouter.ai/api/v1)",
    en: "this is not a valid address (a valid one: https://openrouter.ai/api/v1)",
  },
  "err.provider.plain": {
    vi: "địa chỉ ngoài mạng nhà phải bắt đầu bằng https, để khoá và nội dung không bị đọc trên đường đi",
    en: "an address outside your own network must start with https, so that nobody on the way can read the key and what you write",
  },
  "err.provider.model": { vi: "thiếu tên model, hoặc tên có dấu cách", en: "the model's name is missing, or has a space in it" },
  "err.provider.context": { vi: "cỡ bộ nhớ phải là số token, từ 4000 trở lên", en: "the size is a number of tokens, 4000 or more" },
  "err.provider.key": { vi: "khoá có ký tự lạ hoặc dấu cách", en: "the key holds a space or a character that no key has" },
  "err.provider.fixed": {
    vi: "nhà cung cấp đang được đặt bằng biến môi trường PAI_LLM_PROVIDER, nên chỉ đổi được ở đó",
    en: "the provider is set by the environment (PAI_LLM_PROVIDER), and can only be changed there",
  },
  "err.provider.file": {
    vi: "providers.json không đọc được, nên chưa ghi gì. Bạn sửa hoặc xoá tệp đó rồi thử lại",
    en: "providers.json cannot be read, so nothing was written. Mend or remove that file, then try again",
  },

  // ── backup / nightly improve / distill ──
  "backup.done": {
    vi: "Sao lưu: {entities} entity + {oplog} oplog → {file}{where}",
    en: "Backup: {entities} entities + {oplog} oplog rows → {file}{where}",
  },
  "nightly.count": { vi: "Lượt cải thiện đêm: {n} app", en: "Nightly improvement pass: {n} app(s)" },
  "nightly.noAgent": {
    vi: "Lượt cải thiện đêm: bỏ qua, OS đang chạy không có agent dựng app (AGENT=1)",
    en: "Nightly improvement pass: skipped, the OS is running without a build agent (AGENT=1)",
  },
  "nightly.none": { vi: "Lượt cải thiện đêm: không có app nào cần sửa", en: "Nightly improvement pass: no app needs work" },
  "nightly.improving": { vi: "Cải thiện {name} ({reasons})…", en: "Improving {name} ({reasons})…" },
  "nightly.improved": { vi: "{name}: đã cải thiện → v{version}, đang xem lại…", en: "{name}: improved → v{version}, reviewing…" },
  "nightly.issues": { vi: "{name}: còn vấn đề — {issues}", en: "{name}: still has issues — {issues}" },
  "nightly.declutter": {
    vi: "Gợi ý dọn {n} app lâu không mở: {apps} (bảo mình xoá nếu không cần)",
    en: "Cleanup suggestion: {n} app(s) not opened in a long time: {apps} (ask me to delete them if you don't need them)",
  },
  "distill.done": { vi: "Trí nhớ: +{added} fact{updated}{removed}", en: "Memory: +{added} fact(s){updated}{removed}" },
  "distill.updated": { vi: ", cập nhật {n}", en: ", {n} updated" },
  "distill.removed": { vi: ", bỏ {n}", en: ", {n} removed" },
  "distill.failed": { vi: "Chắt trí nhớ lỗi: {error}", en: "Memory distill failed: {error}" },

  // ── review ──
  "review.unviewable": { vi: "{name}: không xem được ({error})", en: "{name}: could not review ({error})" },
  "review.good": { vi: "{name}: ổn ✓", en: "{name}: looks good ✓" },
  "review.count": { vi: "{name}: {n} vấn đề (chi tiết trong chat)", en: "{name}: {n} issue(s) (details in chat)" },
  "review.start": { vi: "Xem lại {name}…", en: "Reviewing {name}…" },

  // ── after a build: widget fit, trial use, probe, vision review, flows ──
  "fit.fixing": {
    vi: "Widget {name} chưa vừa ô {size} ({w}×{h}px) — mình sửa cho vừa (lần {round}/{max})…",
    en: "The {name} widget doesn't fit its {size} tile ({w}×{h}px) — fixing it ({round}/{max})…",
  },
  "fit.log": {
    vi: "{name}: widget chưa vừa ô {size} — {summary} (lần {round})",
    en: "{name}: widget doesn't fit its {size} tile — {summary} (attempt {round})",
  },
  "fit.giveup": {
    vi: "⚠️ {name}: mình sửa {max} lần mà widget vẫn chưa vừa ô {size} ({w}×{h}px). Bảo mình đổi sang cỡ lớn hơn hoặc bớt nội dung nhé.",
    en: "⚠️ {name}: after {max} tries the widget still doesn't fit its {size} tile ({w}×{h}px). Ask me for a bigger size or less content.",
  },
  "starter.installed": { vi: "{name}: có sẵn cùng máy, đã cài", en: "{name}: came with the OS, installed" },
  "starter.failed": { vi: "{name} (app có sẵn) không cài được: {error}", en: "{name} (a starter app) could not be installed: {error}" },
  "import.fit": {
    vi: "⚠️ {name}: đã nhập nguyên trạng, nhưng widget chưa vừa ô {size} ({w}×{h}px). Bảo mình sửa nếu bạn muốn.",
    en: "⚠️ {name}: imported as it is, but the widget does not fit its {size} tile ({w}×{h}px). Ask me to fix it if you want.",
  },
  "import.flow": {
    vi: "⚠️ {name}: đã nhập nguyên trạng, nhưng {which} chưa chạy đúng ở đây. Chi tiết nằm trong nhật ký hoạt động. Bảo mình sửa nếu bạn muốn.",
    en: "⚠️ {name}: imported as it is, but {which} does not work here. The details are in the activity log. Ask me to fix it if you want.",
  },
  "fit.unmeasured": {
    vi: "{name}: không đo được fit ({error}) — coi như xong",
    en: "{name}: could not measure the fit ({error}) — treating it as done",
  },
  "fit.checkFailed": { vi: "fit-check lỗi", en: "fit check failed" },
  "fix.failed": { vi: "Mình sửa {name} chưa được: {error}", en: "I couldn't fix {name}: {error}" },
  "fix.noChange": {
    vi: "Mình thử sửa {name} nhưng agent không đổi gì, nên app vẫn như cũ.",
    en: "I tried to fix {name}, but the build agent changed nothing, so the app is as it was.",
  },
  "fix.noChange.reason": {
    vi: "Mình thử sửa {name} nhưng agent không đổi gì. Lý do của nó: {reason}",
    en: "I tried to fix {name}, but the build agent changed nothing. Its reason: {reason}",
  },
  "try.fixing": {
    vi: "{name}: dùng thử — {reason} — mình tự sửa (lần {round}/{max})…",
    en: "{name}: trying it out — {reason} — fixing it myself (attempt {round}/{max})…",
  },
  "try.log": { vi: "{name}: tự sửa (dùng thử): {reason}", en: "{name}: self-fix (trial use): {reason}" },
  "try.stillBad": { vi: "⚠️ {name}: dùng thử vẫn còn lỗi — {reason}.", en: "⚠️ {name}: still failing when tried out — {reason}." },
  "try.ok": { vi: "{name}: dùng thử (bấm từng nút) OK ✓", en: "{name}: trial use (every button pressed) OK ✓" },
  "probe.fixing": {
    vi: "{name}: chạy thử — {reason} — mình tự sửa (lần {round}/{max})…",
    en: "{name}: test run — {reason} — fixing it myself (attempt {round}/{max})…",
  },
  "probe.log": { vi: "{name}: tự sửa (probe): {reason}", en: "{name}: self-fix (probe): {reason}" },
  "probe.stillBad": {
    vi: "✓ {name} xong, nhưng chạy thử vẫn: {reason}. Muốn mình chỉnh thêm không?",
    en: "✓ {name} is done, but the test run still shows: {reason}. Want me to keep adjusting it?",
  },
  "trial.untested": {
    vi: "{name}: chưa thử thật {list}, vì lệnh này có thể thay đổi dữ liệu hoặc không rõ có chỉ đọc hay không. Lần dùng đầu tiên là lần thử thật.",
    en: "{name}: {list} was not tried for real, because it may change something or nothing says it only reads. Your first use of it is the real test.",
  },
  "trial.failed": {
    vi: "{name}: lúc chạy thử, {list} báo lỗi. Các lệnh khác chạy được, nên lỗi này có thể do app hoặc do thứ nó tìm không có.",
    en: "{name}: during the test run {list} answered with an error. Other calls worked, so it may be the app, or something it looked for that is not there.",
  },
  "trial.unavailable": {
    vi: "{name}: không gọi được {list} lúc chạy thử, nên phần đó chưa kiểm được. Có thể dịch vụ đang lỗi hoặc cần đăng nhập lại.",
    en: "{name}: {list} could not be used during the test run, so that part is unchecked. The service may be down, or need signing in again.",
  },
  "trial.uncalled": {
    vi: "{name}: lúc chạy thử app chưa gọi {list} lần nào, nên phần đó chưa kiểm được.",
    en: "{name}: the app did not call {list} during the test run, so that part is unchecked.",
  },
  "probe.good": {
    vi: "✓ {name} đã xong — chạy thử có dữ liệu thật, nhìn ổn.",
    en: "✓ {name} is done — the test run shows real data and it looks good.",
  },
  "done.modified": { vi: "✓ {name} đã sửa xong.", en: "✓ {name} has been updated." },
  "done.created": { vi: "✓ {name} đã làm xong.", en: "✓ {name} is ready." },
  "flow.fixing": {
    vi: "{name}: dùng thử thì {which} chưa chạy đúng — mình tự sửa (lần {round}/{max})…",
    en: "{name}: trying it out, {which} did not work — fixing it myself (attempt {round}/{max})…",
  },
  "flow.log": { vi: "{name}: tự sửa flow: {detail}", en: "{name}: self-fix (flow): {detail}" },
  "flow.stillBad.log": {
    vi: "{name}: flow vẫn lỗi sau {rounds} lần sửa — {detail}",
    en: "{name}: flow still failing after {rounds} fix attempt(s) — {detail}",
  },
  "flow.stillBad": {
    vi: "⚠️ {name}: {which} vẫn chưa chạy đúng sau {rounds} lần sửa. Chi tiết nằm trong nhật ký hoạt động. Muốn mình xem tiếp không?",
    en: "⚠️ {name}: {which} still does not work after {rounds} fix attempt(s). The details are in the activity log. Want me to keep at it?",
  },
  "flow.ok": { vi: "{name}: {n} flow tương tác OK ✓", en: "{name}: {n} interaction flow(s) OK ✓" },

  // ── build flow, cancel, amend ──
  "build.noChange": {
    vi: "Lần dựng này không đổi gì trong {name} nên không có bản mới. Agent dựng app không để lại lý do: có thể app đã làm được việc này, hoặc nó không tìm ra cách làm. Nói rõ hơn chỗ cần đổi để mình thử lại.",
    en: "This build changed nothing in {name}, so there is no new version. The build agent left no reason: the app may already do this, or it found no way to do it. Tell me more precisely what should change and I will try again.",
  },
  "build.noChange.reason": {
    vi: "Mình không đổi gì trong {name} và không tạo bản mới. Lý do: {reason}",
    en: "I changed nothing in {name} and made no new version. Reason: {reason}",
  },
  "build.notBuilt": {
    vi: "Mình chưa dựng được {name}: agent dựng app không viết gì và không để lại lý do. Nói rõ hơn nó cần làm gì để mình thử lại.",
    en: "I did not build {name}: the build agent wrote nothing and left no reason. Tell me more precisely what it should do and I will try again.",
  },
  "build.notBuilt.reason": {
    vi: "Mình chưa dựng {name}. Lý do: {reason}",
    en: "I did not build {name}. Reason: {reason}",
  },
  "push.approval.title": { vi: "Cần duyệt", en: "Approval needed" },
  "push.approval.body": {
    vi: "{name} đã dựng xong và xin quyền mới — mở OS để duyệt.",
    en: "{name} is built and asks for a new permission — open the OS to approve.",
  },
  "push.failed.title": { vi: "Dựng {name} thất bại", en: "Building {name} failed" },
  "push.src.chat": { vi: "OS: tin nhắn mới của Máy (khi bạn không mở trang)", en: "OS: a new message from the OS (when no page is open)" },
  "push.chat.title": { vi: "Máy nhắn", en: "Message from the OS" },
  "push.src.tasks": { vi: "OS: kết quả việc định kỳ", en: "OS: results of recurring tasks" },
  "push.src.reminders": { vi: "OS: lời nhắc bạn đã hẹn giờ", en: "OS: reminders you set a time for" },
  "push.held.title": { vi: "{n} thông báo mới", en: "{n} new notifications" },
  "push.timing.badQuiet": { vi: "giờ yên lặng phải có dạng 22:00-07:00", en: "quiet hours must look like 22:00-07:00" },
  "push.timing.badGap": { vi: "khoảng cách giữa hai lần báo phải từ 0 tới 240 phút", en: "the gap between sends must be 0 to 240 minutes" },
  "chat.place.unused": {
    vi: "Khung chat ở vị trí hiện tại không có: {fields}. Phần đó không đổi gì (cột chỉ có bề rộng, dải dưới chỉ có chiều cao, chỉ khung nổi mới có góc).",
    en: "Where the chat panel is now, it has no: {fields}. That part changed nothing (a column has only a width, the bottom strip only a height, only a floating panel has a corner).",
  },
  "push.timing.set": { vi: "Giờ báo: yên lặng {quiet}, cách nhau {gap} phút", en: "Notification timing: quiet {quiet}, {gap} min apart" },
  "task.proposed": { vi: "Đề xuất việc định kỳ: {name} (mỗi {every})", en: "Proposed recurring task: {name} (every {every})" },
  "task.propose.failed": { vi: "Mình chưa tạo được việc định kỳ đó: {error}", en: "I could not set up that recurring task: {error}" },
  "task.set.failed": { vi: "Mình chưa đổi được việc định kỳ đó: {error}", en: "I could not change that recurring task: {error}" },
  "task.approved": { vi: "Đã duyệt việc định kỳ: {name}", en: "Recurring task approved: {name}" },
  "task.refused": { vi: "Đã bỏ đề xuất: {name}", en: "Proposal dropped: {name}" },
  "task.deleted": { vi: "Đã xoá việc định kỳ: {name}", en: "Recurring task deleted: {name}" },
  "task.pausedBy": { vi: "Đã tạm dừng: {name}", en: "Paused: {name}" },
  "task.resumed": { vi: "Chạy lại: {name}", en: "Resumed: {name}" },
  "task.paused": {
    vi: "Việc định kỳ **{name}** bị tạm dừng vì chạy hỏng mấy lần liền: {error}. Bạn bật lại trong Cài đặt khi muốn.",
    en: "The recurring task **{name}** was paused after failing several times in a row: {error}. Turn it back on in Settings when you want.",
  },
  "remind.said": { vi: "**Nhắc bạn:** {text}", en: "**Reminder:** {text}" },
  "remind.push.title": { vi: "Nhắc bạn", en: "Reminder" },
  "remind.set": { vi: "Đã hẹn nhắc lúc {when}: {text}", en: "Reminder set for {when}: {text}" },
  "remind.set.every": { vi: "Đã hẹn nhắc từ {when}, lặp mỗi {every}: {text}", en: "Reminder set from {when}, every {every}: {text}" },
  "remind.failed": { vi: "Mình chưa hẹn được lời nhắc đó: {error}", en: "I could not set that reminder: {error}" },
  "task.ended": { vi: "Việc định kỳ **{name}** đã kết thúc.", en: "The recurring task **{name}** has ended." },
  "push.src.approval": { vi: "OS: bản dựng chờ duyệt", en: "OS: a build waits for approval" },
  "push.src.failed": { vi: "OS: dựng app thất bại", en: "OS: a build failed" },
  "push.src.unknown": { vi: "không có nguồn thông báo này", en: "there is no such notification source" },
  "push.src.on": { vi: "Bật thông báo: {name}", en: "Notifications on: {name}" },
  "push.src.off": { vi: "Tắt thông báo: {name}", en: "Notifications off: {name}" },
  "push.test.title": { vi: "Thông báo thử", en: "Test notification" },
  "push.test.body": { vi: "Máy này đã nhận được thông báo từ OS.", en: "This device receives notifications from the OS." },
  "build.failed": { vi: "Dựng {name} thất bại: {error}", en: "Building {name} failed: {error}" },
  "build.interrupted": {
    vi: "Lượt dựng {name} bị ngắt giữa chừng vì OS khởi động lại. Chưa có gì được cài, bản đang dùng vẫn nguyên. Nhắn lại yêu cầu để mình dựng tiếp.",
    en: "The build of {name} was cut off when the OS restarted. Nothing was installed and the version in use is untouched. Ask again and I will build it.",
  },
  "build.interrupted.error": { vi: "bị ngắt vì OS khởi động lại", en: "interrupted by a restart" },
  "build.cancelled": { vi: "{name}: đã huỷ", en: "{name}: cancelled" },
  "build.error": { vi: "Dựng {name} lỗi: {error}", en: "Building {name} hit an error: {error}" },
  "build.start": { vi: "Dựng {name}…", en: "Building {name}…" },
  "build.modify": { vi: "Sửa {name}…", en: "Updating {name}…" },
  "build.approved": { vi: "{name}: xong (đã duyệt)", en: "{name}: done (approved)" },
  "amend.notInstalled": {
    vi: 'Phần bổ sung cho {name} chưa làm được vì app chưa được cài: "{text}"',
    en: "The addition for {name} couldn't be done because the app isn't installed: \"{text}\"",
  },
  "amend.followUp": { vi: '{name}: giờ mình làm tiếp phần bổ sung — "{text}"', en: '{name}: now doing the addition — "{text}"' },
  "cancel.none": { vi: 'Không có build nào đang chạy cho "{id}" để huỷ.', en: 'There is no running build for "{id}" to cancel.' },
  "cancel.log": { vi: "Huỷ build {name}", en: "Cancelled the {name} build" },
  "cancel.published": {
    vi: "Đã dừng build {name}. Bản {version} đã được cài trước khi dừng — muốn quay về bản trước thì bảo mình hoàn tác.",
    en: "Stopped the {name} build. Version {version} was already installed before it stopped — ask me to revert if you want the previous version back.",
  },
  "cancel.done": {
    vi: "Đã huỷ build {name}. Bản đang dùng không bị thay đổi.",
    en: "Cancelled the {name} build. The version in use is unchanged.",
  },
  "amend.cancelled": {
    vi: 'Build "{id}" đã bị huỷ nên không bổ sung được.',
    en: 'The "{id}" build was cancelled, so nothing can be added to it.',
  },
  "amend.none": { vi: 'Không có build nào đang chạy cho "{id}" để bổ sung.', en: 'There is no running build for "{id}" to add to.' },
  "amend.log.injected": { vi: "{name}: bổ sung (đang làm luôn) — {text}", en: "{name}: addition (applied now) — {text}" },
  "amend.log.queued": { vi: "{name}: bổ sung (xếp hàng) — {text}", en: "{name}: addition (queued) — {text}" },
  "amend.serviceLate": {
    vi: "Service {name} đã qua bước viết code nên không chèn thêm được nữa — chờ nó xong rồi bảo mình sửa tiếp.",
    en: "Service {name} is past the code-writing step, so nothing more can be added — wait for it to finish, then ask me to change it.",
  },
  "amend.injected": {
    vi: 'Đã chuyển thêm cho agent đang làm {name}: "{text}" — nó làm luôn trong lượt này.',
    en: 'Passed this on to the agent working on {name}: "{text}" — it will do it in this pass.',
  },
  "amend.queued": {
    vi: '{name} đã qua bước viết code, nên phần "{text}" mình xếp hàng và làm ngay sau khi bản này xong.',
    en: '{name} is past the code-writing step, so I queued "{text}" and will do it right after this version is done.',
  },

  // ── skin (the regenerable look) ──
  "skin.built.log": { vi: 'Giao diện "{label}": dựng xong, chờ xem/duyệt', en: 'Look "{label}": built, waiting for your review/approval' },
  "skin.caveat": {
    vi: " ⚠️ Nhưng mình soi lại trên home thật thì thấy: {note}",
    en: " ⚠️ But checking it on the real home screen I saw: {note}",
  },
  "skin.caveat.generic": {
    vi: " ⚠️ Nhưng mình soi lại trên home thật thì thấy bố cục còn chỗ chưa ổn — mở xem kỹ trước khi duyệt.",
    en: " ⚠️ But checking it on the real home screen, the layout still has rough spots — look closely before approving.",
  },
  "skin.built": {
    vi: 'Giao diện mới "{label}" đã dựng xong — mở xem thử rồi duyệt nhé.{caveat}',
    en: 'The new look "{label}" is built — open it to preview, then approve.{caveat}',
  },
  "skin.applied.log": { vi: "Giao diện {id}: đã áp dụng cho mọi thiết bị", en: "Look {id}: applied on every device" },
  "skin.applied.baseline.log": { vi: "Giao diện gốc: đã áp dụng cho mọi thiết bị", en: "The original look: applied on every device" },
  "skin.deleted.log": { vi: 'Giao diện "{name}": đã xoá khỏi mọi thiết bị', en: 'Look "{name}": deleted from every device' },
  "skin.delete.inuse": { vi: "giao diện này đang được dùng", en: "this look is in use" },
  "skin.delete.bundled": {
    vi: "giao diện này đi kèm hệ thống, không xoá được",
    en: "this look comes with the system and cannot be deleted",
  },
  "skin.error.log": { vi: 'Giao diện "{label}": lỗi — {error}', en: 'Look "{label}": error — {error}' },
  "skin.build.failed": { vi: 'Dựng giao diện "{label}" không được: {error}', en: 'Couldn\'t build the look "{label}": {error}' },
  "skin.build.error": { vi: "Dựng giao diện lỗi: {error}", en: "Building the look failed: {error}" },
  "skin.defaultLabel": { vi: "Giao diện mới", en: "New look" },
  "skin.redesign.start": { vi: "Thiết kế lại giao diện: {label}…", en: "Redesigning the look: {label}…" },
  "skin.repaired.log": { vi: "Giao diện {id}: đã sửa → {newId}", en: "Look {id}: repaired → {newId}" },
  "skin.repair.label": { vi: "Bản sửa", en: "Repaired version" },
  "skin.repaired": {
    vi: "Đã sửa xong giao diện — mở xem thử rồi duyệt nhé.",
    en: "The look is repaired — open it to preview, then approve.",
  },
  "skin.repair.failed.log": { vi: "Giao diện {id}: sửa không được — {error}", en: "Look {id}: could not repair — {error}" },
  "skin.repair.failed": { vi: "Sửa giao diện không được: {error}", en: "Couldn't repair the look: {error}" },
  "skin.repair.error": { vi: "Sửa giao diện lỗi: {error}", en: "Repairing the look failed: {error}" },
  "skin.repair.start": { vi: "Sửa giao diện {id}…", en: "Repairing look {id}…" },
  "err.id.missing": { vi: "thiếu id", en: "missing id" },

  // ── master actions: design, data, files ──
  "design.build.failed": { vi: "Không dựng được từ bản thiết kế: {error}.", en: "Couldn't build from the design: {error}." },
  "design.adjusting": { vi: "Chỉnh thiết kế…", en: "Adjusting the design…" },
  "design.start": { vi: "Thiết kế {name}…", en: "Designing {name}…" },
  "design.failed.log": { vi: "Thiết kế {name} lỗi: {error}", en: "Design {name} failed: {error}" },
  "design.failed": {
    vi: 'Thiết kế "{name}" chưa ra được ({error}). Thử lại hoặc mô tả rõ hơn giúp mình nha.',
    en: 'The design for "{name}" didn\'t come out ({error}). Try again or describe it in more detail.',
  },
  "design.silent": {
    vi: 'Bản thiết kế "{name}" bị dừng giữa chừng vì mô hình ngừng trả lời quá lâu. Không phải do yêu cầu của bạn: bảo mình "thiết kế lại" là mình làm lại.',
    en: 'The design of "{name}" was stopped part-way: the model went quiet for too long. It is not your request: tell me "design it again" and I will.',
  },
  "design.tooBig": {
    vi: 'Thiết kế "{name}" quá lớn để vẽ trong một lần nên chưa ra được. Bạn xin thiết kế cho một màn hoặc một phần thôi, hoặc bảo mình làm thẳng từng phần mà không cần thiết kế trước.',
    en: 'The design for "{name}" is too much to draw in one go, so it did not come out. Ask for the design of one screen or one part, or tell me to build it part by part without a design first.',
  },
  "design.defaultName": { vi: "Bản thiết kế", en: "Design" },
  "design.ready": {
    vi: 'Xong bản thiết kế "{title}". Bấm để mở xem + chỉnh.',
    en: 'The design "{title}" is ready. Click to open it, look + adjust.',
  },
  "design.error.log": { vi: "Thiết kế lỗi: {error}", en: "Design failed: {error}" },
  "design.error": { vi: 'Thiết kế "{name}" lỗi: {error}. Thử lại nha.', en: 'The design for "{name}" failed: {error}. Please try again.' },
  "err.design.notFound": { vi: "không tìm thấy bản thiết kế", en: "design not found" },
  "data.migrate.start": { vi: "Chuyển dữ liệu {from} → {type}…", en: "Migrating data {from} → {type}…" },
  "data.edit.start": { vi: "Sửa dữ liệu {type}…", en: "Editing {type} data…" },
  "data.edit.done": { vi: 'Xong — đã cập nhật {count} mục "{type}".', en: 'Done — updated {count} "{type}" item(s).' },
  "source.reader.start": { vi: "Đọc mã của {name}…", en: "Reading the code of {name}…" },
  "source.reader.done": { vi: "Đã đọc mã của {name} ({files} tệp)", en: "Read the code of {name} ({files} files)" },
  "source.reader.failed": { vi: "Không đọc được mã của {name}: {error}", en: "Could not read the code of {name}: {error}" },
  "source.reading": { vi: "Để mình đọc hết mã của app này rồi trả lời.", en: "Let me read all of this app's code, then answer." },
  "source.failed": {
    vi: "Mình chưa đọc được hết mã của app này. Thử hỏi lại nhé.",
    en: "I couldn't read all of this app's code just now. Ask me again.",
  },
  "data.edit.partial": {
    vi: 'Đã cập nhật {count} mục "{type}", nhưng {left} mục KHÔNG được lưu vì sai dạng dữ liệu của app: {why}',
    en: 'Updated {count} "{type}" item(s), but {left} were NOT stored because they do not fit the app\'s data: {why}',
  },
  "data.edit.failed": { vi: 'Sửa dữ liệu "{type}" lỗi: {error}', en: 'Editing "{type}" data failed: {error}' },
  "data.edit.done.log": { vi: "{type}: cập nhật {count} mục", en: "{type}: updated {count} item(s)" },
  "data.edit.failed.log": { vi: "{type} lỗi: {error}", en: "{type} failed: {error}" },
  "data.delete.log": { vi: "Xoá data {type}: {count} mục (archive)", en: "Deleted {type} data: {count} item(s) (archived)" },
  "data.delete.failed.log": { vi: "Xoá data {type} lỗi: {error}", en: "Deleting {type} data failed: {error}" },
  "files.organize.start": { vi: "Dọn thư mục 📁…", en: "Tidying the 📁 folder…" },
  "files.organize.failed": { vi: "Dọn thư mục lỗi: {error}", en: "Tidying the folder failed: {error}" },
  "files.organize.failed.log": { vi: "Dọn 📁 lỗi: {error}", en: "Tidying 📁 failed: {error}" },
  "files.organize.dupes": {
    vi: " Có {n} nhóm có thể trùng — mở Dữ liệu/📁 để xoá bớt nếu muốn.",
    en: " {n} group(s) may be duplicates — open Data/📁 to remove some if you like.",
  },
  "files.organize.done": {
    vi: "Đã dọn 📁: xếp {grouped} tệp vào {n} thư mục ({folders}).{dupes}",
    en: "Tidied 📁: sorted {grouped} file(s) into {n} folder(s) ({folders}).{dupes}",
  },
  "files.organize.done.log": { vi: "Dọn 📁: {grouped} tệp → {n} thư mục", en: "Tidied 📁: {grouped} file(s) → {n} folder(s)" },
  "app.renamed": { vi: "Đổi tên {id} → {name}", en: "Renamed {id} → {name}" },
  "made.folder": { vi: "Ảnh đã tạo", en: "Made pictures" },
  "made.noWords": { vi: "Cần mô tả bức ảnh muốn vẽ.", en: "The picture needs words for what it shows." },
  "made.badRef": {
    vi: "Ảnh mẫu phải là một file PNG của bạn, không quá 4 MB.",
    en: "The picture to draw from must be a PNG file of yours, at most 4 MB.",
  },
  "made.notStored": {
    vi: "Vẽ được ảnh nhưng không lưu được vào kho file ({status}).",
    en: "The picture was made but could not be stored ({status}).",
  },
  "made.log": { vi: "Vẽ ảnh {name} ({model})", en: "Made the picture {name} ({model})" },
  "icons.start": { vi: "Đang vẽ {n} icon ảnh", en: "Drawing {n} picture icon(s)" },
  "icons.drawn": { vi: "Đã vẽ xong {n} icon ảnh.", en: "Drew {n} picture icon(s)." },
  "icons.partial": {
    vi: "Vẽ được {n} icon ảnh, còn {left} cái chưa vẽ: {why}. Các app đó vẫn dùng icon nét mảnh.",
    en: "Drew {n} picture icon(s); {left} not drawn: {why}. Those apps keep their line icon.",
  },
  "app.restored": { vi: "Khôi phục app: {name}{widgets}", en: "Restored app: {name}{widgets}" },
  "app.restored.widgets": { vi: " · đặt lại {n} widget", en: " · put back {n} widget(s)" },
  "app.reverted": { vi: "Hoàn tác {name} về {version}", en: "Reverted {name} to {version}" },
  "err.app.unknown": { vi: "không rõ app nào", en: "not sure which app" },

  // ── workspaces ──
  "err.ws.notFound": { vi: 'không có không gian "{name}"', en: 'no workspace named "{name}"' },
  "err.ws.nameMissing": { vi: "thiếu tên không gian", en: "missing workspace name" },
  "err.ws.exists": { vi: 'đã có không gian "{name}"', en: 'a workspace named "{name}" already exists' },
  "err.ws.newNameMissing": { vi: "thiếu tên mới", en: "missing new name" },
  "err.ws.last": { vi: "phải còn ít nhất một không gian", en: "at least one workspace must remain" },
  "err.op.invalid": { vi: "op không hợp lệ", en: "invalid op" },

  // ── data + export endpoints ──
  "err.r2": { vi: "kho file chưa cấu hình (R2)", en: "file storage is not configured (R2)" },
  "err.r2.short": { vi: "R2 chưa cấu hình", en: "R2 is not configured" },
  "err.type.missing": { vi: "thiếu loại dữ liệu", en: "missing data type" },
  "err.type.missing.arg": { vi: "thiếu loại dữ liệu (type)", en: "missing data type (type)" },
  "err.type.missing.short": { vi: "thiếu type", en: "missing type" },
  "err.export.noRead": { vi: 'app không có quyền đọc "{type}"', en: 'the app has no permission to read "{type}"' },
  "err.export.format": { vi: 'định dạng "{fmt}" chưa hỗ trợ (hiện chỉ PDF)', en: 'format "{fmt}" is not supported yet (PDF only for now)' },
  "err.export.busy": { vi: "đang xuất, đợi chút", en: "an export is already running, one moment" },
  "export.entity.start": { vi: "Xuất {type} (app {app})…", en: "Exporting {type} (app {app})…" },
  "export.entity.done": { vi: "Xuất PDF {type}: {name} ({pages} trang)", en: "Exported {type} PDF: {name} ({pages} page(s))" },
  "export.entity.failed": { vi: "Xuất {type} lỗi: {error}", en: "Exporting {type} failed: {error}" },
  "export.pdf.done.log": { vi: "Xuất PDF: {name} ({pages} trang)", en: "Exported PDF: {name} ({pages} page(s))" },
  "export.pdf.failed.log": { vi: "Xuất PDF lỗi: {error}", en: "PDF export failed: {error}" },
  "export.pdf.start": { vi: "Xuất PDF {type}…", en: "Exporting {type} PDF…" },
  "export.pdf.type.failed": { vi: "Xuất PDF {type} lỗi: {error}", en: "Exporting {type} PDF failed: {error}" },
  "export.pdf.done": {
    vi: 'Đã xuất PDF "{name}" ({pages} trang) — mở Tệp để tải.',
    en: 'Exported PDF "{name}" ({pages} page(s)) — open Files to download it.',
  },
  "err.html.missing": { vi: "thiếu html", en: "missing html" },
  "err.type.system.edit": {
    vi: 'type "{type}" là hệ thống, không sửa qua đây',
    en: 'type "{type}" is a system type and can\'t be edited here',
  },
  "err.type.system.delete": {
    vi: 'type "{type}" là hệ thống, không xoá qua đây',
    en: 'type "{type}" is a system type and can\'t be deleted here',
  },
  "err.type.system": { vi: 'type "{type}" là hệ thống', en: 'type "{type}" is a system type' },
  "err.data.noOps": {
    vi: "không tạo được thao tác hợp lệ (shape không khớp?)",
    en: "couldn't produce a valid operation (shape mismatch?)",
  },
  "err.item.notFound": { vi: "không tìm thấy mục", en: "item not found" },
  "err.commit.rate": { vi: "quá nhiều thao tác ghi, thử lại sau", en: "too many writes, try again later" },

  // ── app capabilities: ai / net / files / media / bucket / connector ──
  "err.cap.ai": { vi: "app chưa được cấp quyền AI", en: "the app has not been granted AI access" },
  "err.cap.net": { vi: "app chưa được cấp quyền mạng", en: "the app has not been granted network access" },
  "err.cap.netBackground": {
    vi: "lượt chạy nền không được gửi dữ liệu: app chưa được cấp quyền gửi khi chạy nền (background_write = true)",
    en: "a background run may not send: the app has not been granted sending while nobody is using it (background_write = true)",
  },
  "err.cap.netWrite": {
    vi: "app chỉ được đọc từ mạng, chưa được cấp quyền gửi dữ liệu (write = true)",
    en: "the app may only read from the network; it has not been granted sending (write = true)",
  },
  "err.cap.files": { vi: "app chưa được cấp quyền file", en: "the app has not been granted file access" },
  "err.cap.notify": { vi: "app chưa được cấp quyền thông báo", en: "the app has not been granted notifications" },
  "err.cap.bucket": { vi: "app chưa được cấp quyền bucket", en: "the app has not been granted bucket access" },
  "err.cap.connector": { vi: "app chưa được cấp quyền connector", en: "the app has not been granted connector access" },
  "err.cap.daily": { vi: "quá trần {cap} lần/ngày", en: "over the limit of {cap} calls/day" },
  "err.file.tooBig": { vi: "file quá lớn (> {max} bytes)", en: "file too large (> {max} bytes)" },
  "err.file.tooBigMb": { vi: "file quá lớn (> {mb}MB)", en: "file too large (> {mb}MB)" },
  "upload.received": { vi: "Nhận file: {name} ({kb}KB)", en: "Received file: {name} ({kb}KB)" },
  "upload.described": { vi: "Đã hiểu {name}: {summary}", en: "Understood {name}: {summary}" },
  "upload.app.received": { vi: "{app}: nhận file riêng {name} ({kb}KB)", en: "{app}: received private file {name} ({kb}KB)" },
  "upload.app.media": { vi: "{app}: nhận media lớn {name} ({mb}MB)", en: "{app}: received large media {name} ({mb}MB)" },
  "err.upload.noSession": { vi: "phiên tải không tồn tại", en: "upload session not found" },
  "err.upload.badPart": { vi: "part không hợp lệ", en: "invalid part" },
  "err.upload.partTooBig": { vi: "part quá lớn", en: "part too large" },
  "err.upload.partsMissing": { vi: "thiếu part", en: "missing parts" },
  "err.upload.partMissing": { vi: "thiếu part {n}", en: "missing part {n}" },
  "err.key.invalid": { vi: "key không hợp lệ", en: "invalid key" },
  "err.bucket.unregistered": { vi: 'bucket "{name}" chưa được đăng ký', en: 'bucket "{name}" is not registered' },
  "err.bucket.noKeys": { vi: 'bucket "{name}" thiếu khoá trong vault', en: 'bucket "{name}" is missing its keys in the vault' },
  "err.bucket.prefixRead": { vi: "prefix ngoài quyền đọc", en: "prefix is outside the read permission" },
  "err.bucket.keyTooLong": { vi: "key quá dài (> 1024)", en: "key too long (> 1024)" },
  "err.bucket.keyRead": { vi: "key ngoài quyền đọc", en: "key is outside the read permission" },
  "err.bucket.objectTooBig": {
    vi: "object quá lớn (> {max} bytes) — dùng media node bucket-key",
    en: "object too large (> {max} bytes) — use a bucket-key media node",
  },
  "err.bucket.keyWrite": {
    vi: "key ngoài quyền ghi (app phải khai write=[...])",
    en: "key is outside the write permission (the app must declare write=[...])",
  },
  "err.bucket.contentTooBig": { vi: "content quá lớn (> {max} bytes)", en: "content too large (> {max} bytes)" },
  "bucket.registered": { vi: 'Đăng ký bucket "{id}" ({bucket})', en: 'Registered bucket "{id}" ({bucket})' },
  "err.connector.only": { vi: "app chỉ được dùng connector {list}", en: "the app may only use connector {list}" },
  "err.connector.unregistered": { vi: "connector chưa được đăng ký", en: "connector is not registered" },
  "err.connector.unregistered.named": { vi: 'connector "{name}" chưa được đăng ký', en: 'connector "{name}" is not registered' },
  "connector.propose.failed": { vi: "Chưa đề xuất được connector: {error}", en: "Couldn't propose the connector: {error}" },
  "connector.propose.clash": {
    vi: 'Tên connector "{id}" đã được dùng ({kind}). Chọn tên khác.',
    en: 'The connector name "{id}" is already in use ({kind}). Pick another name.',
  },
  "connector.ready": {
    vi: '✓ Connector "{id}" đã sẵn sàng: {n} tool{tools}. Giờ bảo mình làm app dùng nó được rồi.',
    en: '✓ Connector "{id}" is ready: {n} tool(s){tools}. You can now ask me to build an app that uses it.',
  },
  "connector.unreachable": {
    vi: 'Connector "{id}" đã đăng ký nhưng chưa gọi được: {error}',
    en: 'Connector "{id}" is registered but can\'t be called yet: {error}',
  },
  "connector.error.log": { vi: "Connector {id}: lỗi — {error}", en: "Connector {id}: error — {error}" },
  "err.connector.httpOnly": {
    vi: "chỉ đăng ký connector HTTP qua đường này (stdio chạy code trên máy — cấu hình tay)",
    en: "only HTTP connectors can be registered this way (stdio runs code on this machine — set it up by hand)",
  },
  "err.connector.nameUsed": { vi: "tên connector đã được dùng", en: "connector name already in use" },
  "connector.registered": { vi: 'Đăng ký connector "{id}" ({host})', en: 'Registered connector "{id}" ({host})' },
  "connector.tools.unknown": {
    vi: 'Không đổi được tool của "{id}": đây không phải connector MCP đã đăng ký.',
    en: 'Couldn\'t change the tools of "{id}": it is not a registered MCP connector.',
  },
  "connector.tools.failed": { vi: 'Không đổi được tool của "{id}": {error}', en: 'Couldn\'t change the tools of "{id}": {error}' },
  "connector.tools.same": {
    vi: 'Connector "{id}" đã cho phép đúng các tool đó rồi.',
    en: 'Connector "{id}" already allows exactly those tools.',
  },
  "connector.tools.changed": { vi: 'Connector "{id}": app được dùng {list}', en: 'Connector "{id}": apps may use {list}' },
  "connector.tools.all": { vi: "mọi tool", en: "every tool" },
  "connector.removed": { vi: 'Gỡ connector "{id}"', en: 'Removed connector "{id}"' },
  "trial.notSent": {
    vi: "chưa gửi: đây là lần chạy thử của app",
    en: "not sent: this is a test run of the app",
  },
  "trial.status": { vi: "dịch vụ trả HTTP {status}", en: "the service answered HTTP {status}" },
  "trial.toolError": { vi: "dịch vụ nhận lệnh nhưng báo lỗi", en: "the service took the call and answered with an error" },
  "err.connector.opJson": { vi: "op phải là JSON hợp lệ", en: "op must be valid JSON" },
  "err.connector.notAllowed": { vi: "method/path ngoài quyền connector", en: "method/path is outside the connector's permission" },
  "err.method.invalid": { vi: "method không hợp lệ", en: "invalid method" },
  "err.service.http": { vi: "service trả HTTP {status}", en: "service returned HTTP {status}" },
  "err.service.unreachable": { vi: "không gọi được service: {error}", en: "could not reach the service: {error}" },

  // ── owner files (read / edit / process / import) ──
  "err.file.notFound": { vi: "không thấy file", en: "file not found" },
  "file.read.start": { vi: "Đọc {name}…", en: "Reading {name}…" },
  "file.read.done": { vi: "Đã đọc {name}", en: "Finished reading {name}" }, // not "Read {name}": that reads as an order, and as an agent's tool call
  "file.read.failed.log": { vi: "Đọc {name} lỗi: {error}", en: "Reading {name} failed: {error}" },
  "file.read.empty": {
    vi: 'Mình đã xem "{name}" nhưng không rút ra được nội dung.',
    en: 'I looked at "{name}" but couldn\'t extract any content.',
  },
  "file.read.failed": { vi: 'Mình không đọc được "{name}": {error}', en: 'I couldn\'t read "{name}": {error}' },
  "file.edit.done": {
    vi: 'Đã sửa "{name}" (bản v{version}). Mở Tệp để xem/tải, hoặc bảo mình hoàn tác.',
    en: 'Edited "{name}" (version v{version}). Open Files to view/download it, or ask me to undo.',
  },
  "file.revert.done": { vi: 'Đã hoàn tác "{name}" về bản trước.', en: 'Reverted "{name}" to the previous version.' },
  "file.process.done": {
    vi: "Đã xử lý xong — tạo {n} file mới: {names}. Mở Tệp để xem/tải.",
    en: "Done processing — created {n} new file(s): {names}. Open Files to view/download.",
  },
  "file.import.failed.log": { vi: "Import {name} lỗi: {error}", en: "Import {name} failed: {error}" },
  "file.deleted": { vi: "Xoá tệp: {name}", en: "Deleted file: {name}" },

  // ── services ──
  "svc.net.wsBlocked": { vi: "{id} ws chặn: {error}", en: "{id} ws blocked: {error}" },
  "svc.net.blocked": { vi: "{id} net chặn: {error}", en: "{id} net blocked: {error}" },
  "svc.bucket.denied": { vi: "{id} bucket {op} từ chối: {error}", en: "{id} bucket {op} denied: {error}" },
  "svc.running.log": { vi: "Service {id} chạy (:{port}){missing}", en: "Service {id} running (:{port}){missing}" },
  "svc.running.missing": { vi: " — thiếu secret: {names}", en: " — missing secrets: {names}" },
  "svc.notReady.secrets": { vi: "thiếu secret: {names}", en: "missing secrets: {names}" },
  "svc.notReady.keys": { vi: "thiếu khoá API trong vault: {names}", en: "missing API keys in the vault: {names}" },
  "svc.notReady.config": { vi: "chưa cấu hình: {names}", en: "not configured: {names}" },
  "svc.notReady.readyz": { vi: "/readyz báo chưa sẵn sàng{detail}", en: "/readyz reports not ready{detail}" },
  "err.service.notFound": { vi: "không thấy service", en: "service not found" },
  "svc.secrets.none": { vi: 'Service "{id}" không thiếu secret nào.', en: 'Service "{id}" isn\'t missing any secrets.' },
  "svc.report.stopped": { vi: 'Service "{id}" KHÔNG chạy.', en: 'Service "{id}" is NOT running.' },
  "svc.report.notReady": {
    vi: 'Service "{id}" đã chạy nhưng CHƯA dùng được — {why}.',
    en: 'Service "{id}" is running but NOT usable yet — {why}.',
  },
  "svc.report.unknown": {
    vi: 'Service "{id}" đang chạy (bản cũ, không tự báo được đã sẵn sàng hay chưa).',
    en: 'Service "{id}" is running (an old version that can\'t report whether it is ready).',
  },
  "svc.report.ready": { vi: '✓ Service "{id}" đang chạy và sẵn sàng{connector}.', en: '✓ Service "{id}" is running and ready{connector}.' },
  "svc.report.connector": { vi: ' (app gọi qua connector "{name}")', en: ' (apps call it through the connector "{name}")' },
  "svc.resumed": { vi: "Khởi động service {id} (:{port})", en: "Started service {id} (:{port})" },
  "svc.error": { vi: "Service {id} lỗi: {error}", en: "Service {id} error: {error}" },
  "err.service.building": { vi: "service này đang được dựng", en: "this service is already being built" },
  "svc.modify.start.log": { vi: "Sửa service {name}…", en: "Updating service {name}…" },
  "svc.build.start.log": { vi: "Dựng service {name}…", en: "Building service {name}…" },
  "svc.modify.start": {
    vi: 'Đang sửa service "{name}" (bản đang chạy giữ nguyên tới khi bản mới chạy thử được)…',
    en: 'Updating service "{name}" (the running version stays until the new one passes a trial run)…',
  },
  "svc.build.start": {
    vi: 'Đang dựng service "{name}" (viết code + build container, vài phút)…',
    en: 'Building service "{name}" (writing code + building the container, a few minutes)…',
  },
  "svc.noRuntime": {
    vi: "Chưa chạy được service: máy chưa có container runtime (rootless podman).",
    en: "Can't run services yet: this machine has no container runtime (rootless podman).",
  },
  "svc.noSource": {
    vi: 'Không lấy được source của service "{id}" nên chưa sửa được.',
    en: "Couldn't get the source of service \"{id}\", so it can't be changed yet.",
  },
  "svc.modify.failed": {
    vi: 'Sửa service "{name}" chưa được: {error} — bản cũ vẫn chạy như trước.',
    en: 'Couldn\'t update service "{name}": {error} — the old version keeps running as before.',
  },
  "svc.build.failed": { vi: 'Dựng service "{name}" chưa được: {error}', en: 'Couldn\'t build service "{name}": {error}' },
  "svc.newVersion.failed": {
    vi: 'Service "{id}" bản mới chạy lỗi: {error}',
    en: 'The new version of service "{id}" failed to run: {error}',
  },
  "svc.updated.log": { vi: "Service {id} đã cập nhật (quyền không đổi)", en: "Service {id} updated (permissions unchanged)" },
  "svc.updated": {
    vi: "Đã cập nhật service (quyền không đổi nên không cần duyệt lại). {report}",
    en: "Service updated (permissions unchanged, so no new approval is needed). {report}",
  },
  "svc.awaiting": {
    vi: "Service {id} build xong — chờ bạn duyệt quyền",
    en: "Service {id} built — waiting for the owner to approve its permissions",
  },
  "svc.build.cancelled": { vi: "Service {id}: đã huỷ build", en: "Service {id}: build cancelled" },
  "err.name.invalid": { vi: "tên không hợp lệ", en: "invalid name" },
  "err.service.notCustom": { vi: "không phải service do OS dựng", en: "not a service built by the OS" },
  "err.service.neverApproved": { vi: "service chưa từng được duyệt", en: "this service has never been approved" },
  "svc.config.failed": { vi: 'Chưa đặt được cấu hình cho "{id}": {error}', en: 'Couldn\'t set the configuration for "{id}": {error}' },
  "err.service.notApproved": { vi: "không thấy service đã duyệt", en: "no approved service found" },
  "err.service.noSettings": {
    vi: "service này chưa khai báo setting nào đổi được (cần sửa service để nó đọc setting từ env)",
    en: "this service declares no changeable settings (the service must be changed to read settings from env)",
  },
  "err.service.notSetting": {
    vi: '"{key}" không phải setting của service (có: {list})',
    en: '"{key}" is not a setting of this service (available: {list})',
  },
  "err.service.isSecret": { vi: '"{key}" là secret, không đặt qua đây', en: '"{key}" is a secret and can\'t be set here' },
  "svc.config.changed": { vi: "Service {id}: đổi cấu hình {keys}", en: "Service {id}: changed configuration {keys}" },
  "svc.config.saved": {
    vi: 'Đã lưu cấu hình cho "{id}" (service đang dừng).',
    en: 'Saved the configuration for "{id}" (the service is stopped).',
  },
  "err.catalog.unknown": { vi: 'không có "{kind}" trong catalog (có: {list})', en: '"{kind}" is not in the catalog (available: {list})' },
  "svc.catalog.awaiting": {
    vi: "Chuẩn bị kho {kind} ({id}) — chờ bạn duyệt",
    en: "Preparing the {kind} store ({id}) — waiting for the owner's approval",
  },
  "svc.rejected": { vi: "Service {id}: chủ máy từ chối", en: "Service {id}: rejected by the owner" },
  "svc.approved": { vi: "Đã duyệt. {report}", en: "Approved. {report}" },
  "svc.approved.failed": { vi: 'Service "{id}" chạy lỗi sau duyệt: {error}', en: 'Service "{id}" failed to run after approval: {error}' },

  // ── vault ──
  "vault.lock.generated": {
    vi: "khoá này do máy tự sinh cho kho dữ liệu, không đổi tay được",
    en: "this key is generated by the machine for a data store and can't be changed by hand",
  },
  "vault.lock.system": { vi: "mục hệ thống, không sửa từ đây", en: "system entry, can't be edited here" },
  "vault.lock.unused": { vi: "không gì đọc khoá này — chỉ xoá được", en: "nothing reads this key — it can only be deleted" },
  "err.secret.value": { vi: "giá trị rỗng hoặc quá dài", en: "value is empty or too long" },
  "err.secret.unused": { vi: "không app, service hay connector nào dùng khoá này", en: "no app, service or connector uses this key" },
  "err.secret.new.format": {
    vi: "tên khoá bắt đầu bằng chữ cái, chỉ gồm chữ không dấu, số và . _ - (tối đa 100 ký tự)",
    en: "a key's name starts with a letter and has only letters, digits and . _ - (at most 100)",
  },
  "err.secret.new.taken": {
    vi: "khoá này đã có trong danh sách (có thể dưới một tên khác cùng nghĩa), hãy nhập ở dòng đó",
    en: "this key is on the list already (perhaps under another name for the same key): enter it on that row",
  },
  "err.secret.new.net": {
    vi: "khoá của một trang web được nhập ở dòng riêng của nó, sau khi có app xin truy cập trang đó",
    en: "the key of a site is entered on its own row, once an app asks to reach that site",
  },
  "err.secret.new.system": { vi: "tên này do hệ thống tự quản lý", en: "the OS manages this name itself" },
  "secret.saved": { vi: "Đã lưu secret {name} vào vault", en: "Saved secret {name} to the vault" },
  "err.secret.absent": { vi: "không có khoá này trong vault", en: "this key is not in the vault" },
  "err.secret.r2": { vi: "khoá của kho tệp chỉ thay được, không xoá", en: "the file store's keys can only be replaced, not deleted" },
  "err.vault.unreadable": { vi: "không đọc được vault", en: "could not read the vault" },
  "secret.deleted": { vi: "Đã xoá secret {name} khỏi vault", en: "Deleted secret {name} from the vault" },

  // ── delete / purge ──
  "delete.missed": { vi: 'Xoá hụt: không thấy app "{id}"', en: 'Delete missed: no app "{id}"' },
  "delete.done": { vi: "Xoá {id}{widgets}", en: "Deleted {id}{widgets}" },
  "trash.purged": {
    vi: '"{id}" đã bị xoá hẳn khỏi thùng rác, cùng {files} tệp riêng, dữ liệu lưu trữ và gói ngữ cảnh của nó',
    en: '"{id}" was deleted for good from the trash, with its {files} private files, its storage and its context pack',
  },
  "trash.purgedShared": {
    vi: '"{id}" đã bị xoá hẳn khỏi thùng rác; tệp và dữ liệu lưu trữ của nó dùng chung với một app khác cùng tên nên vẫn còn',
    en: '"{id}" was deleted for good from the trash; its files and storage are shared with another app of its id, and stay',
  },
  "trash.purgeFailed": {
    vi: '"{id}" chưa xoá hẳn được, vẫn nằm trong thùng rác để thử lại: {error}',
    en: '"{id}" could not be deleted for good and stays in the trash for another try: {error}',
  },
  "trash.emptied": {
    vi: "Dọn thùng rác: {apps} app đã xoá quá 30 ngày, {files} file",
    en: "Emptied the trash: {apps} app(s) deleted over 30 days ago, {files} file(s)",
  },
  "trash.filesLeft": {
    vi: "{n} app đã xoá quá 60 ngày được bỏ khỏi thùng rác, nhưng kho file không cho xoá file của chúng. File còn sót trong kho, không app nào đọc được.",
    en: "{n} app(s) deleted over 60 days ago left the trash, but the file store did not let their files be removed. The files stay in the store; no app can read them.",
  },
  "purge.filesLeft": {
    vi: "Kho file không cho xoá hết ({error}). Còn file sót lại; chạy lại thao tác xoá sạch để xoá nốt.",
    en: "The file store did not let everything be removed ({error}). Some files are left; run the wipe again to remove them.",
  },
  "delete.widgets": { vi: " · gỡ {n} widget", en: " · removed {n} widget(s)" },
  "delete.orphan.item": { vi: '{count} mục "{type}"', en: '{count} "{type}" item(s)' },
  "delete.orphans": {
    vi: 'Đã xoá "{id}". Còn dữ liệu MỒ CÔI (không app nào đọc): {list}. Muốn mình XOÁ (nói "xoá data <type>"), CHUYỂN sang app khác, hay GIỮ lại?',
    en: 'Deleted "{id}". ORPHANED data remains (no app reads it): {list}. Should I DELETE it (say "delete data <type>"), MOVE it to another app, or KEEP it?',
  },
  "purge.done": {
    vi: "Purge: xoá {apps} app + toàn bộ dữ liệu, dựng lại board",
    en: "Purge: deleted {apps} app(s) + all data, rebuilt the board",
  },

  // ── research ──
  "research.limit": {
    vi: "Hôm nay tra cứu hơi nhiều rồi — chạm trần research trong ngày. Thử lại sau nha.",
    en: "I've looked a lot up today — hit the daily research limit. Try again later.",
  },
  "research.start": { vi: "Tra cứu: {query}", en: "Research: {query}" },
  "research.done": { vi: "Tra cứu xong: {query}", en: "Research done: {query}" },
  "research.failed": { vi: "Tra cứu lỗi: {error}", en: "Research failed: {error}" },

  // ── context pack / self-heal ──
  "err.appId.missing": { vi: "thiếu app_id", en: "missing app_id" },
  "context.approved": { vi: "Context cho {name}: đã duyệt ({n} ký tự)", en: "Context for {name}: approved ({n} characters)" },
  "context.removed": { vi: "Context cho {name}: đã xoá", en: "Context for {name}: removed" },
  "heal.start": { vi: "Tự sửa {app} (lỗi lúc chạy)", en: "Self-repairing {app} (runtime error)" },
  "heal.noAgent": {
    vi: "{app}: báo lỗi lúc chạy, nhưng OS đang chạy không có agent dựng app nên không tự sửa",
    en: "{app}: reported a runtime error, but the OS is running without a build agent, so nothing was repaired",
  },
  "heal.done": { vi: "{app}: đã sửa xong", en: "{app}: repaired" },
  "heal.escalated": { vi: "{app}: sửa mãi không được, cần bạn xem", en: "{app}: couldn't repair it, needs the owner" },
  "pair.first": { vi: "Đã ghép thiết bị đầu tiên", en: "The first device was paired" },
  "pair.added": { vi: "Đã ghép thêm thiết bị: {label}", en: "Another device was paired: {label}" },
  "pair.removed": { vi: "Đã gỡ một thiết bị", en: "A device was removed" },
  "pair.ask.title": { vi: "Thiết bị mới muốn ghép: {label}", en: "A new device wants to pair: {label}" },
  "pair.ask.body": {
    vi: "Mở OS trên một thiết bị đã ghép để hiện mã (Cài đặt → Thiết bị), rồi nhập mã trên thiết bị mới. Không phải bạn thì bỏ qua.",
    en: "Open the OS on a device that is already paired to show the code (Settings → Devices), then enter it on the new device. If this was not you, ignore it.",
  },
  "research.crashed": {
    vi: "Mình không tra được lúc này (lỗi phía hệ thống, không phải do câu hỏi). Bạn thử hỏi lại sau nhé.",
    en: "I could not look that up right now (a problem on the system's side, not with the question). Please ask again in a moment.",
  },
  "flow.flaky": {
    vi: "{name}: flow lỗi một lần rồi chạy lại thì qua — {detail}",
    en: "{name}: a flow failed once, then passed when run again — {detail}",
  },
  "flow.unchecked": {
    vi: "{name}: chưa chạy xong bước kiểm thao tác ({error}) — app đã cài nhưng chưa được kiểm phần bấm/nhập.",
    en: "{name}: the interaction check did not finish ({error}) — the app is installed but its buttons and inputs were not checked.",
  },
  "data.edit.fileUnreadable": {
    vi: "không đọc được nội dung file “{name}” nên chưa sửa gì",
    en: "the content of “{name}” could not be read, so nothing was changed",
  },
  "skin.caveat.unchecked": {
    vi: " Lưu ý: mình chưa xem lại được bằng ảnh chụp, nên bạn xem kỹ bản xem thử trước khi duyệt.",
    en: " Note: I could not check it from a screenshot, so look at the preview carefully before approving.",
  },
};
