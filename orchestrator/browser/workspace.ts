// The folder a browser task works in (browser/agent.ts, docs/browser.md): where the browser's downloads land,
// where the agent writes its scripts and results, and where those scripts run. Three things the agent gets here,
// on top of the browser:
//
//   run        a command in its folder, in a cage with the network OFF. It can drive the assistant's browser only
//              through a socket in the folder (.pai/browser.sock: the same tools, ask_owner excepted), so a
//              script that gathers 300 pages goes through the signed-in browser without the pages' text passing
//              through the model, and code fetched from the web cannot reach the network or this machine's
//              services.
//   read_file, write_file, edit_file
//              the files of the folder, for the model. They run in the same cage as run, so a path or a link
//              leads nowhere outside it: the model has no file tool of the model CLI's own, whose cage holds a
//              copy of the owner's sign-in (a page could talk the model into reading that and opening an address
//              with it).
//   save_file  a file of the folder into the owner's files (the shared 📁), as an upload of theirs would be.
//              Only out: nothing of the owner's files comes in.
//   downloads  what the browser downloads during the task goes into downloads/ in the folder.
//
// The folders are kept for 7 days (2 GB in all at most, the oldest go first), so a later task can go on in one.
// They live in the key folder (the build cage hides it, the backup does not copy it): what a signed-in site
// gave is in them. What a task is about is kept beside its folder, where the agent cannot rewrite it.
import { createServer, type Server } from "node:http";
import { spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import {
  closeSync,
  constants,
  copyFileSync,
  openSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { paths } from "../config/paths.ts";
import { readJsonOr, writeJsonAtomic } from "../lib/json-file.ts";
import { wrapCommand } from "../build/sandbox.mjs";
import type { ToolResult } from "./page-tools.ts";

export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const KEEP_BYTES = 2 * 1024 * 1024 * 1024;
/** The most one download may be: a bigger one is cancelled. */
export const DOWNLOAD_MAX = 200 * 1024 * 1024;
/** The most a file saved into the owner's files may be (an owner's upload has the same limit). */
export const SAVE_MAX = 25 * 1024 * 1024;
/** How long one command may run, at most, and what of its output the agent is shown. */
export const RUN_MAX_MS = 15 * 60 * 1000;
const RUN_OUT = 20000;
/** The most of a file read_file and edit_file take in, the most text one answer holds, and the largest picture. */
const FILE_MAX = 4 * 1024 * 1024;
const TEXT_MAX = 50000;
const PICTURE_MAX = 3.5 * 1024 * 1024;

/** What of the orchestrator's environment a command of `run` sees: what a shell needs, nothing else. */
const RUN_ENV_NAMES = new Set(["PATH", "LANG", "LANGUAGE", "TZ", "TERM"]);

/**
 * The whole environment of a command of `run`: the path, the language and the time zone, its home and its
 * temporary folder in the task's folder. Not the model CLI's settings or sign-in (CLAUDE*, ANTHROPIC_*), nor any
 * other setting of the orchestrator's: a script could hand them to the browser, the one way out it has.
 */
export const runEnv = (dir: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && (RUN_ENV_NAMES.has(k) || k.startsWith("LC_"))) env[k] = v;
  env.HOME = dir;
  env.TMPDIR = "/tmp";
  return env;
};

export type TaskMeta = { id: string; task: string; created: number; ended?: number; status?: string; saved?: string[]; from?: string };

/** Where the task folders are (in the key folder, beside the assistant's profile). */
export const workRoot = () => paths.keyDir("browser-master", "work");
const metaFile = (id: string) => join(workRoot(), `${id}.json`);
export const isTaskId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{12}$/.test(id);

/** The tasks whose folders are still here, newest first. */
export const listTasks = (): TaskMeta[] => {
  let names: string[] = [];
  try {
    names = readdirSync(workRoot());
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json") && isTaskId(n.slice(0, -5)) && existsSync(join(workRoot(), n.slice(0, -5))))
    .map((n) => readJsonOr(join(workRoot(), n), null) as TaskMeta | null)
    .filter((m): m is TaskMeta => !!m && isTaskId(m.id))
    .sort((a, b) => (b.ended || b.created) - (a.ended || a.created));
};
export const readTask = (id: string): TaskMeta | null => (isTaskId(id) ? (readJsonOr(metaFile(id), null) as TaskMeta | null) : null);
export const writeTask = (m: TaskMeta) => {
  mkdirSync(workRoot(), { recursive: true, mode: 0o700 });
  writeJsonAtomic(metaFile(m.id), m, { mode: 0o600 });
};

/** The bytes under a folder, not following links. */
const sizeOf = (dir: string): number => {
  let total = 0;
  const walk = (p: string) => {
    let st;
    try {
      st = lstatSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const n of readdirSync(p)) walk(join(p, n));
    else total += st.size;
  };
  walk(dir);
  return total;
};

/** Remove folders older than KEEP_MS, then the oldest until all together fit in KEEP_BYTES. `keep` is never removed. */
export const pruneTasks = (keep: string[] = [], now = Date.now(), maxBytes = KEEP_BYTES) => {
  const drop = (id: string) => {
    rmSync(join(workRoot(), id), { recursive: true, force: true });
    rmSync(join(workRoot(), `${id}.dl`), { recursive: true, force: true });
    rmSync(metaFile(id), { force: true });
  };
  const all = listTasks();
  for (const m of all) if (!keep.includes(m.id) && now - (m.ended || m.created) > KEEP_MS) drop(m.id);
  const left = listTasks().reverse(); // oldest first
  let bytes = left.reduce((n, m) => n + sizeOf(join(workRoot(), m.id)), 0);
  for (const m of left) {
    if (bytes <= maxBytes) break;
    if (keep.includes(m.id)) continue;
    bytes -= sizeOf(join(workRoot(), m.id));
    drop(m.id);
  }
};

// What a script needs to drive the browser through the socket: a Node module and a Python one.
const NODE_HELPER = `// Drive the assistant's browser from a script run with the run tool (docs/browser.md).
//   import { browser } from "./.pai/browser.mjs";
//   await browser("navigate", { url: "https://example.com/chapter-1" });
//   const text = await browser("get_page_text");
// Every tool the agent has but ask_owner. A tool's error is thrown.
import http from "node:http";
const SOCK = new URL("./browser.sock", import.meta.url).pathname;
export const browser = (tool, args = {}) =>
  new Promise((ok, fail) => {
    const req = http.request({ socketPath: SOCK, path: "/call", method: "POST", headers: { "content-type": "application/json" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const r = JSON.parse(body);
          r.isError ? fail(new Error(r.text)) : ok(r.text);
        } catch (e) {
          fail(e);
        }
      });
    });
    req.on("error", fail);
    req.end(JSON.stringify({ tool, args }));
  });
`;
const PY_HELPER = `# Drive the assistant's browser from a script run with the run tool (docs/browser.md).
#   import sys; sys.path.insert(0, ".pai"); from pai_browser import browser
#   browser("navigate", url="https://example.com/chapter-1")
#   text = browser("get_page_text")
# Every tool the agent has but ask_owner. A tool's error is raised.
import http.client, json, os, socket
SOCK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "browser.sock")
class _Conn(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(SOCK)
def browser(tool, **args):
    c = _Conn("localhost", timeout=600)
    c.request("POST", "/call", json.dumps({"tool": tool, "args": args}), {"content-type": "application/json"})
    r = json.loads(c.getresponse().read())
    c.close()
    if r.get("isError"):
        raise RuntimeError(r.get("text"))
    return r.get("text", "")
`;

/**
 * Hold a folder open and write in it through the open folder, not its path: `via` is /proc/self/fd/<n>, which
 * names the folder that was opened whatever its path names afterwards. O_NOFOLLOW refuses a link in its place.
 * So a script that swaps the folder for a link between the OS's check and its write gains nothing.
 */
export const holdDir = (p: string): { via: string; close: () => void } => {
  const fd = openSync(p, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  return { via: `/proc/self/fd/${fd}`, close: () => closeSync(fd) };
};

/** A file name a browser suggested, made safe for the folder: no path, no control characters, not too long. */
export const safeName = (raw: string): string => {
  let base = basename(String(raw || "").replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .replace(/^\.+/, "")
    .trim();
  if (!base) return "download";
  // At most 120 letters and 200 bytes: a folder entry may be 255 bytes, and a Vietnamese or Chinese letter takes
  // two to four. Cut by whole letters, keeping the extension.
  const ext = extname(base).slice(0, 12);
  const fits = (t: string) => [...t].length <= 120 && Buffer.byteLength(t) <= 200;
  if (fits(base)) return base;
  let stem = [...base.slice(0, base.length - extname(base).length)];
  while (stem.length && !fits(stem.join("") + ext)) stem.pop();
  return stem.join("") + ext || "download";
};
const freeName = (dir: string, name: string) => {
  if (!existsSync(join(dir, name))) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) if (!existsSync(join(dir, `${stem} (${i})${ext}`))) return `${stem} (${i})${ext}`;
};

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".html": "text/html",
  ".htm": "text/html",
  ".json": "application/json",
  ".csv": "text/csv",
  ".xml": "application/xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".epub": "application/epub+zip",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
};
export const mimeOf = (name: string) => MIME[extname(name).toLowerCase()] || "application/octet-stream";

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: "text", text: t }], isError: true });
/** A picture's type by its first bytes (the four a model can be shown), or "". */
const pictureType = (b: Buffer) =>
  b.subarray(0, 4).toString("hex") === "89504e47"
    ? "image/png"
    : b.subarray(0, 3).toString("hex") === "ffd8ff"
      ? "image/jpeg"
      : b.subarray(0, 4).toString("latin1") === "GIF8"
        ? "image/gif"
        : b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP"
          ? "image/webp"
          : "";
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

type DownloadDriver = {
  downloads: (dir: string | null) => Promise<void>;
  onDownload: (fn: (method: string, params: any) => void) => () => void;
  cancelDownload: (guid: string) => void;
};

/**
 * One task's folder, opened for a run: its downloads, the browser socket, and the run and save_file tools.
 * `pageCall` is the page tools' call (for the socket); `save` keeps a file as the owner's (files/uploads.ts).
 */
export const openWorkspace = async ({
  id,
  driver,
  pageCall,
  save,
  onSaved = () => {},
  cage = wrapCommand,
}: {
  id: string;
  driver: DownloadDriver;
  /** `dropped`: the script that asked is gone, so a call still waiting its turn is not made. */
  pageCall: (name: string, args: any, dropped?: () => boolean) => Promise<ToolResult>;
  save: (bytes: Buffer, name: string, mime: string) => Promise<{ ok: boolean; error?: string; name?: string }>;
  onSaved?: (name: string) => void;
  cage?: typeof wrapCommand;
}) => {
  const dir = join(workRoot(), id);
  const pai = join(dir, ".pai");
  const downloads = join(dir, "downloads");
  // Where the browser writes a download while it comes: beside the folder, not in it. Scripts of `run` write in
  // the folder, so a part of it they replaced with a link would send the browser's file, or the OS's own writes,
  // wherever the link points (the browser and the orchestrator run outside the cage and follow links).
  const incoming = join(workRoot(), `${id}.dl`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { mode: 0o700 });
  const root = realpathSync(dir);
  /**
   * A folder of the task's own (.pai, downloads), made sure of before the OS writes in it: a link or a file in its
   * place is removed and the folder made again, and it must then be where it should be. Throws otherwise.
   */
  const ownDir = (p: string): string => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) rmSync(p, { force: true }); // a link or a file: the link itself goes
    if (!existsSync(p)) mkdirSync(p, { mode: 0o700 });
    if (realpathSync(p) !== join(root, basename(p))) throw new Error(`${basename(p)} is not the task's own folder`);
    return p;
  };
  /** One of the task's own folders, checked, then held open: what the OS writes goes through the open folder. */
  const holdOwn = (p: string) => holdDir(ownDir(p));
  /** Write a file of the OS's own into .pai: never through a link, at the folder or at the file. */
  const writeOwn = (name: string, data: string) => {
    const h = holdOwn(pai);
    try {
      rmSync(join(h.via, name), { force: true });
      writeFileSync(join(h.via, name), data, { mode: 0o600, flag: "wx" });
    } finally {
      h.close();
    }
    return join(pai, name);
  };
  const removeOwn = (name: string) => {
    try {
      const h = holdOwn(pai);
      try {
        rmSync(join(h.via, name), { force: true });
      } finally {
        h.close();
      }
    } catch {
      /* .pai is not the task's own any more: nothing of the OS's is removed through it */
    }
  };
  ownDir(downloads);
  writeOwn("browser.mjs", NODE_HELPER);
  writeOwn("pai_browser.py", PY_HELPER);

  // ── downloads: named by the browser's id while they come, then given their own name ──
  const notes: string[] = [];
  const coming = new Map<string, string>();
  let begun = 0; // when the last download started
  const stopListening = driver.onDownload((method, p) => {
    const guid = String(p.guid || "");
    if (!/^[A-Za-z0-9-]{8,64}$/.test(guid)) return;
    if (method === "Browser.downloadWillBegin") begun = Date.now();
    if (method === "Browser.downloadWillBegin") coming.set(guid, safeName(p.suggestedFilename || p.url || "download"));
    else if (method === "Browser.downloadProgress") {
      const name = coming.get(guid);
      if (!name) return;
      const big = Math.max(Number(p.totalBytes) || 0, Number(p.receivedBytes) || 0) > DOWNLOAD_MAX;
      if (p.state === "inProgress" && big) {
        driver.cancelDownload(guid);
        coming.delete(guid);
        rmSync(join(incoming, guid), { force: true });
        notes.push(`The download of ${JSON.stringify(name)} was cancelled: it is over ${kb(DOWNLOAD_MAX)}.`);
      } else if (p.state === "completed" && statSync(join(incoming, guid), { throwIfNoEntry: false })?.size! > DOWNLOAD_MAX) {
        // Finished before a progress event showed its size: the limit holds all the same.
        coming.delete(guid);
        rmSync(join(incoming, guid), { force: true });
        notes.push(`The download of ${JSON.stringify(name)} was removed: it is over ${kb(DOWNLOAD_MAX)}.`);
      } else if (p.state === "completed") {
        coming.delete(guid);
        // Into the folder: never through a link (the folder is checked, and the copy refuses a name that exists).
        try {
          const h = holdOwn(downloads);
          try {
            const to = freeName(h.via, name);
            copyFileSync(join(incoming, guid), join(h.via, to), constants.COPYFILE_EXCL);
            notes.push(`Downloaded downloads/${to} (${kb(statSync(join(h.via, to)).size)}).`);
          } finally {
            h.close();
          }
        } catch {
          notes.push(`A download (${JSON.stringify(name)}) finished but could not be put into downloads/.`);
        }
        rmSync(join(incoming, guid), { force: true });
      } else if (p.state === "canceled") {
        coming.delete(guid);
        notes.push(`The download of ${JSON.stringify(name)} was cancelled by the site or the browser.`);
      }
    }
  });
  let bridge: Server | null = null;
  let sock = "";
  try {
    await driver.downloads(incoming);
    // ── the socket scripts drive the browser through ──
    sock = join(ownDir(pai), "browser.sock");
    if (Buffer.byteLength(sock) < 104) await listenBridge();
  } catch (e) {
    // Half open: downloads are refused again and the listener goes, or every later download (the owner's in the
    // assistant's browser too) would land in this folder.
    stopListening();
    await driver.downloads(null).catch(() => {});
    (bridge as Server | null)?.close();
    rmSync(incoming, { recursive: true, force: true });
    throw e;
  }
  async function listenBridge() {
    bridge = createServer((req, res) => {
      const reply = (r: ToolResult) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            isError: !!r.isError,
            text: r.content
              .filter((c) => c.type === "text")
              .map((c: any) => c.text)
              .join("\n"),
            images: r.content.filter((c) => c.type === "image").map((c: any) => c.data),
          }),
        );
      };
      let gone = false;
      res.on("close", () => (gone = !res.writableEnded));
      if (req.method !== "POST" || req.url !== "/call") return reply(fail("Error: POST /call only."));
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        body += c;
        if (body.length > 1024 * 1024) req.destroy();
      });
      req.on("end", () => {
        let msg: any;
        try {
          msg = JSON.parse(body);
        } catch {
          return reply(fail("Error: the request is not JSON."));
        }
        const tool = String(msg?.tool || "");
        if (tool === "ask_owner") return reply(fail("Error: ask_owner is the agent's, not a script's."));
        pageCall(tool, msg?.args || {}, () => gone).then(reply, (e) => reply(fail(`Error: ${String(e?.message || e)}`)));
      });
    });
    // Made through the held folder too (scripts reach it by its path in the folder).
    const h = holdOwn(pai);
    try {
      rmSync(join(h.via, "browser.sock"), { force: true });
      await new Promise<void>((ok, no) => {
        bridge!.once("error", no);
        bridge!.listen(join(h.via, "browser.sock"), () => ok());
      });
    } finally {
      h.close();
    }
  }

  /** A path the agent named, inside the folder and a plain file; null otherwise. */
  const inside = (p: string): string | null => {
    try {
      const root = realpathSync(dir);
      const full = resolve(root, String(p || ""));
      const rel = relative(root, full);
      if (!rel || rel.split(sep)[0] === ".." || rel.split(sep)[0] === ".pai") return null;
      return realpathSync(full) === full ? full : null; // no link on the way
    } catch {
      return null;
    }
  };

  const running = new Set<ReturnType<typeof spawn>>();
  let halted = false;
  /** One small command in the folder's cage, its output as bytes: how the model's files are read and written. */
  const caged = (argv: string[], input?: string): Promise<{ ok: boolean; out: Buffer; err: string }> =>
    new Promise((done) => {
      const w: any = cage(argv[0], argv.slice(1), { dir, net: false } as any);
      if (!w.sandboxed)
        return done({ ok: false, out: Buffer.alloc(0), err: `the sandbox is not available here (${w.reason || "no bwrap"})` });
      const p = spawn(w.cmd, w.args, { cwd: dir, env: runEnv(dir), stdio: ["pipe", "pipe", "pipe"] });
      running.add(p);
      const chunks: Buffer[] = [];
      let err = "";
      const timer = setTimeout(() => p.kill("SIGKILL"), 30000);
      p.stdout.on("data", (d: Buffer) => chunks.push(d));
      p.stderr.setEncoding("utf8");
      p.stderr.on("data", (d) => (err = (err + d).slice(-500)));
      const end = (ok: boolean) => {
        clearTimeout(timer);
        running.delete(p);
        done({ ok, out: Buffer.concat(chunks), err: err.trim() });
      };
      p.on("error", (e) => ((err = String(e)), end(false)));
      p.on("close", (code) => end(code === 0));
      p.stdin.on("error", () => {});
      p.stdin.end(input ?? "");
    });
  const readBytes = (path: string) => caged(["head", "-c", String(FILE_MAX + 1), "--", path]);
  const writeText = (path: string, content: string) =>
    caged(["sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', "sh", path.startsWith("-") ? `./${path}` : path], content);
  const PATH_ARG = { type: "string", description: "A path in your task folder." };
  const tools = [
    {
      name: "read_file",
      description:
        "Read a file of your task folder: text (with offset, the first line, and limit, how many lines, for a long one), or a picture (PNG, JPEG, GIF, WebP) to look at. For a PDF or another kind, turn it into text or pictures with run first (pdftotext, pdftoppm). To list or search files use run (ls, grep).",
      inputSchema: {
        type: "object",
        properties: { path: PATH_ARG, offset: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1 } },
        required: ["path"],
        additionalProperties: false,
      },
    },
    {
      name: "write_file",
      description:
        "Write a text file in your task folder (a script, notes, a result). It replaces a file that is there; folders are made as needed.",
      inputSchema: {
        type: "object",
        properties: { path: PATH_ARG, content: { type: "string" } },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
    {
      name: "edit_file",
      description:
        "Replace old_text by new_text in a text file of your task folder. old_text must be there exactly once, or give all: true to replace each.",
      inputSchema: {
        type: "object",
        properties: { path: PATH_ARG, old_text: { type: "string" }, new_text: { type: "string" }, all: { type: "boolean" } },
        required: ["path", "old_text", "new_text"],
        additionalProperties: false,
      },
    },
    {
      name: "run",
      description:
        'Run a shell command in your task folder (the current directory), in a sandbox with NO network: node, python3 and the usual command-line tools are there. To drive the browser from a script, use .pai/browser.mjs (Node: import { browser } from "./.pai/browser.mjs"; await browser("navigate", {url}); await browser("get_page_text")) or .pai/pai_browser.py (Python). Returns the exit code and the end of the output. timeout in seconds, at most 900 (default 120).',
      inputSchema: {
        type: "object",
        properties: { command: { type: "string" }, timeout: { type: "integer", minimum: 1, maximum: 900 } },
        required: ["command"],
        additionalProperties: false,
      },
    },
    {
      name: "save_file",
      description:
        "Save a file of your task folder into the owner's files (the shared Files folder they see), e.g. a PDF you downloaded or the book you put together. name is the name it gets there (default: the file's own). At most 25 MB.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" }, name: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  ];

  const call = async (name: string, a: any): Promise<ToolResult> => {
    if (halted) return fail("Error: the owner stopped the task.");
    const path = String(a?.path || "");
    if (["read_file", "write_file", "edit_file"].includes(name) && (!path || path.includes("\0"))) return fail("Error: name a file.");
    if (name === "read_file" || name === "edit_file") {
      const r = await readBytes(path);
      if (!r.ok) return fail(`Error: ${r.err || "the file could not be read"}.`);
      const picture = name === "read_file" ? pictureType(r.out) : "";
      if (picture) {
        if (r.out.length > PICTURE_MAX) return fail(`Error: the picture is over ${kb(PICTURE_MAX)}: make a smaller copy with run first.`);
        return { content: [{ type: "image", data: r.out.toString("base64"), mimeType: picture }] };
      }
      if (r.out.length > FILE_MAX) return fail(`Error: the file is over ${kb(FILE_MAX)}: work on it with run (sed, head, a script).`);
      if (r.out.includes(0) || !isUtf8(r.out)) return fail("Error: that is not a text file (UTF-8). Turn it into text with run first.");
      const content = r.out.toString("utf8");
      if (name === "read_file") {
        const lines = content.split("\n");
        const from = Math.max(1, Math.round(Number(a?.offset) || 1));
        const part = lines.slice(from - 1, a?.limit ? from - 1 + Math.round(Number(a.limit)) : undefined).join("\n");
        return text(
          part.length > TEXT_MAX
            ? `${part.slice(0, TEXT_MAX)}\n… cut at ${TEXT_MAX} characters (the file has ${lines.length} lines): read on with offset and limit.`
            : part || "(empty)",
        );
      }
      const old = String(a?.old_text ?? "");
      const times = old ? content.split(old).length - 1 : 0;
      if (!times) return fail("Error: old_text is not in the file.");
      if (times > 1 && a?.all !== true) return fail(`Error: old_text is there ${times} times: give more of it, or all: true.`);
      const w = await writeText(path, content.split(old).join(String(a?.new_text ?? "")));
      return w.ok ? text(`Edited ${path} (${times} place(s)).`) : fail(`Error: ${w.err || "the file could not be written"}.`);
    }
    if (name === "write_file") {
      const w = await writeText(path, String(a?.content ?? ""));
      return w.ok ? text(`Wrote ${path}.`) : fail(`Error: ${w.err || "the file could not be written"}.`);
    }
    if (name === "run") {
      const command = String(a?.command || "").trim();
      if (!command) return fail("Error: no command.");
      const ms = Math.min(RUN_MAX_MS, Math.max(1000, (Number(a?.timeout) || 120) * 1000));
      // At a low priority, as the browser: a script that OCRs a book must not make the owner's machine stall.
      const nice = existsSync("/usr/bin/nice") ? ["/usr/bin/nice", ["-n", "10", "sh", "-c", command]] : ["sh", ["-c", command]];
      const w: any = cage(nice[0] as string, nice[1] as string[], { dir, net: false } as any);
      if (!w.sandboxed) return fail(`Error: the sandbox is not available here, so nothing was run (${w.reason || "no bwrap"}).`);
      return new Promise<ToolResult>((done) => {
        const p = spawn(w.cmd, w.args, { cwd: dir, env: runEnv(dir), stdio: ["ignore", "pipe", "pipe"] });
        running.add(p);
        let out = "";
        let timedOut = false;
        const keep = (d: any) => (out = (out + d).slice(-RUN_OUT * 4));
        p.stdout.setEncoding("utf8");
        p.stderr.setEncoding("utf8");
        p.stdout.on("data", keep);
        p.stderr.on("data", keep);
        const timer = setTimeout(() => {
          timedOut = true;
          p.kill("SIGKILL");
        }, ms);
        const end = (code: number | null, err = "") => {
          clearTimeout(timer);
          running.delete(p);
          const tail = (out + err).slice(-RUN_OUT);
          const head = timedOut ? `Stopped after ${Math.round(ms / 1000)} s.` : `Exit code ${code}.`;
          done({ content: [{ type: "text", text: `${head}\n${tail}`.trim() }], isError: timedOut || code !== 0 });
        };
        p.on("error", (e) => end(null, String(e)));
        p.on("close", (code) => end(code));
      });
    }
    if (name === "save_file") {
      const full = inside(a?.path);
      if (!full) return fail("Error: name a file inside your task folder (not a link, not in .pai).");
      // Read in the folder's cage, not here: a script could put a link in a parent folder's place after the check
      // above, and in the cage a link leads nowhere outside.
      const read = await caged(["head", "-c", String(SAVE_MAX + 1), "--", full]);
      if (!read.ok) return fail(`Error: ${read.err || "that is not a plain file"}.`);
      const bytes = read.out;
      if (bytes.length > SAVE_MAX) return fail(`Error: the file is over ${kb(SAVE_MAX)}.`);
      const fileName = safeName(String(a?.name || "") || basename(full));
      const r = await save(bytes, fileName, mimeOf(fileName));
      if (!r.ok) return fail(`Error: it was not saved (${r.error || "?"}).`);
      onSaved(fileName);
      return text(`Saved to the owner's files as ${JSON.stringify(fileName)} (${kb(bytes.length)}).`);
    }
    return fail(`Error: there is no tool ${JSON.stringify(name)}.`);
  };

  return {
    dir,
    tools,
    call,
    /** Write or remove a file of the OS's own in .pai (the MCP configuration): never through a link. */
    writeOwn,
    removeOwn,
    /** What happened to downloads since the last call, for the next tool result. */
    takeNotes: () => notes.splice(0, notes.length),
    /** Did a download start since then? */
    downloading: (since: number) => begun >= since,
    /** The owner pressed Stop, or the task is over: what runs is killed now, the socket shuts, and nothing more is taken. */
    halt: () => {
      halted = true;
      for (const p of running) p.kill("SIGKILL");
      bridge?.close();
      bridge?.closeAllConnections?.();
    },
    close: async () => {
      stopListening();
      for (const p of running) p.kill("SIGKILL");
      await driver.downloads(null);
      bridge?.close();
      removeOwn("browser.sock");
      // Half-done downloads go with the browser's folder for them.
      rmSync(incoming, { recursive: true, force: true });
    },
  };
};
