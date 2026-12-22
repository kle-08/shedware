// Sound for a graphics app. The app runs in a worker, and a worker has no audio, so the app describes the
// sounds it wants (notes: a wave, a pitch, a length) and this module, on the frame's page, plays them with
// WebAudio. It is the OS's code: graphics/host.js imports it and gives it what the worker asked for.
//
// Sounds are made from oscillators and noise. Nothing is loaded: the frame has no network and no files.
// What an app can do with it is bounded here, on the page: how many notes at once, how long, how loud.

/** The most notes one request may hold, the most that may sound at once, and the longest a note may last. */
export const MAX_NOTES = 64;
export const MAX_VOICES = 24;
export const MAX_SECONDS = 4;
/** How far ahead a note may be scheduled, in seconds: enough for a short tune in one request. */
export const MAX_AHEAD = 16;
/** The loudest the whole app can be, of full scale. */
const MASTER = 0.5;
const WAVES = ["sine", "square", "sawtooth", "triangle", "noise"];

const num = (v, min, max, fallback) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

/**
 * What an app asked to hear, as notes this module will play: unknown fields dropped, every number in range.
 * @param {unknown} input one note or a list of notes
 * @returns {{wave: string, from: number, to: number, duration: number, volume: number, at: number, attack: number, release: number, filter: number}[]}
 */
export const cleanNotes = (input) => {
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const n of list.slice(0, MAX_NOTES)) {
    if (!n || typeof n !== "object") continue;
    const glide = Array.isArray(n.freq);
    const from = num(glide ? n.freq[0] : n.freq, 20, 12000, 440);
    const duration = num(n.duration, 0.02, MAX_SECONDS, 0.2);
    out.push({
      wave: WAVES.includes(n.wave) ? n.wave : "sine",
      from,
      to: glide ? num(n.freq[1], 20, 12000, from) : from,
      duration,
      volume: num(n.volume, 0, 1, 0.5),
      at: num(n.at, 0, MAX_AHEAD, 0),
      attack: num(n.attack, 0, duration, 0.005),
      release: num(n.release, 0, 2, 0.05),
      filter: num(n.filter, 40, 12000, 0), // a low-pass cut-off for noise; 0 = none
    });
  }
  return out;
};

/**
 * The page's sound. Silent until `unlock` is called from an act of the owner (browsers start audio only then).
 * @param {() => void} [onState] called when the audio starts or stops running
 * @returns {{unlock: Function, play: (input: unknown) => number, volume: (v: number) => void, stop: Function, pause: Function, resume: Function, state: () => {state: string, played: number, sounding: number}}}
 */
export const makeSound = (onState = () => {}) => {
  /** @type {AudioContext|null} */
  let ctx = null;
  /** @type {GainNode|null} */
  let master = null;
  /** @type {AudioBuffer|null} */
  let noise = null;
  let level = 1;
  let sounding = 0;
  let played = 0;
  let held = false;

  const ensure = () => {
    if (ctx) return ctx;
    const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    ctx.onstatechange = () => onState();
    master = ctx.createGain();
    master.gain.value = MASTER * level;
    master.connect(ctx.destination);
    return ctx;
  };
  const noiseBuffer = () => {
    if (noise || !ctx) return noise;
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return noise;
  };
  const playOne = (n) => {
    if (!ctx || !master || sounding >= MAX_VOICES) return false;
    const t0 = ctx.currentTime + n.at;
    const end = t0 + n.duration;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(n.volume, t0 + n.attack);
    gain.gain.setValueAtTime(n.volume, Math.max(t0 + n.attack, end - 0.001));
    gain.gain.linearRampToValueAtTime(0, end + n.release);
    let source;
    if (n.wave === "noise") {
      source = ctx.createBufferSource();
      source.buffer = noiseBuffer();
      source.loop = true;
    } else {
      source = ctx.createOscillator();
      source.type = n.wave;
      source.frequency.setValueAtTime(n.from, t0);
      if (n.to !== n.from) source.frequency.exponentialRampToValueAtTime(n.to, end);
    }
    let tail = source;
    if (n.filter) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = n.filter;
      source.connect(lp);
      tail = lp;
    }
    tail.connect(gain);
    gain.connect(master);
    sounding++;
    source.onended = () => {
      sounding--;
      gain.disconnect();
    };
    source.start(t0);
    source.stop(end + n.release + 0.02);
    return true;
  };

  return {
    /** Call from a press or a key: starts the audio the browser held back. */
    unlock: () => {
      const c = ensure();
      if (c && c.state === "suspended" && !held) c.resume().catch(() => {});
    },
    /** @returns {number} how many notes were started */
    play: (input) => {
      if (!ctx || ctx.state !== "running") return 0; // not unlocked yet, or paused: the notes are not kept for later
      let n = 0;
      for (const note of cleanNotes(input)) if (playOne(note)) n++;
      played += n;
      return n;
    },
    volume: (v) => {
      level = num(v, 0, 1, 1);
      if (master) master.gain.value = MASTER * level;
    },
    /** Cut everything that sounds or is scheduled. */
    stop: () => {
      if (!ctx || !master) return;
      master.disconnect();
      master = ctx.createGain();
      master.gain.value = MASTER * level;
      master.connect(ctx.destination);
    },
    /** A paused app is silent: the clock of its audio stops with it. */
    pause: () => {
      held = true;
      if (ctx && ctx.state === "running") ctx.suspend().catch(() => {});
    },
    resume: () => {
      held = false;
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    },
    state: () => ({ state: ctx ? ctx.state : "none", played, sounding }),
  };
};
