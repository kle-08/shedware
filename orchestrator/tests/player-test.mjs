// Tests for the `player` capability (docs/design/player.md) through the PLAYTEST harness. Like playtest-test.mjs
// we use plain-JS fixtures that honour the jco instantiate() contract — the worker import()s app.js and
// calls instantiate(getCoreModule, imports) → {init,onEvent}. Here the fixture is a MEDIA-PLAYER app: it
// declares [capabilities.player], emits a player-slot node {t:"video",a:{player:"main"}}, calls
// player::play(key), and re-renders its scrubber + saves the true position from on_event {source:"player"}.
// The harness MOCKS the media element (no DOM headless): play() synthesizes loadedmetadata + timeupdate(s)
// + ended, so the player flow is deterministically verifiable — mirrors how net/ai/files/bucket are mocked.
// Run: node orchestrator/tests/player-test.mjs   (needs node 22)
import "./test-env.mjs"; // FIRST: throwaway folders + the write guard
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPlaytest } from "../runtime/playtest.mjs";
import { parseManifestCaps, allowedImports, gainedSensitive } from "../runtime/capabilities.mjs";

const root = mkdtempSync(join(tmpdir(), "pai-player-"));
const results = [];
const check = (n, c, x = "") => {
  results.push(!!c);
  console.log(`${c ? "ok  " : "FAIL"}  ${n}${x ? "  — " + x : ""}`);
};
const web = (id, src) => {
  const dir = join(root, id, "web");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.js"), src);
  return dir;
};

// ── fixture: a media player app ─────────────────────────────────────────────
// State machine: idle → (click Play) play(key) → loadedmetadata/timeupdate update the scrubber + save
// the true position → ended advances to the next track. It renders a player-slot node (the cap-managed
// element) + its OWN controls; it does NOT use <video controls> or a fake counter.
const PLAYER = `export function instantiate(g, imports){
  const P = imports["pai:os/player"];
  const tracks = ["audio/a.m4a","audio/b.m4a"];
  let idx=0, pos=0, dur=0, paused=true, status="idle";
  const fmt=(s)=>{s=Math.floor(s||0);const m=Math.floor(s/60),ss=s%60;return (m<10?"0":"")+m+":"+(ss<10?"0":"")+ss;};
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"video",a:{player:"main"},s:"display:none"},
    {t:"div",c:"status",txt:status},
    {t:"div",c:"now",txt:"track "+tracks[idx]},
    {t:"div",c:"time",txt:fmt(pos)+" / "+fmt(dur)},
    {t:"button",c:"play-btn",x:{click:"play"},txt:"Play"},
    {t:"button",c:"pause-btn",x:{click:"pause"},txt:"Pause"},
    {t:"button",c:"seek-btn",x:{click:"seek"},txt:"Seek"}
  ]}}));
  const start=()=>{ status="playing"; const r=P.play(tracks[idx]); if(r&&r.tag==="err"){status="error:"+r.val;} render(); };
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view"){
      if (e.action==="play") start();
      else if (e.action==="pause"){ P.pause(); }
      else if (e.action==="seek"){ P.seek(30); }
    } else if (e.source==="player"){
      if (e.event==="loadedmetadata"){ dur=e.duration||0; }
      else if (e.event==="timeupdate"){ pos=e.position||0; dur=e.duration||dur; paused=!!e.paused;
        // Persist the REAL position (not a fake tick counter).
        imports["pai:os/storage"].put("pos:"+tracks[idx], new TextEncoder().encode(String(pos))); render(); }
      else if (e.event==="playing"){ status="playing"; render(); }
      else if (e.event==="paused"){ status="paused"; render(); }
      else if (e.event==="ended"){ // auto-advance to the next track (audiobook/playlist behaviour)
        if (idx < tracks.length-1){ idx++; pos=0; start(); } else { status="done"; render(); } }
      else if (e.event==="error"){ status="error:"+(e.error||"?"); render(); }
    }
  } };
}`;

// A fixture with a speed control: it sets a saved speed as it starts (before any slot is drawn), shows the
// speed each player event reports, and plays two tracks one after the other.
const RATE = `export function instantiate(g, imports){
  const P = imports["pai:os/player"];
  const tracks = ["audio/a.m4a","audio/b.m4a"];
  let idx=0, seen=[], set="";
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",ch:[
    {t:"audio",a:{player:"main"}},
    {t:"div",c:"set",txt:"set "+set},
    {t:"div",c:"seen",txt:"seen "+seen.join(",")},
    {t:"button",c:"play-btn",x:{click:"play"},txt:"Play"},
    {t:"button",c:"fast-btn",x:{click:"fast"},txt:"2x"},
    {t:"button",c:"bad-btn",x:{click:"bad"},txt:"9x"},
    {t:"button",c:"late-btn",x:{click:"late"},txt:"Late"},
    {t:"button",c:"edge-btn",x:{click:"edge"},txt:"Edge"}
  ]}}));
  const res=(r)=>(r&&r.tag==="err")?("err:"+r.val):"ok";
  return { init(){ set="init:"+res(P.setRate(1.5)); render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view"){
      if (e.action==="play"){ idx=0; seen=[]; P.play(tracks[0]); }
      else if (e.action==="fast"){ set="fast:"+res(P.setRate(2)); }
      else if (e.action==="late"){ idx=0; seen=[]; P.play(tracks[0]); P.setRate(2); }
      else if (e.action==="edge"){ let up=1; for(let i=0;i<20;i++) up+=0.1; let down=1; for(let i=0;i<10;i++) down-=0.05; set="edge:"+res(P.setRate(up))+"|"+res(P.setRate(down))+"|"+res(P.setRate(3.01)); }
      else if (e.action==="bad"){ set="bad:"+res(P.setRate(9))+"|"+res(P.setRate(0))+"|"+res(P.setRate(NaN)); }
      render();
    } else if (e.source==="player"){
      if (e.event==="playing"){ seen.push(tracks[idx].slice(6,7)+"@"+e.rate); render(); }
      else if (e.event==="ended" && idx===0){ idx=1; P.play(tracks[1]); }
    }
  } };
}`;

// A fixture that calls player::play WITHOUT ever emitting a slot node → play() must Err ("no slot").
const NOSLOT = `export function instantiate(g, imports){
  const P = imports["pai:os/player"]; let msg="idle";
  const render=()=>imports["pai:os/view"].present(JSON.stringify({style:"",root:{t:"div",c:"msg",txt:msg}}));
  return { init(){ render(); }, onEvent(j){ const e=JSON.parse(j);
    if (e.source==="view" && e.action==="go"){ const r=P.play("audio/x.m4a"); msg = (r&&r.tag==="err")?("err:"+r.val):"ok"; render(); }
  } };
}`;

try {
  const caps = { player: true, storage: "own" };
  const app = web("player", PLAYER);

  // ── A: the whole thesis — play() drives the mocked element and the app sees real playback events ──
  let r = await runPlaytest({
    webDir: app,
    caps,
    script: [
      { act: "play" },
      { expectText: "01:40 / 01:40" }, // mock default duration 100s; last timeupdate reaches the end
    ],
  });
  check(
    "A: play() → app receives timeupdate, scrubber shows real position/duration",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => JSON.stringify(s.step) + "=" + (s.detail || ""))
      .join(" "),
  );

  // ── B: a custom duration from a player mock flows into the app's scrubber ──
  // noEnded so the sequence stops at the last timeupdate (no ended → no auto-advance overwriting state).
  r = await runPlaytest({
    webDir: app,
    caps,
    script: [
      { player: { match: "audio/a.m4a", duration: 60, timeupdates: 2, noEnded: true } },
      { act: "play" },
      { expectText: "01:00 / 01:00" },
    ],
  });
  check(
    "B: mocked duration=60 reaches the app via loadedmetadata/timeupdate",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );

  // ── C: ended auto-advances to the next track (audiobook/playlist) ──
  r = await runPlaytest({
    webDir: app,
    caps,
    script: [
      { act: "play" }, // track a → timeupdates → ended → advance to b → its timeupdates → ended → "done"
      { expectText: "audio/b.m4a" },
      { expectText: "done" },
    ],
  });
  check(
    "C: ended → app auto-advances to next track, then reaches done",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );

  // ── D: the player slot node is actually emitted (a.player registered) ──
  r = await runPlaytest({ webDir: app, caps, script: [{ expectNode: { attr: "player" } }] });
  check("D: app emits a player-slot node (a.player)", r.ok);

  // ── E: play() errors cleanly when NO slot is mounted ──
  const noslot = web("noslot", NOSLOT);
  r = await runPlaytest({ webDir: noslot, caps: { player: true }, script: [{ act: "go" }, { expectText: "no player slot mounted" }] });
  check(
    "E: play() with no slot → Err returned synchronously to the app",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );

  // ── F: a mocked media error surfaces to the app via on_event error ──
  r = await runPlaytest({
    webDir: app,
    caps,
    script: [{ player: { match: "audio/a.m4a", error: "decode failed" } }, { act: "play" }, { expectText: "error:decode failed" }],
  });
  check(
    "F: mocked player error → app sees on_event {event:error}",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );

  // ── I: the playback speed — set before a slot is drawn, kept across tracks, refused outside the range ──
  const rate = web("rate", RATE);
  r = await runPlaytest({
    webDir: rate,
    caps: { player: true },
    script: [{ expectText: "set init:ok" }, { act: "play" }, { expectText: "seen a@1.5,b@1.5" }],
  });
  check(
    "I: set-rate needs no slot, and both tracks report the speed",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );
  r = await runPlaytest({
    webDir: rate,
    caps: { player: true },
    script: [{ act: "fast" }, { expectText: "set fast:ok" }, { act: "play" }, { expectText: "seen a@2,b@2" }],
  });
  check(
    "I: a speed set later replaces the first one",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );
  const refused = "err:rate must be between 0.5 and 3";
  r = await runPlaytest({
    webDir: rate,
    caps: { player: true },
    script: [
      { act: "bad" },
      { expectText: `set bad:${refused}|${refused}|${refused}` },
      { act: "play" },
      { expectText: "seen a@1.5,b@1.5" },
    ],
  });
  check(
    "I: a speed outside 0.5 to 3 is refused and changes nothing",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );
  r = await runPlaytest({ webDir: rate, caps: { player: true }, script: [{ act: "late" }, { expectText: "seen a@2,b@2" }] });
  check(
    "I: a speed set right after play() is the one the events of that play report",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );
  r = await runPlaytest({ webDir: rate, caps: { player: true }, script: [{ act: "edge" }, { expectText: `set edge:ok|ok|${refused}` }] });
  check(
    "I: a speed stepped to the ends of the range by 0.1 and 0.05 is accepted",
    r.ok,
    r.steps
      .filter((s) => !s.pass)
      .map((s) => s.detail || "")
      .join(" "),
  );

  // ── G: no real effects + determinism — same script ⇒ byte-identical trace ──
  const scriptG = [{ act: "play" }, { expectText: "01:40 / 01:40" }];
  const g1 = await runPlaytest({ webDir: app, caps, script: scriptG });
  const g2 = await runPlaytest({ webDir: app, caps, script: scriptG });
  check("G: player traces are byte-identical across runs (virtual clock)", JSON.stringify(g1.trace) === JSON.stringify(g2.trace));

  // ── H: capabilities wiring — parse + import gating + NOT sensitive ──
  const parsed = parseManifestCaps(`[capabilities.player]\n`);
  check("H: [capabilities.player] → player=true", parsed.player === true);
  check("H: no [capabilities.player] → no player cap", parseManifestCaps(`[capabilities.net]\nhosts=["x.com"]\n`).player === undefined);
  check("H: player import allowed only when declared", allowedImports({ player: true }).has("pai:os/player@0.1.0"));
  check("H: player import rejected without declaration", !allowedImports({}).has("pai:os/player@0.1.0"));
  check("H: player is NOT sensitive (no owner-sign on gain)", gainedSensitive({}, { player: true }) === false);
  // (Import denial for an ungranted cap is enforced natively by jco at WASM instantiate — not reproducible
  //  with a JS fixture, which has no import check — so it's proven via allowedImports above, like bucket-test.)
} catch (e) {
  check(
    "exception",
    false,
    String((e && e.stack) || e)
      .split("\n")
      .slice(0, 3)
      .join(" | "),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
