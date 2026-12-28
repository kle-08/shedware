// Strings builder.mjs shows the owner: the default app name, build-card phases, errors of the build-agent
// run, and the notification text of the deterministic mock builder. English is the source text;
// Vietnamese is a translation of it.
export const MESSAGES = {
  "app.newName": { vi: "App mới", en: "New app" },
  "mock.itemAdded": { vi: "Đã thêm món", en: "Item added" },
  "mock.entryAdded": { vi: "Đã thêm mục", en: "Entry added" },
  "mock.listUpdated": { vi: "Danh sách đã cập nhật", en: "The list was updated" },
  "agent.noSandbox": {
    vi: "bwrap (OS sandbox) không khả dụng — từ chối chạy build agent không được nhốt. Cài 'bubblewrap' trên VM.",
    en: "bwrap (the OS sandbox) is unavailable — refusing to run a build agent that is not confined. Install 'bubblewrap' on the VM.",
  },
  "agent.incomplete": { vi: "builder không hoàn tất: {reason}", en: "the builder did not finish: {reason}" },
  "agent.notInstalled": {
    vi: "chưa cài {name}, chương trình viết app cho hãng model đang chọn (xem docs/models.md)",
    en: "{name} is not installed; it writes the apps with the model provider that is chosen (see docs/models.md)",
  },
  "agent.abnormalExit": { vi: "thoát bất thường (mã {code})", en: "exited abnormally (code {code})" },
  "agent.stopped.hard": {
    vi: "builder bị dừng vì hết thời gian cho một lượt chạy ({minutes} phút)",
    en: "the builder was stopped: the time one run may take was up ({minutes} minutes)",
  },
  "agent.stopped.idle": {
    vi: "builder bị dừng vì không in ra gì trong {minutes} phút",
    en: "the builder was stopped: it printed nothing for {minutes} minutes",
  },
  "phase.continue": {
    vi: "builder bị dừng giữa chừng — làm tiếp từ chỗ dở",
    en: "the builder was stopped part-way — continuing from where it was",
  },
  "phase.resume": {
    vi: "tiếp tục phiên trước (agent đã biết app)",
    en: "continuing the previous session (the agent already knows the app)",
  },
  "phase.resumeFailed": {
    vi: "không tiếp tục được phiên trước — chạy agent mới",
    en: "couldn't continue the previous session — starting a fresh agent",
  },
};
