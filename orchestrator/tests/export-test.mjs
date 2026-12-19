// Tests for the export engine. The real chrome render is exercised once (if available); the
// orchestration (file entity + 1-page gate) uses a mock render so it's deterministic.
// Run: node orchestrator/tests/export-test.mjs
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { openDb } from "../storage/db.mjs";
import { makeEntities, ALL_GRANTS } from "../storage/entities.mjs";
import { exportHtmlAsFile, renderHtmlToPdf, exportEntityPdf, authorHtmlWithClaude } from "../storage/export.mjs";
import { sandboxReady } from "../build/sandbox.mjs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};

const dbPath = join(tmpdir(), `pai-export-${process.pid}.db`);
const db = openDb(dbPath);
const E = makeEntities(db._db);
const store = new Map();
const put = async (_cfg, key, bytes) => {
  store.set(key, Buffer.from(bytes));
  return { ok: true };
};
const ulid = () => E.ulid();

try {
  E.seedCoreTypes();

  // Orchestration with a MOCK render (1 page) → file entity created, blob stored.
  const mock1 = async () => ({ ok: true, bytes: Buffer.from("%PDF-1.4 fake"), pages: 1 });
  const a = await exportHtmlAsFile({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    html: "<h1>hi</h1>",
    name: "cv",
    onePage: true,
    render: mock1,
  });
  check("export → file entity", a.ok && a.file_id && a.name === "cv.pdf", a.error || "");
  check("blob stored in R2", store.has(`uploads/${a.file_id}`));
  const ent = E.get({ id: a.file_id, grants: ALL_GRANTS }).entity;
  check("file entity has pdf metadata", ent?.type === "file" && ent.data.mime === "application/pdf" && ent.data.size > 0);

  // 1-page gate: a 2-page render is rejected when onePage.
  const mock2 = async () => ({ ok: true, bytes: Buffer.from("%PDF"), pages: 2 });
  const b = await exportHtmlAsFile({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    html: "<h1>long</h1>",
    onePage: true,
    render: mock2,
  });
  check("1-page gate rejects 2 pages", !b.ok && /exactly 1|1 page/.test(b.error), b.error);
  const b2 = await exportHtmlAsFile({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    html: "<h1>long</h1>",
    onePage: false,
    render: mock2,
  });
  check("without gate, 2 pages allowed", b2.ok, b2.error || "");

  // render failure propagates.
  const bad = await exportHtmlAsFile({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    html: "x",
    render: async () => ({ ok: false, error: "boom" }),
  });
  check("render failure propagates", !bad.ok && /boom/.test(bad.error));

  // REAL chrome render (if available) — produces a real 1-page PDF.
  if (sandboxReady()) {
    const r = await renderHtmlToPdf(
      '<!doctype html><meta charset="utf-8"><style>body{font-family:system-ui}</style><h1>An — Backend Engineer</h1><p>Node · Rust · Postgres</p>',
    );
    check("real chrome render → PDF bytes", r.ok && r.bytes?.length > 500 && r.bytes.slice(0, 4).toString() === "%PDF", r.error || "");
    check("real render page count = 1", r.ok && r.pages === 1, String(r.pages));
  } else {
    check("real render skipped (no bwrap)", true);
  }

  // authorHtmlWithClaude (mock run): valid HTML extracted; garbage rejected.
  const htmlRun = async () => "blah <!doctype html><html><body><h1>CV</h1></body></html> trailing";
  const ah = await authorHtmlWithClaude({ data: { name: "An" }, run: htmlRun });
  check(
    "authorHtml extracts the HTML block",
    ah.ok && /<h1>CV<\/h1>/.test(ah.html) && /^<!doctype/i.test(ah.html),
    JSON.stringify(ah).slice(0, 80),
  );
  const ahBad = await authorHtmlWithClaude({ data: {}, run: async () => "sorry I cannot" });
  check("authorHtml rejects non-HTML", !ahBad.ok);

  // exportEntityPdf: edit-reflecting render from a `resume` entity (mock author HTML + mock render).
  E.commit({
    actor: "owner",
    grants: ALL_GRANTS,
    ops: [{ kind: "create", type: "resume", data: { name: "An", title: "Backend Engineer" } }],
  });
  const mockAuthor = async ({ data }) => ({
    ok: true,
    html: `<!doctype html><html><body><h1>${data.name}</h1><p>${data.title}</p></body></html>`,
  });
  const ep = await exportEntityPdf({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    type: "resume",
    author: mockAuthor,
    render: mock1,
    onePage: true,
  });
  check("exportEntityPdf → pdf file from entity", ep.ok && ep.file_id && ep.name === "resume.pdf", ep.error || "");
  const epMiss = await exportEntityPdf({
    entities: E,
    grants: ALL_GRANTS,
    cfg: null,
    put,
    ulid,
    type: "nonexistent",
    author: mockAuthor,
    render: mock1,
  });
  check("exportEntityPdf missing type rejected", !epMiss.ok && /not found|no data found/.test(epMiss.error));

  // End-to-end with REAL chrome render (entity → mock HTML → real PDF), if available.
  if (sandboxReady()) {
    const epReal = await exportEntityPdf({
      entities: E,
      grants: ALL_GRANTS,
      cfg: null,
      put,
      ulid,
      type: "resume",
      author: mockAuthor,
      onePage: true,
    });
    check(
      "exportEntityPdf real render → 1-page PDF file",
      epReal.ok && epReal.pages === 1 && store.has(`uploads/${epReal.file_id}`),
      epReal.error || "",
    );
  } else {
    check("exportEntityPdf real render skipped (no bwrap)", true);
  }
} catch (e) {
  check("exception", false, String(e).split("\n")[0]);
} finally {
  db._db.close();
  rmSync(dbPath, { force: true });
  rmSync(dbPath + "-wal", { force: true });
  rmSync(dbPath + "-shm", { force: true });
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
