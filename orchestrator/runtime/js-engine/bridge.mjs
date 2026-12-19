// The JavaScript app runtime: runs an app's own source inside a small JS engine (QuickJS, compiled to
// WebAssembly) and hands it the pai:os interfaces it was granted — nothing else.
//
// This file is the SOURCE of app-loader.js (build-loader.mjs bundles it with the engine's glue; run it after
// any change here — a test fails while the two differ). A packaged
// app is that loader with the app's source in place of the marker below, plus quickjs.wasm. It keeps the
// contract every runner already speaks — the shell (host-web/js/sdk.js), the schedule worker and the playtest
// worker all do:   const app = await mod.instantiate(getCoreModule, imports); app.init(); app.onEvent(json)
//
// What the app can reach: `imports` is the map of granted interfaces ("pai:os/view" → { present }, …), built
// by the host for this app's capabilities. An interface that is not in the map cannot be imported: the
// module loader below refuses it by name. Inside the engine there is no DOM, no network, no clock but
// Date, and no timers.
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import RELEASE_SYNC from "@jitl/quickjs-wasmfile-release-sync";

// package-app.ts replaces this string (quotes included) with the app's source as a JSON string.
const APP_SOURCE = "%%PAI_APP_SOURCE%%";
/** The engine's memory ceiling for one app. */
const MEMORY_LIMIT = 64 * 1024 * 1024;
/** How long one init() or onEvent() may run before the engine stops it. */
const CALL_MS = 10000;

// What runs inside the engine before the app (prelude.guest.js): build-loader.mjs puts its text here.
const PRELUDE = globalThis.__PAI_PRELUDE__;

const b2s = (u) => {
  let s = "";
  for (let i = 0; i < u.length; i += 4096) s += String.fromCharCode.apply(null, u.subarray(i, i + 4096));
  return s;
};
const s2b = (s) => {
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
};
const encode = (v) => JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? { $bytes: b2s(x) } : x));
const decode = (s) => JSON.parse(s, (k, x) => (x && typeof x === "object" && typeof x.$bytes === "string" ? s2b(x.$bytes) : x));

/** "pai:os/storage@0.1.0" (or the protocol's old name) → "storage"; null for anything else. */
const interfaceOf = (specifier) => {
  const m = /^[a-z]+:os\/([a-z-]+)(?:@[\d.]+)?$/.exec(String(specifier));
  return m ? m[1] : null;
};

/** The module the app gets for `import … from 'pai:os/<name>@0.1.0'`: one forwarding function per host function. */
const moduleFor = (name, impl) => {
  const fns = Object.keys(impl).filter((k) => typeof impl[k] === "function" && /^[A-Za-z_$][\w$]*$/.test(k));
  const lines = fns.map(
    (fn, i) => `const f${i} = (...a) => __pai_dec(__pai_call(${JSON.stringify(name)}, ${JSON.stringify(fn)}, __pai_enc(a)));`,
  );
  return `${lines.join("\n")}\nexport { ${fns.map((fn, i) => `f${i} as ${fn}`).join(", ")} };\n`;
};

const messageOf = (ctx, errorHandle) => {
  const e = ctx.dump(errorHandle);
  errorHandle.dispose();
  if (e && typeof e === "object")
    return [e.name && e.name !== "Error" ? `${e.name}: ` : "", e.message || "", e.stack ? `\n${e.stack}` : ""].join("").trim() || "error";
  return String(e);
};

// The shell finds the files an app needs by reading its app.js for getCoreModule("<name>") — the same way it
// finds a Rust app's core modules — so the name must stand here as a literal.
const engine = async (getCoreModule) =>
  newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmModule: await getCoreModule("quickjs.wasm") }));

/**
 * Start an app from its source.
 * @param {(name:string)=>Promise<WebAssembly.Module>} getCoreModule gives the compiled engine ("quickjs.wasm")
 * @param {Object} imports the granted interfaces, by "pai:os/<name>"
 * @param {string} source the app's source (an ES module exporting init and onEvent)
 * @returns {Promise<{init:()=>void, onEvent:(event:string)=>void}>}
 * @throws when the source does not load: a syntax error, an interface that was not granted, a throw at the top level
 */
export const createApp = async (getCoreModule, imports, source) => {
  const QuickJS = await engine(getCoreModule);
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(MEMORY_LIMIT);
  let deadline = Infinity;
  rt.setInterruptHandler(() => Date.now() > deadline);
  const ctx = rt.newContext();

  const granted = (name) => imports[`pai:os/${name}`];
  const host = ctx.newFunction("__pai_call", (nameH, fnH, argsH) => {
    const name = ctx.getString(nameH),
      fn = ctx.getString(fnH);
    const impl = granted(name);
    if (!impl || typeof impl[fn] !== "function") throw new Error(`pai:os/${name}.${fn} is not available to this app`);
    // undefined does not survive JSON: an omitted optional argument arrives as null.
    const args = decode(ctx.getString(argsH)).map((a) => (a === null ? undefined : a));
    const r = impl[fn](...args);
    // The hosts report a refused call as { tag: "err", val }; to the app that is an exception.
    if (r && typeof r === "object" && r.tag === "err") throw new Error(String(r.val));
    const value = r && typeof r === "object" && r.tag === "ok" ? r.val : r;
    return value === undefined || value === null ? ctx.undefined : ctx.newString(encode(value));
  });
  ctx.setProp(ctx.global, "__pai_call", host);
  host.dispose();
  ctx.unwrapResult(ctx.evalCode(PRELUDE, "prelude.js")).dispose();

  rt.setModuleLoader((specifier) => {
    const name = interfaceOf(specifier);
    const impl = name && granted(name);
    if (!impl)
      return {
        error: new Error(
          name
            ? `pai:os/${name} is not granted to this app (declare it under [capabilities])`
            : `cannot import "${specifier}": an app imports only pai:os interfaces`,
        ),
      };
    return moduleFor(name, impl);
  });

  const guarded = (run) => {
    deadline = Date.now() + CALL_MS;
    try {
      return run();
    } finally {
      deadline = Infinity;
    }
  };
  const settle = () => {
    const jobs = guarded(() => rt.executePendingJobs());
    if (jobs && jobs.error) throw new Error(messageOf(ctx, jobs.error));
  };

  const loaded = guarded(() => ctx.evalCode(source, "app.js", { type: "module" }));
  if (loaded.error) throw new Error(messageOf(ctx, loaded.error));
  const ns = loaded.value;
  settle();

  const call = (name, arg) => {
    const f = ctx.getProp(ns, name);
    try {
      if (ctx.typeof(f) !== "function") {
        if (name === "init") return; // an app may have nothing to do at start
        throw new Error(`the app does not export ${name}()`);
      }
      const args = arg === undefined ? [] : [ctx.newString(String(arg))];
      const r = guarded(() => ctx.callFunction(f, ctx.undefined, ...args));
      for (const a of args) a.dispose();
      if (r.error) throw new Error(messageOf(ctx, r.error));
      r.value.dispose();
      settle();
    } finally {
      f.dispose();
    }
  };
  return { init: () => call("init"), onEvent: (event) => call("onEvent", event) };
};

/**
 * Does the source parse? Nothing is run.
 * @param {(name:string)=>Promise<WebAssembly.Module>} getCoreModule
 * @param {string} source
 * @returns {Promise<string>} "" when it parses, else the engine's message
 */
export const compileCheck = async (getCoreModule, source) => {
  const QuickJS = await engine(getCoreModule);
  const rt = QuickJS.newRuntime();
  // Compiling a module resolves what it imports. Every import resolves to an empty module here: whether the
  // app may import it is the caller's question (package-app.ts) and, at run time, the module loader's above.
  rt.setModuleLoader(() => "");
  const ctx = rt.newContext();
  try {
    const r = ctx.evalCode(source, "app.js", { type: "module", compileOnly: true });
    if (r.error) return messageOf(ctx, r.error);
    r.value.dispose();
    return "";
  } finally {
    ctx.dispose();
    rt.dispose();
  }
};

/** The entry every runner calls: this bundle's own app. */
export const instantiate = (getCoreModule, imports) => createApp(getCoreModule, imports, APP_SOURCE);
