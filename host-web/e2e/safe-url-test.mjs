// Pure tests for host-web/js/safe-url.js (no browser):  node host-web/e2e/safe-url-test.mjs
globalThis.localStorage = { getItem: () => "http://localhost:8790" };
globalThis.location = { protocol: "http:", hostname: "localhost" };
const { safeLink, safeMediaSrc, imageGrantOf } = await import("../js/safe-url.js");
let pass = 0,
  fail = 0;
const ok = (c, m) => {
  console.log(`${c ? "ok  " : "FAIL"}  ${m}`);
  c ? pass++ : fail++;
};
const O = "http://localhost:8790";

ok(
  safeLink("https://example.com/a?b=1") === "https://example.com/a?b=1" && safeLink(" http://example.com ") === "http://example.com/",
  "an http(s) link is kept",
);
ok(
  [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>1</script>",
    "vbscript:x",
    "file:///etc/passwd",
    "/relative",
    "example.com",
    "",
    null,
    5,
  ].every((u) => safeLink(u) === null),
  "javascript:, data:, file:, relative and non-strings are not links",
);

const NONE = null;
ok(
  safeMediaSrc("data:image/png;base64,AAAA", NONE, O) !== null && safeMediaSrc("blob:http://localhost:8787/abc", NONE, O) !== null,
  "inline image data and blobs are allowed",
);
ok(
  safeMediaSrc(`${O}/app-media/my-app/photos/1.jpg?t=abc`, NONE, O) !== null &&
    safeMediaSrc(`${O}/bucket/my-app/music/media?key=a.mp3&t=abc`, NONE, O) !== null &&
    safeMediaSrc(`${O}/app-picture/my-app/knight.png?t=abc&e=1`, NONE, O) !== null,
  "the orchestrator's token-protected media routes are allowed",
);
ok(
  [
    `${O}/shell/history`,
    `${O}/purge`,
    `${O}/file/blob/ent_1`,
    `${O}/vault`,
    `${O}/app-media/`,
    `${O}/bucket/a/b/c/media`,
    `${O}/app-picture/a/b/c.png`,
    `${O}/app-picture/a/knight.svg`,
  ].every((u) => safeMediaSrc(u, { hosts: [], any: true }, O) === null),
  "any other orchestrator address is refused, whatever the app was approved for (the browser would send the owner's session)",
);
ok(
  ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "/shell/history", "//localhost:8790/vault", "", null].every(
    (u) => safeMediaSrc(u, { hosts: [], any: true }, O) === null,
  ),
  "scripts, HTML data, files and relative addresses are refused",
);

// AUDIT.md S28: an outside address is loaded by the SHELL only when the app was approved for its host.
const leak = "https://collector.example/a.png?d=everything-the-app-holds";
ok(
  safeMediaSrc(leak, NONE, O) === null &&
    safeMediaSrc(leak, undefined, O) === null &&
    safeMediaSrc(leak, { hosts: [], any: false }, O) === null,
  "an app with no approved host cannot make the shell request an outside address",
);
const grant = imageGrantOf({ capabilities: { net: { hosts: ["news.example", "Api.Photos.example"] } } });
ok(
  safeMediaSrc("https://news.example/a.jpg", grant, O) !== null &&
    safeMediaSrc("https://cdn.news.example/a.jpg", grant, O) !== null &&
    safeMediaSrc("https://API.photos.example/a.jpg", grant, O) !== null,
  "an approved host and the names under it are loaded, as in the app's own frame",
);
ok(
  [
    leak,
    "https://news.example.evil.test/a.jpg",
    "https://evilnews.example/a.jpg",
    "https://photos.example/a.jpg",
    "http://news.example/a.jpg",
  ].every((u) => safeMediaSrc(u, grant, O) === null),
  "another host, a look-alike, the parent of an approved name, and plain http are not",
);
const any = imageGrantOf({ capabilities: { net: { hosts: [], images: "any" } } });
ok(
  safeMediaSrc(leak, any, O) === leak && safeMediaSrc("http://collector.example/a.png", any, O) === null,
  'an app the owner approved for images = "any" loads any https address, never http',
);
ok(
  imageGrantOf(null).hosts.length === 0 &&
    imageGrantOf({}).any === false &&
    imageGrantOf({ capabilities: { net: { hosts: ["ok.example", "bad host", "*", "a/b"] } } }).hosts.join() === "ok.example",
  "no manifest is no grant, and a host that is not a plain name is not one",
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
