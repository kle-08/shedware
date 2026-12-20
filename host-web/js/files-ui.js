// Files: attaching and uploading (single and chunked), and the files and images viewer.
// Part of the shell presentation; split out of app.js verbatim (AUDIT.md Phase 6).
import { imageGrantOf, safeMediaSrc } from "./safe-url.js";
import { t } from "./i18n.js";
import { glyph } from "./icons.js";
import { OS } from "./kernel.js";
import { S } from "./state.js";
import { ORCH_URL, api, rePairDevice } from "./api.js";
import { $, el, toast } from "./dom.js";
import { pill } from "./settings.js";
import { shellQuery } from "./shell-state.js";

// ---------- file attachment (upload to the orchestrator, which stores it on R2) ----------
export const setPending = (files) => {
  S.pendingFiles = [...(files || [])].filter(Boolean);
  const n = S.pendingFiles.length;
  $("#attach-name").textContent = n === 0 ? "" : n === 1 ? `📎 ${S.pendingFiles[0].name}` : t("attach.n", { n });
  $("#attach-pill").hidden = n === 0;
};

export const clearPending = () => setPending([]);

export const uploadFile = async (file) => {
  const buf = await file.arrayBuffer();
  const hashBuf = await crypto.subtle.digest("SHA-256", buf);
  const hash = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const send = async () => {
    const sig = await OS.sign(`upload:${hash}`);
    const q = new URLSearchParams({ name: file.name, mime: file.type || "application/octet-stream", sig });
    const r = await fetch(`${ORCH_URL}/upload?${q}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: buf,
    });
    return r.json();
  };
  try {
    let r = await send();
    if (!r.ok && /device signature/i.test(r.error || "")) {
      await rePairDevice(ORCH_URL);
      r = await send();
    }
    if (r.ok) thumbForUpload(r.file_id, file); // not awaited: the upload is done, the preview follows
    return r;
  } catch (e) {
    return { ok: false, error: String(e) };
  }
};

// ---------- files & images viewer ----------
// Uploaded files are `file` entities; the orchestrator serves their bytes at
// /file/blob/<id>. Images render inline here (trusted shell — no 256KB/base64 limit
// a sandboxed app would have); other files show a chip and open in a new tab.
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : n >= 1024 ? Math.round(n / 1024) + "KB" : (n || 0) + "B");

export const blobUrl = (id) => `${ORCH_URL}/file/blob/${encodeURIComponent(id)}`;

// For export: swap every <img>/<video> OS media URL in the serialized view HTML for a data URI. The PDF
// chrome renders with net cut (bwrap) so it can't fetch URLs — but the shell can (cross-origin to the
// orchestrator, like every other api call). Best-effort: a src that can't be fetched is dropped so it
// doesn't leave a broken-image box in the PDF.
export const inlineHtmlMedia = async (html, manifest) => {
  const grant = imageGrantOf(manifest);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const els = [...doc.querySelectorAll("img[src], video[src], source[src]")];
  await Promise.all(
    els.map(async (el) => {
      const src = el.getAttribute("src");
      if (!src || src.startsWith("data:")) return;
      // The HTML is an app's. Fetch only what an app may show as media — never an arbitrary orchestrator
      // address, which this page would request with the owner's session, nor an outside host the app was not
      // approved for — and without credentials.
      const safe = safeMediaSrc(src, grant);
      if (!safe) return el.removeAttribute("src");
      try {
        const res = await fetch(safe, { credentials: "omit" });
        const blob = await res.blob();
        const uri = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
        el.setAttribute("src", uri);
      } catch {
        el.removeAttribute("src");
      }
    }),
  );
  return "<!doctype html>" + doc.documentElement.outerHTML;
};

// Previews in the grid. A full-res <img> keeps a (W×H×4) decoded bitmap RESIDENT — a dozen phone photos =
// hundreds of MB + jank — so a cell holds a small canvas, painted only when it scrolls into view. The canvas
// comes from the stored PREVIEW (/file/thumb, a few tens of KB). An image that has none yet (uploaded before
// previews existed, or just edited) is loaded in full once, shrunk here, and its preview is sent back so the
// next visit, on any device, loads the small one.
const THUMB_PX = 320;
const thumbUrl = (id, v) => `${ORCH_URL}/file/thumb/${encodeURIComponent(id)}?v=${encodeURIComponent(v || "1")}`;

/** A canvas at most THUMB_PX wide holding the image in `blob`. */
const thumbCanvas = async (blob) => {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { resizeWidth: THUMB_PX, resizeQuality: "medium" });
  } catch {
    bmp = await createImageBitmap(blob); // an image narrower than the preview, or a browser without resize
  }
  const cv = el("canvas", "file-thumb");
  const s = Math.min(1, THUMB_PX / (bmp.width || THUMB_PX));
  cv.width = Math.max(1, Math.round((bmp.width || THUMB_PX) * s));
  cv.height = Math.max(1, Math.round((bmp.height || THUMB_PX) * s));
  cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close && bmp.close();
  return cv;
};

/** Send the preview on `cv` to the orchestrator to keep for the file `id`. Device-signed, like an upload. */
const saveThumb = async (id, cv) => {
  const blob = await new Promise((res) => cv.toBlob(res, "image/webp", 0.8));
  if (!blob || blob.size > 190 * 1024) return;
  const buf = await blob.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const q = new URLSearchParams({ id, sig: await OS.sign(`thumb:${id}:${hash}`) });
  await fetch(`${ORCH_URL}/file/thumb?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: buf });
};

/** Make and keep the preview of an image the owner has just uploaded, from the file still on the device. */
export const thumbForUpload = async (id, file) => {
  if (!id || !String(file?.type || "").startsWith("image/")) return;
  try {
    await saveThumb(id, await thumbCanvas(file));
  } catch {
    /* no preview now: the grid makes one the first time the image is shown */
  }
};

const loadThumb = async (cell) => {
  const id = cell.dataset.fid;
  try {
    const small = await fetch(thumbUrl(id, cell.dataset.fv));
    const stored = small.status === 200;
    const cv = await thumbCanvas(stored ? await small.blob() : await (await fetch(blobUrl(id))).blob());
    const ph = cell.querySelector(".file-thumb-ph");
    if (ph) ph.replaceWith(cv);
    else cell.prepend(cv);
    if (!stored) saveThumb(id, cv).catch(() => {}); // best effort: without it the next visit loads the original again
  } catch {
    /* leave the grey placeholder box */
  }
};

// Delete via the kernel's signed-confirmation modal (OS.confirm shows a proper title+detail dialog and
// returns a device signature over the message, or null if cancelled) — one nice modal, not a bare
// confirm + separate sign.
const deleteFileEntity = async (ent) => {
  const name = ent.data?.name || ent.id;
  const sig = await OS.confirm(t("file.del.title"), t("del.body", { name }), `delete:${ent.id}`, true);
  if (!sig) return { cancelled: true };
  try {
    return await api("/file/delete", { id: ent.id, sig });
  } catch (e) {
    return { ok: false, error: String(e) };
  }
};

// Full-res preview overlay — one image at a time, so decoding it at full size here is fine.
const openFilePreview = (ent) => {
  const d = ent.data || {};
  const mime = String(d.mime || "");
  const isPdf = mime === "application/pdf" || /\.pdf$/i.test(d.name || "");
  const ov = el("div", "modal-ov");
  let objUrl = null; // a blob: URL we create for PDF preview → revoke on close so it doesn't leak
  const close = () => {
    if (objUrl) {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {
        /* best effort: the browser may refuse this, and nothing depends on it */
      }
    }
    ov.remove();
  };
  const box = el("div", "modal-box preview-box" + (isPdf ? " pdf" : ""));
  const head = el("div", "preview-head");
  const x = el("button", "icon-btn");
  x.append(glyph("close"));
  x.type = "button";
  x.title = t("common.close");
  x.onclick = close;
  head.append(el("span", "preview-name", d.name || ent.id), x);
  box.append(head);
  if (mime.startsWith("image/")) {
    const img = el("img", "preview-img");
    img.src = blobUrl(ent.id);
    img.alt = d.name || "";
    box.append(img);
  } else if (isPdf) {
    // Preview the PDF inline with the browser's native viewer. CSP frame-src allows blob: but NOT the
    // orchestrator origin, so fetch the bytes (cross-origin, like other api calls) → object URL → iframe.
    const frame = el("iframe", "preview-pdf");
    frame.title = d.name || "PDF";
    box.append(frame);
    (async () => {
      try {
        const res = await fetch(blobUrl(ent.id));
        if (!res.ok) throw new Error(String(res.status));
        objUrl = URL.createObjectURL(await res.blob());
        frame.src = objUrl;
      } catch {
        frame.replaceWith(el("div", "preview-other", t("file.pdffail", { name: d.name || ent.id })));
      }
    })();
  } else box.append(el("div", "preview-other", "📄 " + (d.name || ent.id)));
  const row = el("div", "modal-row");
  const open = el("button", "modal-btn ghost", t("file.newtab"));
  open.type = "button";
  open.onclick = () => window.open(blobUrl(ent.id), "_blank");
  const del = el("button", "modal-btn danger", t("common.delete"));
  del.type = "button";
  del.onclick = async () => {
    const r = await deleteFileEntity(ent);
    if (r && r.ok) {
      close();
      renderFiles();
      toast(t("common.deleted"));
    } else if (!r?.cancelled) toast(t("file.delfail"), (r && r.error) || "?");
  };
  row.append(open, del);
  box.append(row);
  ov.append(box);
  ov.addEventListener("click", (e) => {
    if (e.target === ov) close();
  });
  document.body.append(ov);
};

export const renderFiles = async () => {
  const grid = $("#files-grid");
  grid.replaceChildren(el("div", "launcher-empty", t("common.loading")));
  let items = [];
  try {
    const r = await shellQuery({ type: "file", limit: 200 });
    if (r.ok) items = r.items;
  } catch {
    /* offline */
  }
  grid.replaceChildren();
  if (!items.length) {
    grid.append(el("div", "launcher-empty", t("files.empty")));
    return;
  }
  items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)); // newest first
  if (S.filesIO) S.filesIO.disconnect();
  S.filesIO = new IntersectionObserver(
    (ents) => {
      for (const en of ents)
        if (en.isIntersecting) {
          S.filesIO.unobserve(en.target);
          loadThumb(en.target);
        }
    },
    { root: grid, rootMargin: "300px" },
  );
  const buildCell = (e) => {
    const d = e.data || {};
    const isImg = String(d.mime || "").startsWith("image/");
    const cell = el("div", "file-cell"); // div, not button — it holds a nested delete button
    cell.title = d.name || e.id;
    cell.dataset.fid = e.id;
    cell.dataset.fv = String(d.version || 1); // an edit makes a new version: its preview has a new address
    if (isImg) {
      cell.append(el("div", "file-thumb file-thumb-ph"));
      S.filesIO.observe(cell);
    } else cell.append(el("div", "file-ic", "📄"));
    cell.append(el("div", "file-name", d.name || e.id.slice(0, 10)));
    cell.append(el("div", "file-meta", `${(d.mime || "").split("/")[1] || d.mime || "?"} · ${fmtSize(d.size)}`));
    const del = el("button", "file-del", "×");
    del.type = "button";
    del.title = t("common.delete");
    del.onclick = async (ev) => {
      ev.stopPropagation();
      const r = await deleteFileEntity(e);
      if (r && r.ok) {
        renderFiles();
        toast(t("common.deleted"));
      } else if (!r?.cancelled) toast(t("file.delfail"), (r && r.error) || "?");
    };
    cell.append(del);
    cell.onclick = () => openFilePreview(e);
    return cell;
  };
  // Group by the master-assigned `folder` (M4). If NO file has a folder yet, render flat (as before) — a lone
  // "Uncategorized" header on a never-organized folder would be noise. Named folders sort first, A→Z.
  const UNFILED = "￿"; // sorts last
  const byFolder = new Map();
  for (const e of items) {
    const f = (e.data && e.data.folder) || UNFILED;
    (byFolder.get(f) || byFolder.set(f, []).get(f)).push(e);
  }
  const hasFolders = [...byFolder.keys()].some((k) => k !== UNFILED);
  if (!hasFolders) {
    for (const e of items) grid.append(buildCell(e));
    return;
  }
  const unfiledLabel = t("files.unfiled");
  for (const folder of [...byFolder.keys()].sort()) {
    const head = el("div", "file-folder-head", folder === UNFILED ? unfiledLabel : folder);
    head.append(el("span", "file-folder-count", String(byFolder.get(folder).length)));
    grid.append(head);
    for (const e of byFolder.get(folder)) grid.append(buildCell(e));
  }
};

// Direct multi-file upload into the shared folder (owner `file` entities), without going through a
// master chat message. Nothing is hidden from the master: it receives the full file-entity list in its
// context every turn, so a directly-uploaded file is visible to it on the next turn like any other.
export const uploadToFolder = async (files) => {
  const list = [...(files || [])].filter(Boolean);
  if (!list.length) return;
  let ok = 0;
  for (const f of list) {
    const r = await uploadFile(f);
    if (r && r.ok) ok++;
  }
  await renderFiles();
  toast(t("files.uploaded", { ok, n: list.length }));
};

export const openFiles = () => {
  $("#files").hidden = false;
  renderFiles();
};

export const closeFiles = () => {
  $("#files").hidden = true;
};

export const toggleFiles = () => ($("#files").hidden ? openFiles() : closeFiles());
