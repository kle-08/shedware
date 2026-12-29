// Deterministic tests for the master's plan validation (no model call). Guards the
// boundary: only whitelisted tools, app ids resolved/dropped, malformed dropped.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { readFileSync } from "node:fs";
import { validatePlan, promptFor, failureReply } from "../master/master.mjs";
import { isRepeatedAsk, REPEAT_WINDOW_MS } from "../master/turn.ts";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

const apps = [
  { id: "ghi-chu", name: "Ghi chú" },
  { id: "game-mario", name: "Mario" },
];

// Unknown tool is dropped.
check(
  "unknown tool dropped",
  validatePlan({ reply: "x", actions: [{ tool: "format_disk", app_id: "ghi-chu" }] }, { apps, openApp: null }).actions.length === 0,
);

// create_app needs text.
check(
  "create_app with text kept",
  validatePlan({ actions: [{ tool: "create_app", text: "app đếm tiền" }] }, { apps, openApp: null }).actions.length === 1,
);
check("create_app without text dropped", validatePlan({ actions: [{ tool: "create_app" }] }, { apps, openApp: null }).actions.length === 0);

// modify_app resolves ids.
check(
  "modify_app known id kept",
  validatePlan({ actions: [{ tool: "modify_app", app_id: "ghi-chu", text: "thêm nút xoá" }] }, { apps, openApp: null }).actions[0]
    ?.app_id === "ghi-chu",
);
// AUDIT.md B16: this used to fall back to the open app, so a wrong id changed whatever was open.
check(
  "modify_app with an unknown id is dropped, not aimed at the open app",
  validatePlan({ actions: [{ tool: "modify_app", app_id: "khong-co", text: "to hơn" }] }, { apps, openApp: "game-mario" }).actions
    .length === 0,
);
check(
  "modify_app with no id means the open app",
  validatePlan({ actions: [{ tool: "modify_app", text: "to hơn" }] }, { apps, openApp: "game-mario" }).actions[0]?.app_id === "game-mario",
);
check(
  "modify_app unknown id + no open app dropped",
  validatePlan({ actions: [{ tool: "modify_app", app_id: "khong-co", text: "to hơn" }] }, { apps, openApp: null }).actions.length === 0,
);
check(
  "modify_app targets the open app even if not in the DB list (device is authoritative)",
  validatePlan({ actions: [{ tool: "modify_app", app_id: "game-xyz", text: "sửa" }] }, { apps, openApp: "game-xyz" }).actions[0]?.app_id ===
    "game-xyz",
);

// open_app must be known.
check(
  "open_app unknown dropped",
  validatePlan({ actions: [{ tool: "open_app", app_id: "khong-co" }] }, { apps, openApp: null }).actions.length === 0,
);
check(
  "open_app known kept",
  validatePlan({ actions: [{ tool: "open_app", app_id: "game-mario" }] }, { apps, openApp: null }).actions[0]?.tool === "open_app",
);

// rename_app needs app_id + name.
check(
  "rename_app with name kept",
  validatePlan({ actions: [{ tool: "rename_app", app_id: "ghi-chu", name: "Sổ tay" }] }, { apps, openApp: null }).actions[0]?.name ===
    "Sổ tay",
);
check(
  "rename_app without name dropped",
  validatePlan({ actions: [{ tool: "rename_app", app_id: "ghi-chu" }] }, { apps, openApp: null }).actions.length === 0,
);

// delete_app: known id kept; unknown + no open dropped; open app (not in DB) trusted.
check(
  "delete_app known id kept",
  validatePlan({ actions: [{ tool: "delete_app", app_id: "ghi-chu" }] }, { apps, openApp: null }).actions[0]?.app_id === "ghi-chu",
);
check(
  "delete_app unknown id + no open dropped",
  validatePlan({ actions: [{ tool: "delete_app", app_id: "khong-co" }] }, { apps, openApp: null }).actions.length === 0,
);
check(
  "delete_app trusts the open app not in the DB",
  validatePlan({ actions: [{ tool: "delete_app", app_id: "game-xyz" }] }, { apps, openApp: "game-xyz" }).actions[0]?.app_id === "game-xyz",
);

// remember needs text.
check(
  "remember with text kept",
  validatePlan({ actions: [{ tool: "remember", text: "thích theme tối" }] }, { apps, openApp: null }).actions[0]?.tool === "remember",
);
check("remember without text dropped", validatePlan({ actions: [{ tool: "remember" }] }, { apps, openApp: null }).actions.length === 0);

// answer + reply passthrough.
const p = validatePlan({ reply: "Chào An", actions: [{ tool: "answer" }] }, { apps, openApp: null });
check("answer kept + reply passthrough", p.actions[0]?.tool === "answer" && p.reply === "Chào An");

// build_design: only a draft the OS listed; a change rides along; never a guessed id.
const designs = [
  { id: "dsg_aaa111", name: "Ghi chú", targetAppId: null },
  { id: "dsg_bbb222", name: "Mario", targetAppId: "game-mario" },
];
const bd = (action, ctx = {}) => validatePlan({ actions: [action] }, { apps, openApp: null, designs, ...ctx }).actions;
check("build_design of a waiting draft kept", bd({ tool: "build_design", draft_id: "dsg_bbb222" })[0]?.draft_id === "dsg_bbb222");
check(
  "build_design carries the owner's change",
  bd({ tool: "build_design", draft_id: "dsg_aaa111", text: " bỏ nút chia sẻ " })[0]?.text === "bỏ nút chia sẻ",
);
check("build_design with no change has no text", !("text" in bd({ tool: "build_design", draft_id: "dsg_aaa111" })[0]));
check(
  "build_design unknown id falls back to the open preview",
  bd({ tool: "build_design", draft_id: "dsg_zzz" }, { designOpen: "dsg_aaa111" })[0]?.draft_id === "dsg_aaa111",
);
check(
  "build_design of the open preview kept even when not in the waiting list",
  bd({ tool: "build_design", draft_id: "dsg_ccc333" }, { designOpen: "dsg_ccc333" })[0]?.draft_id === "dsg_ccc333",
);
check("build_design unknown id + nothing open dropped", bd({ tool: "build_design", draft_id: "dsg_zzz" }).length === 0);
check(
  "build_design with no drafts at all dropped",
  validatePlan({ actions: [{ tool: "build_design", draft_id: "dsg_aaa111" }] }, { apps, openApp: null }).actions.length === 0,
);
const prompt = promptFor({ apps, openApp: null, message: "ok làm đi", recent: [], designOpen: "dsg_aaa111", designs });
check(
  "prompt lists the waiting drafts",
  prompt.includes(`draft "dsg_bbb222": "Mario" (a change to app "game-mario")`) &&
    prompt.includes(`draft "dsg_aaa111": "Ghi chú" (a new app)`),
);
check(
  "prompt offers build_design and forbids create/modify for a design",
  prompt.includes(`{"tool":"build_design"`) && prompt.includes(`NEVER emit create_app/modify_app to "apply the design"`),
);

// What the master says a look can change must agree with what the look's builder is told it may change
// (the master used to refuse "change the top-bar icons" and "apps in a bottom bar" as needing a developer).
{
  const contract = readFileSync(new URL("../prompts/skin/prompts.ts", import.meta.url), "utf8");
  const can = prompt.slice(prompt.indexOf("WHAT A LOOK CAN CHANGE"), prompt.indexOf("WHAT A LOOK CANNOT CHANGE"));
  const cannot = prompt.slice(prompt.indexOf("WHAT A LOOK CANNOT CHANGE"), prompt.indexOf("- AN APP'S ICON"));
  check(
    "the look's builder may restyle the top bar and place app icons",
    contract.includes("#topbar") && contract.includes("appIconEl(app)"),
  );
  check(
    "prompt: a look can change the top bar's buttons and place a bar of app icons",
    /top bar/.test(can) && /icons on them/.test(can) && /APP\s+ICONS/.test(can),
  );
  check("prompt: the top bar's look and a dock are not in the cannot list", cannot.length > 0 && !/top.bar|dock|bottom bar/i.test(cannot));
  check(
    "prompt: nothing about a look is sent to the developer by default",
    !prompt.includes("it's part of the OS core and needs a change from the developer"),
  );
  check(
    "prompt: an app's icon is a shape, coloured by the OS",
    /AN APP'S ICON is a line drawing the app supplies; the OS draws it in its own colours/.test(prompt),
  );
}

// A model that could not be called is not "I didn't understand" (AUDIT.md B66): the owner is told which kind
// of failure it was, in the OS language, and never shown the provider's raw text.
{
  const expired =
    'master failed: provider exited 1: sult":"Failed to authenticate: OAuth session expired and could not be refreshed","type":"result"}';
  check(
    "an expired sign-in says to sign in again",
    /sign in again/i.test(failureReply(expired, "en")) && /\/login/.test(failureReply(expired, "en")),
  );
  check("…in Vietnamese on a Vietnamese OS", /đăng nhập lại/.test(failureReply(expired, "vi")));
  check("the provider's raw text is not shown", !/OAuth|uuid|provider exited/.test(failureReply(expired, "en")));
  check(
    "a timeout says to try again later",
    /did not answer in time/.test(
      failureReply("master failed: provider timeout (killed after 90s, no output — model overloaded/rate-limited?)", "en"),
    ),
  );
  check(
    "a call that timed out or went silent is 'busy' by its code, whatever its words (issue #140)",
    /busy|try again/i.test(failureReply("anything", "en", "timed_out")) && /busy|try again/i.test(failureReply("", "en", "went_silent")),
    failureReply("anything", "en", "timed_out"),
  );
  check(
    "any other failure says nothing was done",
    /nothing was done/.test(failureReply("master failed: provider exited 1: (no output)", "en")),
  );
  check(
    "none of them is the didn't-understand line",
    [expired, "provider timeout", "boom"].every((e) => !/didn't quite get that/.test(failureReply(e, "en"))),
  );
}

// A design that ran out of time is said to be too big, with what to ask for instead (AUDIT.md B68): the general
// line ("describe it in more detail") makes the next try bigger.
{
  const { MESSAGES: SERVER } = await import("../i18n/messages/server.mjs");
  const tooBig = SERVER["design.tooBig"] || {};
  check(
    "a design that timed out has its own line, in both languages",
    /one screen/.test(tooBig.en || "") && /một màn/.test(tooBig.vi || ""),
  );
  check("…and it does not ask for more detail", !/more detail/.test(tooBig.en || "") && !/rõ hơn/.test(tooBig.vi || ""));
  const dispatch = readFileSync(new URL("../master/dispatch.ts", import.meta.url), "utf8");
  check(
    "the dispatcher uses it when the designer timed out, told by the call's code (issue #140)",
    /code === "timed_out"[^\n]*\n[\s\S]{0,900}design\.tooBig/.test(dispatch),
  );
}

// The same long message twice in a row is one request (AUDIT.md B70): it became two paid builds of one app.
{
  const long = "In the game, replace every SVG drawing with pictures made by the OS, at most twelve, one style. ".repeat(2);
  const last = { text: long, at: 1000 };
  check("the same long message again shortly after is a repeat", isRepeatedAsk(last, long, 1000 + 30000));
  check("…not once two minutes have passed", !isRepeatedAsk(last, long, 1000 + REPEAT_WINDOW_MS));
  check("a short message may be said twice", !isRepeatedAsk({ text: "ok", at: 1000 }, "ok", 2000));
  check("another long message is not a repeat", !isRepeatedAsk(last, long + " And add a boss.", 2000));
  check("the first message is never a repeat", !isRepeatedAsk(null, long, 2000));
}

// Non-array actions / garbage never throws.
check("garbage actions → empty", validatePlan({ actions: "nope" }, { apps, openApp: null }).actions.length === 0);
check("null plan → empty", validatePlan(null, { apps, openApp: null }).actions.length === 0);

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
