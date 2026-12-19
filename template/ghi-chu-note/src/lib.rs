// Ghi chú — a NOTES app as an entity-layer LENS: it owns no data, it reads/writes
// `note` entities via pai:os/data. So its notes are the SAME notes the home
// widget shows and the master's `remember` writes — they all share type "note".
// Delete this app and the notes remain. no_std + alloc, view tier. See the data
// pattern in template/entity-shopping.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;
use bindings::pai::os::{data, log, view};
use bindings::Guest;

struct App;
struct Note {
    id: String,
    text: String,
    pinned: bool,
}

/// Escape a string for a JSON string literal.
fn esc(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => {}
            _ => o.push(c),
        }
    }
    o
}

/// First string value of `name` in `json` (shallow).
fn field(json: &str, name: &str) -> Option<String> {
    let pat = format!("\"{name}\":");
    let start = json.find(&pat)? + pat.len();
    let rest = json[start..].trim_start();
    let body = rest.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = body.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                if let Some(n) = chars.next() {
                    out.push(match n {
                        'n' => '\n',
                        't' => '\t',
                        other => other,
                    });
                }
            }
            '"' => break,
            _ => out.push(c),
        }
    }
    Some(out)
}

/// Read the `note` entities (shared store). Each entity JSON carries a top-level
/// "id" and a data object with "text" + "pinned"; split on the id to group fields
/// per entity. Pinned notes first.
fn notes() -> Vec<Note> {
    let page = match data::query("{\"type\":\"note\"}") {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for chunk in page.split("\"id\":\"").skip(1) {
        let id: String = chunk.chars().take_while(|c| *c != '"').collect();
        if id.is_empty() {
            continue;
        }
        let text = field(chunk, "text").unwrap_or_default();
        let pinned = chunk.contains("\"pinned\":true");
        out.push(Note { id, text, pinned });
    }
    out.sort_by(|a, b| b.pinned.cmp(&a.pinned));
    out
}

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.wrap{min-height:100%;background:#14161a;color:#e8eaed;font-family:system-ui,sans-serif;padding:18px 14px}\
.app{max-width:560px;margin:0 auto}\
.hd{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:14px}\
.h{font-size:22px;font-weight:800}.cnt{font-size:12px;color:#8a909a}\
.bar{display:flex;gap:8px;margin-bottom:16px}\
.in{flex:1;padding:11px 13px;border:1px solid #2a2e35;border-radius:11px;font-size:15px;background:#1b1e24;color:#e8eaed}\
.btn{padding:11px 16px;border:0;border-radius:11px;background:#3a63f6;color:#fff;font-weight:700;cursor:pointer}\
.note{background:#1b1e24;border:1px solid #2a2e35;border-radius:12px;padding:10px 12px;margin-bottom:9px}\
.note.pin{border-color:#c9a227}\
.nt{width:100%;border:0;background:transparent;color:#e8eaed;font-size:15px;padding:4px 0;outline:none}\
.rb{display:flex;gap:6px;margin-top:6px;justify-content:flex-end}\
.b{font-size:12px;font-weight:700;padding:5px 10px;border-radius:8px;border:1px solid #2a2e35;background:#22262d;color:#cfd3da;cursor:pointer}\
.b.del{color:#ff6b6b}.empty{color:#8a909a;font-size:14px;padding:12px 2px}";

fn render(ns: &[Note]) {
    let mut rows = String::new();
    if ns.is_empty() {
        rows.push_str("{\"t\":\"div\",\"c\":\"empty\",\"txt\":\"Chưa có ghi chú — thêm ở trên.\"}");
    } else {
        for (i, n) in ns.iter().enumerate() {
            if i > 0 {
                rows.push(',');
            }
            rows.push_str("{\"t\":\"div\",\"c\":\"note");
            if n.pinned {
                rows.push_str(" pin");
            }
            rows.push_str("\",\"k\":\"");
            rows.push_str(&esc(&n.id));
            rows.push_str("\",\"ch\":[");
            // editable text
            rows.push_str("{\"t\":\"input\",\"c\":\"nt\",\"a\":{\"name\":\"t_");
            rows.push_str(&esc(&n.id));
            rows.push_str("\",\"value\":\"");
            rows.push_str(&esc(&n.text));
            rows.push_str("\"}},");
            // buttons
            rows.push_str("{\"t\":\"div\",\"c\":\"rb\",\"ch\":[");
            rows.push_str("{\"t\":\"button\",\"c\":\"b\",\"x\":{\"click\":\"save:");
            rows.push_str(&esc(&n.id));
            rows.push_str("\"},\"txt\":\"Lưu\"},");
            rows.push_str("{\"t\":\"button\",\"c\":\"b\",\"x\":{\"click\":\"pin:");
            rows.push_str(&esc(&n.id));
            rows.push_str("\"},\"txt\":\"");
            rows.push_str(if n.pinned { "★ Bỏ ghim" } else { "☆ Ghim" });
            rows.push_str("\"},");
            rows.push_str("{\"t\":\"button\",\"c\":\"b del\",\"x\":{\"click\":\"del:");
            rows.push_str(&esc(&n.id));
            rows.push_str("\"},\"txt\":\"Xóa\"}]}]}");
        }
    }

    let doc = format!(
        "{{\"style\":\"{style}\",\"root\":{{\"t\":\"div\",\"c\":\"wrap\",\"ch\":[{{\"t\":\"div\",\"c\":\"app\",\"ch\":[\
{{\"t\":\"div\",\"c\":\"hd\",\"ch\":[{{\"t\":\"div\",\"c\":\"h\",\"txt\":\"Ghi chú\"}},{{\"t\":\"div\",\"c\":\"cnt\",\"txt\":\"{n} ghi chú\"}}]}},\
{{\"t\":\"div\",\"c\":\"bar\",\"ch\":[{{\"t\":\"input\",\"c\":\"in\",\"a\":{{\"name\":\"new\",\"placeholder\":\"Ghi chú mới…\"}}}},{{\"t\":\"button\",\"c\":\"btn\",\"x\":{{\"click\":\"add\"}},\"txt\":\"Thêm\"}}]}},\
{{\"t\":\"div\",\"c\":\"list\",\"ch\":[{rows}]}}\
]}}]}}}}",
        style = STYLE,
        n = ns.len(),
        rows = rows
    );
    let _ = view::present(&doc);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "ghi chu lens init");
        let _ = data::subscribe("{\"type\":\"note\"}");
        render(&notes());
        Ok(())
    }

    fn on_event(event: String) {
        let action = field(&event, "action").unwrap_or_default();
        if action == "add" {
            if let Some(text) = field(&event, "new") {
                let text = text.trim();
                if !text.is_empty() {
                    let ops = format!(
                        "[{{\"kind\":\"create\",\"type\":\"note\",\"data\":{{\"text\":\"{}\",\"pinned\":false}}}}]",
                        esc(text)
                    );
                    let _ = data::commit(&ops);
                }
            }
        } else if let Some(id) = action.strip_prefix("del:") {
            let _ = data::commit(&format!("[{{\"kind\":\"archive\",\"id\":\"{}\"}}]", esc(id)));
        } else if let Some(id) = action.strip_prefix("pin:") {
            let cur = notes().into_iter().find(|n| n.id == id).map(|n| n.pinned).unwrap_or(false);
            let _ = data::commit(&format!(
                "[{{\"kind\":\"patch\",\"id\":\"{}\",\"patch\":{{\"pinned\":{}}}}}]",
                esc(id),
                !cur
            ));
        } else if let Some(id) = action.strip_prefix("save:") {
            if let Some(text) = field(&event, &format!("t_{}", id)) {
                let _ = data::commit(&format!(
                    "[{{\"kind\":\"patch\",\"id\":\"{}\",\"patch\":{{\"text\":\"{}\"}}}}]",
                    esc(id),
                    esc(text.trim())
                ));
            }
        }
        // our own commit OR a "note" change from the widget / master -> re-read.
        render(&notes());
    }
}

bindings::export!(App with_types_in bindings);

#[global_allocator]
static ALLOC: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn memcpy(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n {
        *dest.add(i) = *src.add(i);
        i += 1;
    }
    dest
}

#[no_mangle]
pub unsafe extern "C" fn memmove(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    if (dest as usize) < (src as usize) {
        let mut i = 0;
        while i < n {
            *dest.add(i) = *src.add(i);
            i += 1;
        }
    } else {
        let mut i = n;
        while i > 0 {
            i -= 1;
            *dest.add(i) = *src.add(i);
        }
    }
    dest
}

#[no_mangle]
pub unsafe extern "C" fn memset(s: *mut u8, c: i32, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n {
        *s.add(i) = c as u8;
        i += 1;
    }
    s
}

#[no_mangle]
pub unsafe extern "C" fn memcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    let mut i = 0;
    while i < n {
        let d = *a.add(i) as i32 - *b.add(i) as i32;
        if d != 0 {
            return d;
        }
        i += 1;
    }
    0
}
