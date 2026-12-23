// Pictures that belong to an app (files/app-pictures.ts): kept by name, served only behind an address the OS
// signed for that app and that picture. (Its app ids are its own: the test runner gives every test file the
// same registry folder, and another test keeping a picture under the same app and name made this one flaky.)
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { APP_ICON_PICTURE, createAppPictures, isPictureName, isReservedPictureName, PICTURE_BYTES_MAX } from "../files/app-pictures.ts";

const results = [];
const check = (name, cond, extra = "") => {
  results.push(!!cond);
  console.log(`${cond ? "ok  " : "FAIL"}  ${name}${cond || !extra ? "" : "  — " + extra}`);
};
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("rest of a picture")]);
let clock = 1_800_000_000_000;
const pics = createAppPictures({ mediaSecret: "test-secret", tx: (k, v) => k + JSON.stringify(v || {}), now: () => clock });
const q = (url) => new URL("http://x" + url).searchParams;
const fileOf = (url) => new URL("http://x" + url).pathname.split("/").pop();

check(
  "a name is lower-case letters, digits and dashes",
  isPictureName("knight-idle") && !isPictureName("Knight") && !isPictureName("../x") && !isPictureName("a/b") && !isPictureName(""),
);
check("a picture is kept", pics.store("shelf-one", "knight-idle", PNG).ok === true && pics.list("shelf-one").join() === "knight-idle");
check(
  "only a PNG is kept",
  pics.store("shelf-one", "text", Buffer.from("<svg onload=alert(1)>")).ok === false && pics.list("shelf-one").length === 1,
);
check(
  "a bad name or app id is refused",
  pics.store("shelf-one", "../../etc", PNG).ok === false && pics.store("../x", "a", PNG).ok === false,
);
check(
  "a picture over the size limit is refused",
  pics.store("shelf-one", "huge", Buffer.concat([PNG, Buffer.alloc(PICTURE_BYTES_MAX)])).ok === false,
);

const u = pics.handlePictureUrl({ app_id: "shelf-one", name: "knight-idle" });
check(
  "the shell gets an address with a token",
  u.ok === true && /^\/app-picture\/shelf-one\/knight-idle\.png\?v=\d+&exp=\d+&sig=[0-9a-f]{32}$/.test(u.url),
  JSON.stringify(u),
);
const served = pics.handlePicture("shelf-one", fileOf(u.url), q(u.url));
check(
  "the address serves the picture, as a PNG that may not be sniffed",
  served.status === 200 &&
    served.bytes.equals(PNG) &&
    served.headers["content-type"] === "image/png" &&
    served.headers["x-content-type-options"] === "nosniff",
);
check("a picture the app does not have gets no address", pics.handlePictureUrl({ app_id: "shelf-one", name: "dragon" }).ok === false);
check("a path instead of a name gets no address", pics.handlePictureUrl({ app_id: "shelf-one", name: "../secrets" }).ok === false);

pics.store("shelf-two", "knight-idle", PNG);
pics.store("shelf-one", "boss", PNG);
check(
  "the token of one app does not open another app's picture",
  pics.handlePicture("shelf-two", "knight-idle.png", q(u.url)).status === 403,
);
check("…nor another picture of the same app", pics.handlePicture("shelf-one", "boss.png", q(u.url)).status === 403);
check("no token, no picture", pics.handlePicture("shelf-one", "knight-idle.png", new URLSearchParams()).status === 403);
const forged = new URLSearchParams(q(u.url));
forged.set("exp", String(Number(forged.get("exp")) + 999999));
check("a changed expiry breaks the token", pics.handlePicture("shelf-one", "knight-idle.png", forged).status === 403);
clock += 25 * 3600 * 1000;
check("the address stops working after a day", pics.handlePicture("shelf-one", "knight-idle.png", q(u.url)).status === 403);

const failed = results.filter((r) => !r).length;
// An app's icon as a picture: one of its pictures, under the OS's own name, listed for the shell by app.
{
  check(
    "the icon's name is a picture name the OS keeps for itself",
    isPictureName(APP_ICON_PICTURE) && isReservedPictureName(APP_ICON_PICTURE) && !isReservedPictureName("knight"),
  );
  const before = pics.handleIconUrls().icons;
  check("an app without a picture icon is not listed", !("icon-shelf" in before), JSON.stringify(Object.keys(before)));
  pics.store("icon-shelf", "knight", PNG);
  check("…also when it has other pictures", !("icon-shelf" in pics.handleIconUrls().icons));
  pics.store("icon-shelf", APP_ICON_PICTURE, PNG);
  const url = pics.handleIconUrls().icons["icon-shelf"];
  check(
    "an app with one is listed with an address",
    typeof url === "string" && url.startsWith(`/app-picture/icon-shelf/${APP_ICON_PICTURE}.png?`),
    url,
  );
  const got = pics.handlePicture("icon-shelf", fileOf(url), q(url));
  check("…and that address serves the picture", got.status === 200 && got.bytes.equals(PNG), String(got.status));
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
