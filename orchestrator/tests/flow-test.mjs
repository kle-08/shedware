// Flow tests: the DECISION logic that drives the server/pipeline — the layer where the real bugs
// lived (improve/modify text handling, modify-skips-vision-review, edit-vs-rewrite detection).
// Pure + deterministic (no model, no build, no toolchain). Run: node orchestrator/tests/flow-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { improveAsk, shouldVisionReview } from "../server.mjs";
import { looksRewritten } from "../build/pipeline.mjs";
import { fixOutcomeText } from "../build/decisions.ts";
import { readFileSync } from "node:fs";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
};

// ── improveAsk: never drop the user's words in favour of the generic fallback ──
check("improveAsk: action text wins", improveAsk("xoá cột giá", "nền chat quá to", "GENERIC") === "xoá cột giá");
check(
  "improveAsk: no action text → USER MESSAGE (the fix), not generic",
  improveAsk(undefined, "input xóa không được", "GENERIC") === "input xóa không được",
);
check("improveAsk: empty action + empty user → generic", improveAsk("", "   ", "GENERIC") === "GENERIC");
check("improveAsk: whitespace action falls through to user msg", improveAsk("   ", "sửa màu nền", "GENERIC") === "sửa màu nền");

// ── shouldVisionReview: run the vision critic/auto-fix only on a fresh create with an agent ──
check("vision review: fresh create + agent → YES", shouldVisionReview({ isModify: false }, true) === true);
check("vision review: MODIFY + agent → NO (the fix)", shouldVisionReview({ isModify: true }, true) === false);
check("vision review: create + no agent (mock) → NO", shouldVisionReview({ isModify: false }, false) === false);
check("vision review: undefined spec → NO (safe)", shouldVisionReview(undefined, true) === false);

// ── What the design reviewer is asked, and what the builder is told with its notes: the app keeps the OS's
// colours (a reviewer shown the default dark palette once sent an app back to be recoloured against the
// owner's light look). ──
{
  const { reviewPrompt } = await import("../prompts/build/review.ts");
  const { designFixInstruction } = await import("../build/fix-prompts.ts");
  const theme = { bg: "#eef3fb", surface: "#ffffff", fg: "#1b1b1f", accent: "#0067C0", line: "#d0d7e2", muted: "#5b6472", light: true };
  const p = reviewPrompt({ id: "notes", name: "Notes", theme });
  check(
    "the reviewer is told the palette the app was drawn with",
    p.includes("--bg: #eef3fb") && p.includes("--accent: #0067C0") && /a LIGHT look/.test(p),
  );
  check(
    "…that using it is correct, and never to ask for another",
    /EXPECTED to take its colours from that palette/.test(p) && /NEVER ask for different colours, a palette of the app's own/.test(p),
  );
  check(
    "…and no longer that a look of the OS's own fails",
    !/does NOT pass\. \(3\)/.test(p) && !/pick a palette of its own/.test(p) && !/PREMIUM/.test(p),
  );
  check(
    "with no palette known it still says the app follows the OS's",
    /current palette\. An app on this OS is EXPECTED/.test(reviewPrompt({ id: "a", name: "A" })),
  );
  const f = designFixInstruction(["The empty state has no icon. Add one."], theme, "rust");
  check(
    "the builder gets the notes as suggestions, on the right file",
    /SUGGESTIONS/.test(f) && f.includes("The empty state has no icon") && f.includes("src/lib.rs"),
  );
  check(
    "…is told to keep every colour on the OS variables",
    f.includes("var(--accent)") &&
      /Do NOT hard-code colours, do NOT give the app a palette of its own/.test(f) &&
      /owner's current look is LIGHT/.test(f),
  );
  check(
    "…and to keep every feature",
    /Keep every feature and every flow working/.test(f) && designFixInstruction(["x"], null, "js").includes("src/app.js"),
  );
}

// ── a repair the OS started that did not land: said in words, and stored ──
{
  const tx = (k, v = {}) => `${k}|${Object.values(v).join("|")}`;
  const statusText = (st) => ({ awaiting_approval: "awaiting approval" })[st] || st;
  const said = (r) => fixOutcomeText(tx, statusText, "Weather", r);
  check(
    "failed repair: the agent changed nothing → its own sentence, no status code",
    said({ status: "no_change" }) === "fix.noChange|Weather",
  );
  check(
    "failed repair: …with the agent's reason when it left one",
    said({ status: "no_change", reason: "already does this" }) === "fix.noChange.reason|Weather|already does this",
  );
  check("failed repair: an error is passed on", said({ status: "failed", error: "diff_scope" }) === "fix.failed|Weather|diff_scope");
  check("failed repair: no error → the status in words", said({ status: "awaiting_approval" }) === "fix.failed|Weather|awaiting approval");
  // The four repair loops of the build flow (tile fit, trial run, data probe, flows) all report through it, with
  // sayDone (stored: survives a reload). The fifth — a restyle after the design review — is gone.
  const flowSrc = readFileSync(new URL("../build/flow.ts", import.meta.url), "utf8");
  check(
    "failed repair: every repair loop stores that sentence (sayDone), none pastes r2.status into chat",
    (flowSrc.match(/sayDone\(fixOutcomeText\(/g) || []).length === 4 && !/tx\("fix\.failed"/.test(flowSrc),
  );
}

// ── the outside hosts a request names, and the reference block the build gets ──
{
  const { apiHostsIn } = await import("../build/fix-prompts.ts");
  const { apiDocsBlock, agentPrompt, jsAuthoringPrompt } = await import("../prompts/build/prompts.ts");
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check(
    "api hosts: a named host is found",
    eq(apiHostsIn("Build me a flight app on Duffel (api.duffel.com), test mode"), ["api.duffel.com"]),
  );
  check(
    "api hosts: a URL gives its host, once",
    eq(apiHostsIn("use https://API.Example.org/v1 and api.example.org again"), ["api.example.org"]),
  );
  check(
    "api hosts: a mail address is a person, not a service",
    eq(
      apiHostsIn(
        "mail my report to jane.doe@acme-clinic.com, jane.doe+news@acme.com and anna.smith-jones@acme.com, through api.mailer.example",
      ),
      ["api.mailer.example"],
    ),
  );
  check(
    "api hosts: an @ in an address's path is no mail address",
    eq(
      apiHostsIn("my servers from https://discord.com/api/v10/users/@me/guilds, three from https://cdn.jsdelivr.net/npm/three@0.160/x.js"),
      ["discord.com", "cdn.jsdelivr.net"],
    ) && eq(apiHostsIn("ask https://api.x.example/v1?mail=a@b.example"), ["api.x.example"]),
  );
  check(
    "api hosts: a mail address after a colon is one; a password in an address is not",
    eq(apiHostsIn("write to mailto:jane.doe@acme.com or email:bob@acme.org, data from https://user:secret@api.keep.example/v1"), [
      "api.keep.example",
    ]),
  );
  {
    const t0 = Date.now();
    apiHostsIn("x".repeat(200_000) + "@" + "y".repeat(200_000));
    check("api hosts: a long run without spaces takes no time", Date.now() - t0 < 500, `${Date.now() - t0} ms`);
  }
  check("api hosts: file names are not hosts", eq(apiHostsIn("put the items from packing.txt and notes.md into app.js"), []));
  check("api hosts: a plain request names none", eq(apiHostsIn("make me a packing list app, grouped by category"), []));
  check("api hosts: at most three", apiHostsIn("a.example.com b.example.com c.example.com d.example.com").length === 3);
  check("api reference: nothing looked up → nothing added", apiDocsBlock("") === "" && apiDocsBlock(undefined) === "");
  const block = apiDocsBlock("POST /air/orders needs Duffel-Version: v2");
  check(
    "api reference: the text is fenced and marked as data, not instructions",
    /<api-reference>\nPOST \/air\/orders needs Duffel-Version: v2\n<\/api-reference>/.test(block) && /DATA from outside pages/.test(block),
  );
  const spec = { id: "x", title: "X", brief: "x", lang: "en", view: true, widget: false, apiDocs: "POST /air/orders" };
  check(
    "api reference: it reaches the build prompt, Rust and JS",
    [agentPrompt(spec), jsAuthoringPrompt(spec)].every((p) => p.includes("<api-reference>") && p.includes("POST /air/orders")),
  );
}

// ── looksRewritten: detect edit-vs-rewrite by CONTENT overlap, not size ──
const seed = Array.from({ length: 40 }, (_, i) => `let field_${i} = compute_value_number_${i}();`).join("\n");
const smallEdit = seed.replace("field_3 = compute_value_number_3()", "field_3 = compute_value_number_3() + 1"); // ~all lines kept
const rewrite = Array.from({ length: 40 }, (_, i) => `const totally_different_thing_${i} = make_other_stuff(${i});`).join("\n");
// The real resume case: ~62% of the ORIGINAL byte size but almost all different content.
const resumeLike = Array.from({ length: 25 }, (_, i) => `fn new_impl_${i}() { render_differently(${i}); }`).join("\n");

check("looksRewritten: small edit → NOT a rewrite", looksRewritten(seed, smallEdit) === false);
check("looksRewritten: totally different lines → rewrite", looksRewritten(seed, rewrite) === true);
check(
  "looksRewritten: 62%-size-but-different (the resume case the size-cap MISSED) → rewrite",
  looksRewritten(seed, resumeLike) === true,
  `kept-ratio catches it where size (${Math.round((resumeLike.length / seed.length) * 100)}% size) would not`,
);
check("looksRewritten: tiny seed → can't judge → false", looksRewritten("one\ntwo\nthree", "x") === false);
check("looksRewritten: identical → not a rewrite", looksRewritten(seed, seed) === false);

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
