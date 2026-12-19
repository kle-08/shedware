// Mock HTTP for the `net` capability — active ONLY when PAI_NET_MOCK is set (the dev/test playthrough
// harness). It lets a real net app (a news reader) be exercised DETERMINISTICALLY: no vault key, no live
// third-party service, no flakiness or rate limits. server.mjs passes this as net.mjs's `fetchImpl` when
// PAI_NET_MOCK is set; the built app still calls net::get exactly as in production — only the far end is
// canned. Shapes mirror what the OS's news apps actually consume: NewsData.io JSON, RSS 2.0, article HTML.
// Returns a minimal fetch-Response (status + text()) — the two things net.mjs reads.

// A self-contained placeholder image (data URI) so the feed renders pictures with NO real image fetch.
const IMG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="220"><rect width="400" height="220" fill="#3b5bdb"/><text x="200" y="118" font-size="26" fill="#fff" text-anchor="middle">news photo</text></svg>`,
  );

// NewsData.io search response. Mixes Vietnamese + English items so the app's AI-translate path runs
// (foreign-language items get translated to the OS language before display).
const newsdata = (q) =>
  JSON.stringify({
    status: "success",
    totalResults: 4,
    results: [
      {
        article_id: "nd1",
        title: `Việt Nam và ${q}: toàn cảnh tuần này`,
        description: `Bản tin tổng hợp về ${q} tại Việt Nam.`,
        link: "https://vnexpress.net/mock/nd1",
        pubDate: "2026-12-04 08:10:00",
        image_url: IMG,
        source_id: "vnexpress",
        language: "vietnamese",
      },
      {
        article_id: "nd2",
        title: `Global markets react to ${q}`,
        description: `An English-language briefing on ${q} and its impact.`,
        link: "https://example.com/mock/nd2",
        pubDate: "2026-12-04 07:40:00",
        image_url: IMG,
        source_id: "reuters",
        language: "english",
      },
      {
        article_id: "nd3",
        title: `Phân tích: ${q} nghĩa là gì`,
        description: `Góc nhìn sâu hơn về ${q}.`,
        link: "https://tuoitre.vn/mock/nd3",
        pubDate: "2026-12-04 06:55:00",
        image_url: IMG,
        source_id: "tuoitre",
        language: "vietnamese",
      },
      {
        article_id: "nd4",
        title: `What ${q} means for you`,
        description: `A clear English explainer about ${q}.`,
        link: "https://example.com/mock/nd4",
        pubDate: "2026-12-04 06:20:00",
        image_url: IMG,
        source_id: "bbc",
        language: "english",
      },
    ],
    nextPage: null,
  });

// RSS 2.0 feed for a foreign (English) source.
const rss = (name) =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${name}</title>` +
  [1, 2, 3]
    .map(
      (i) =>
        `<item><title>${name} story ${i}: a new breakthrough</title><link>https://example.com/${name}/${i}</link>` +
        `<description>English summary ${i} from ${name} covering technology and AI.</description>` +
        `<pubDate>Thu, 04 Dec 2026 0${i}:00:00 GMT</pubDate><enclosure url="${IMG}" type="image/svg+xml"/></item>`,
    )
    .join("") +
  `</channel></rss>`;

// A full-article HTML page (what a reader fetches to show the body / feed the AI summary + translation).
const articleHtml = (host) =>
  `<html><head><title>Article</title></head><body><article>` +
  [1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<p>This is paragraph ${i} of a full article from ${host}. It has several real sentences so the body view and the AI summary/translation have genuine prose to work with, not a stub. The subject is technology and its impact on everyday life.</p>`,
    )
    .join("") +
  `</article></body></html>`;

// Open-Meteo forecast: answers with exactly the variables the app asked for (current= / hourly= / daily=),
// so a weather app or widget shows numbers in the test box instead of failing to parse an article page.
const VALUE = (name, i = 0) =>
  /code/.test(name)
    ? [1, 2, 3, 61, 80][i % 5]
    : /humidity|cloud|probability/.test(name)
      ? 62 + (i % 7) * 3
      : /wind|gust/.test(name)
        ? 9.5 + (i % 5)
        : /precipitation|rain|shower|snow/.test(name)
          ? i % 4 === 3
            ? 1.2
            : 0
          : /is_day/.test(name)
            ? 1
            : /sunrise/.test(name)
              ? "2026-12-04T05:58"
              : /sunset/.test(name)
                ? "2026-12-04T17:31"
                : /min/.test(name)
                  ? 24.1 + (i % 3)
                  : 31.4 - (i % 6) * 0.7; // temperatures and anything else numeric
const openMeteo = (u) => {
  const list = (k) =>
    (u.searchParams.get(k) || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const out = {
    latitude: Number(u.searchParams.get("latitude")) || 10.82,
    longitude: Number(u.searchParams.get("longitude")) || 106.63,
    timezone: u.searchParams.get("timezone") || "GMT",
    utc_offset_seconds: 0,
  };
  const cur = list("current");
  if (cur.length) {
    out.current_units = Object.fromEntries(cur.map((n) => [n, /temp/.test(n) ? "°C" : /humidity/.test(n) ? "%" : ""]));
    out.current = { time: "2026-12-04T09:00", interval: 900, ...Object.fromEntries(cur.map((n) => [n, VALUE(n)])) };
  }
  if (u.searchParams.get("current_weather") === "true")
    out.current_weather = {
      time: "2026-12-04T09:00",
      temperature: VALUE("temperature"),
      windspeed: VALUE("wind"),
      winddirection: 120,
      weathercode: 2,
      is_day: 1,
    };
  const hourly = list("hourly");
  if (hourly.length)
    out.hourly = {
      time: Array.from({ length: 24 }, (_, i) => `2026-12-04T${String(i).padStart(2, "0")}:00`),
      ...Object.fromEntries(hourly.map((n) => [n, Array.from({ length: 24 }, (_, i) => VALUE(n, i))])),
    };
  const daily = list("daily");
  if (daily.length)
    out.daily = {
      time: Array.from({ length: 7 }, (_, i) => `2026-12-${String(4 + i).padStart(2, "0")}`),
      ...Object.fromEntries(daily.map((n) => [n, Array.from({ length: 7 }, (_, i) => VALUE(n, i))])),
    };
  return JSON.stringify(out);
};

const RSS_HOSTS = [
  "techcrunch",
  "theverge",
  "arstechnica",
  "wired",
  "technologyreview",
  "bbci.co.uk",
  "feeds.bbci",
  "cnbc",
  "aljazeera",
  "petapixel",
  "engadget",
];

/** fetch-compatible stub: returns {status, text()} for the URL. Deterministic, offline. */
export const mockFetch = async (url) => {
  let host = "",
    qs = "",
    parsed = null;
  try {
    const u = new URL(url);
    parsed = u;
    host = u.hostname.toLowerCase();
    qs = u.searchParams.get("q") || u.searchParams.get("query") || "";
  } catch {
    /* not a URL: no fixture matches */
  }
  let body;
  if (parsed && host.endsWith("open-meteo.com") && /\/forecast/.test(parsed.pathname)) body = openMeteo(parsed);
  else if (host.includes("newsdata.io") || host.includes("gnews.io")) body = newsdata(qs || "today");
  else if (RSS_HOSTS.some((h) => host.includes(h)) || /\/(rss|feed)(\/|\.|$)/i.test(url)) body = rss(host || "feed");
  else body = articleHtml(host || "web"); // a full-article page fetch
  return { status: 200, ok: true, text: async () => body };
};
