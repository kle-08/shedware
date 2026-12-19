// Neutral "view" tier starter for the pai:os `app` world. no_std + alloc; imports only pai:os
// (view/storage/log). It emits a freestyle UI as a node tree + a scoped stylesheet via `view::present`;
// the host sanitizes and draws it inside the app's own sandboxed iframe. The app never runs JS or
// touches the DOM — interactions come back through `on_event`; the app updates state and presents again.
//
// The verbose plumbing (JSON parse, node-tree string building, string escaping, the no_std runtime)
// lives in the `pai_sdk` crate — build UI with el()/doc(), read events with ev_action()/ev_value().
// You can always drop to a raw node with pai_sdk::Node::raw("{...}") if the builder can't express it.
// See docs/view-layer.md for the node vocabulary and the allowlist.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use bindings::pai::os::{log, storage, view};
use bindings::Guest;
use pai_sdk::{doc, el, ev_action, ev_value}; // runtime (allocator/panic/mem*) comes from pai_sdk

// --- builder-customized ---
const TITLE: &str = "Notes";
// --- end customized ---

const KEY: &str = "items";
const REC: char = '\u{1e}';
const UNIT: char = '\u{1f}';

struct App;

fn load() -> Vec<(bool, String)> {
    let mut out = Vec::new();
    if let Ok(Some(bytes)) = storage::get(KEY) {
        if let Ok(text) = core::str::from_utf8(&bytes) {
            for rec in text.split(REC) {
                if rec.is_empty() {
                    continue;
                }
                let mut parts = rec.splitn(2, UNIT);
                let done = parts.next().unwrap_or("0") == "1";
                let title = parts.next().unwrap_or("").to_string();
                out.push((done, title));
            }
        }
    }
    out
}

fn save(items: &[(bool, String)]) {
    let mut s = String::new();
    for (done, title) in items {
        s.push(if *done { '1' } else { '0' });
        s.push(UNIT);
        s.push_str(title);
        s.push(REC);
    }
    let _ = storage::put(KEY, s.as_bytes());
}

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.wrap{min-height:100%;background:var(--bg,#f4f5f3);color:var(--fg,#17170f);font-family:system-ui,sans-serif;padding:22px 18px}\
.app{max-width:520px;margin:0 auto}\
.h{font-size:24px;font-weight:800;letter-spacing:-.02em;margin:0 0 14px}\
.bar{display:flex;gap:8px;margin-bottom:16px}\
.in{flex:1;padding:11px 13px;border:1px solid var(--line,#d9dad2);border-radius:11px;font-size:15px;background:var(--surface,#fff)}\
.btn{padding:11px 16px;border:0;border-radius:11px;background:var(--accent,#2f30d6);color:#fff;font-weight:700;font-size:14px;cursor:pointer}\
.row{display:flex;align-items:center;gap:12px;background:var(--surface,#fff);border:1px solid var(--line,#e4e4dc);border-radius:12px;padding:12px 14px;margin-bottom:8px;cursor:pointer}\
.tick{width:22px;height:22px;border-radius:50%;border:2px solid var(--line,#d9dad2);flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:800}\
.row.done .tick{background:#1c8a5a;border-color:#1c8a5a}.row.done .t{color:var(--muted,#8a8a7e);text-decoration:line-through}\
.t{font-size:15px;font-weight:600}\
.empty{color:var(--muted,#8a8a7e);font-size:14px;padding:8px 2px}\
.count{margin-top:10px;font-size:12px;color:var(--muted,#8a8a7e);font-weight:600}";

fn render(items: &[(bool, String)]) {
    let done_n = items.iter().filter(|(d, _)| *d).count();

    let mut list = el("div").class("list");
    if items.is_empty() {
        list = list.child(el("div").class("empty").text("Nothing here yet. Add an item above."));
    } else {
        for (i, (done, title)) in items.iter().enumerate() {
            let mut row = el("div").class(if *done { "row done" } else { "row" }).key(&alloc::format!("i{i}"));
            row = row.on("click", &alloc::format!("toggle:{i}"));
            row = row.child(el("div").class("tick").text(if *done { "✓" } else { "" }));
            row = row.child(el("div").class("t").text(title));
            list = list.child(row);
        }
    }

    let app = el("div").class("app")
        .child(el("h1").class("h").text(TITLE))
        .child(el("div").class("bar")
            .child(el("input").class("in").attr("name", "text").attr("placeholder", "Add an item…"))
            .child(el("button").class("btn").on("click", "add").text("Add")))
        .child(list)
        .child(el("div").class("count").text(&alloc::format!("{done_n}/{} done", items.len())));

    let root = el("div").class("wrap").child(app);
    let _ = view::present(&doc(STYLE, &root));
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "view starter init");
        render(&load());
        Ok(())
    }

    fn on_event(event: String) {
        let ev = match pai_sdk::parse(&event) {
            Some(j) => j,
            None => return,
        };
        let mut items = load();
        let action = ev_action(&ev);
        if action == "add" {
            if let Some(text) = ev_value(&ev, "text") {
                let text = text.trim();
                if !text.is_empty() {
                    items.push((false, text.to_string()));
                    // NOTIFY_HOOK
                }
            }
        } else if let Some(idx) = action.strip_prefix("toggle:") {
            if let Ok(i) = idx.parse::<usize>() {
                if i < items.len() {
                    items[i].0 = !items[i].0;
                }
            }
        }
        save(&items);
        render(&items);
    }
}

bindings::export!(App with_types_in bindings);

// The no_std runtime (global_allocator, panic_handler, memcpy/memmove/memset/memcmp) is provided by
// the pai_sdk crate — do NOT redefine it here (duplicate symbols otherwise).
