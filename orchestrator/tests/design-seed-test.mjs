// Tests for designing a CHANGE to an installed app: prompt selection + the build request of an approved design.
// Run with node 22.
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { designPromptFor, designBuildText } from "../build/builder.mjs";

let pass = 0,
  fail = 0;
const check = (name, ok) => {
  if (ok) {
    pass++;
    console.log(`✓  ${name}`);
  } else {
    fail++;
    console.log(`✗  ${name}`);
  }
};
const langName = "Vietnamese";

const fresh = designPromptFor("app ghi chú", { langName });
check("new app → from-scratch prompt, no current-app file", fresh.includes("APP REQUEST: app ghi chú") && !fresh.includes("current-app"));

const seeded = designPromptFor("thêm màn chọn sách", { current: { file: "current-app.js", runtime: "js" }, langName });
check(
  "installed app → told to read its source first",
  seeded.includes(`"current-app.js" (JavaScript)`) && seeded.includes("READ IT IN FULL"),
);
check(
  "installed app → start from the current UI, add only the change",
  seeded.includes("START FROM THE CURRENT UI") && seeded.includes("ADD ONLY what the request needs"),
);
check("installed app → asks for the changed-screen list", seeded.includes(`"changed":[`));
check("installed app → carries the request", seeded.includes("THE CHANGE REQUESTED: thêm màn chọn sách"));
check("installed app → not the from-scratch design bar", !seeded.includes("Do NOT default to generic dark"));
check(
  "rust app → named as Rust",
  designPromptFor("x", { current: { file: "current-app.rs", runtime: "rust" }, langName }).includes(`"current-app.rs" (Rust)`),
);

const prior = {
  screens: [
    { id: "home", doc: {} },
    { id: "lib", doc: {} },
  ],
  transitions: {},
  flow: [],
  changed: ["lib"],
};
const edit = designPromptFor("nút to hơn", { prior, current: { file: "current-app.js", runtime: "js" }, langName });
check(
  "live edit of a draft wins over re-reading the app",
  edit.includes("refining an existing app-design MOCKUP") && !edit.includes("READ IT IN FULL"),
);
check(
  "live edit keeps the changed-screen contract",
  edit.includes(`screens ["lib"] are the new/changed ones`) && edit.includes(`"changed":[...]`),
);
check(
  "live edit of a from-scratch draft has no changed contract",
  !designPromptFor("x", { prior: { ...prior, changed: undefined }, langName }).includes("new/changed ones"),
);

const screens = [
  { id: "home", label: "Thư viện", doc: {} },
  { id: "lib", label: "Chọn sách", doc: {} },
];
const json = JSON.stringify({ screens });
const whole = designBuildText({ spec: "app mới", screens }, json);
check(
  "from-scratch design → reproduce the whole design",
  whole.startsWith("[FROM_DESIGN]") && whole.includes("MATCH the design below") && !whole.includes("CHANGE to this existing app"),
);
const part = designBuildText({ spec: "thêm màn chọn sách", basedOn: "0.1.19", changed: ["lib"], screens }, json);
check(
  "seeded design → build only the changed screens",
  part.includes("APPROVED DESIGN FOR A CHANGE") && part.includes(`ONLY these screens are new or changed — "lib" (Chọn sách).`),
);
check("seeded design → existing screens must not be rebuilt", part.includes("do NOT rebuild, restyle or rearrange"));
check("seeded design → still carries the design + marker", part.startsWith("[FROM_DESIGN]") && part.includes(json));
check(
  "seeded design with no changed list → compare and build the difference",
  designBuildText({ spec: "x", basedOn: "0.1.19", changed: [], screens }, json).includes("build only what differs"),
);

const withChange = designBuildText({ spec: "app mới", screens }, json, "bỏ nút chia sẻ");
check(
  "go-ahead with a change → the change is in the build request, before the design",
  withChange.includes("the change WINS") && withChange.indexOf("bỏ nút chia sẻ") < withChange.indexOf("DESIGN (screens"),
);
check(
  "go-ahead with a change → the design itself is still carried whole",
  withChange.startsWith("[FROM_DESIGN]") && withChange.includes(json),
);
check(
  "go-ahead with a change on a seeded design → both contracts",
  (() => {
    const t = designBuildText({ spec: "x", basedOn: "0.1.19", changed: ["lib"], screens }, json, "đổi nút thành xanh");
    return t.includes("ONLY these screens are new or changed") && t.includes("đổi nút thành xanh");
  })(),
);
check(
  "no change → no owner-change block",
  !whole.includes("OWNER'S CHANGE") && !designBuildText({ spec: "x", screens }, json, "   ").includes("OWNER'S CHANGE"),
);
const huge = JSON.stringify({ screens: [{ id: "a", doc: "x".repeat(60000) }] });
check(
  "a long design never cuts the owner's change",
  designBuildText({ spec: "x", screens }, huge, "bỏ nút chia sẻ").includes("bỏ nút chia sẻ"),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
