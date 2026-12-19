// The shell presentation's shared mutable state: what used to be top-level `let` variables of app.js.
// One object, because a module cannot assign to a variable it imports but can assign to a field of an object
// it imports — which is what lets app.js be split into several files. A field that starts as
// `undefined` is given its first value by app.js when it loads.
export const S = {
  skin: undefined,
  shell: undefined,
  workspaces: [],
  zTop: 10,
  focusedId: null, // the app window on top (what "sửa cái này" refers to)
  lastReply: "",
  pendingFiles: [], // files attached to the next message (not yet uploaded)
  progressLine: null, // one chat line that build progress updates in place (not a flood)
  buildCard: null, // the rich in-progress build card (phase checklist + live timer); replaces progressLine for app builds
  pushLastError: "", // why the last "turn on" failed — kept on screen (a toast is gone in 4 seconds)
  widgetTicker: null,
  appTicker: null,
  stageWs: null, // the workspace the live #stage was drawn for
  ctxOverride: null,
  recentApps: [], // app ids, most-recent-first — orders the picker
  _reviewCap: null,
  dnd: null,
  tileMode: false,
  restoring: false,
  bgPrewarmed: false,
  _shellId: null,
  designProgressEl: null,
  designProgressSince: 0,
  designProgressIv: null,
  activity: [],
  sseOpened: false, // first SSE connect is the boot one (handled by boot); later opens are reconnects → re-sync
  notifs: [],
  notifFresh: new Set(), // ids that were unread when the box was last opened: still marked while it is open
  chatUnseen: 0, // chat messages that arrived while the page was hidden
  iconPlain: null,
  iconDotted: null,
  filesIO: null,
  _placeMayHandle: null,
  _renderedSkinId: "baseline", // what ACTUALLY rendered this boot (activeSkinId may point at a skin that failed to load) — the picker uses this
  _review: null, // { id, ov, frame } — the review open in THIS (top) shell
};
