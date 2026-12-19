// Shopping-list app for the pai:os `app` world. no_std + alloc keeps it
// WASI-free (imports only pai:os), so it runs unchanged in host-test and in
// the browser host. The app-builder customizes the two consts below.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use bindings::pai::os::{log, storage, ui};
use bindings::Guest;

// --- builder-customized ---
const TITLE: &str = "Shopping list";
const QUANTITY: bool = false;
const BUGGY: bool = false; // when true, adding an empty item traps (for M4 demo)
// --- end customized ---

const KEY: &str = "items";
const REC: char = '\u{1e}'; // between records
const UNIT: char = '\u{1f}'; // between fields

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

fn esc(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            _ => o.push(c),
        }
    }
    o
}

/// Extracts a string-valued JSON field by name (shallow scan; the host emits
/// well-formed events). Returns None for absent/null/non-string values.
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

fn render(items: &[(bool, String)]) {
    let mut t = String::new();
    t.push_str(r#"{"type":"screen","cards":[{"id":"add","type":"form","title":""#);
    t.push_str(&esc(TITLE));
    t.push_str(r#"","fields":[{"id":"text","kind":"text","label":"Add an item"}"#);
    if QUANTITY {
        t.push_str(r#",{"id":"qty","kind":"text","label":"Quantity"}"#);
    }
    t.push_str(r#"],"submit":{"id":"add","label":"Add"}},{"id":"list","type":"collection","title":"To buy","layout":"list","items":["#);
    for (i, (done, title)) in items.iter().enumerate() {
        if i > 0 {
            t.push(',');
        }
        t.push_str(r#"{"id":""#);
        t.push_str(&i.to_string());
        t.push_str(r#"","title":""#);
        t.push_str(&esc(title));
        t.push_str(r#"","badge":""#);
        t.push_str(if *done { "bought" } else { "to buy" });
        t.push_str(r#""}"#);
    }
    t.push_str("]}]}");
    let _ = ui::render(&t);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "shopping app init");
        render(&load());
        Ok(())
    }

    fn on_event(event: String) {
        let mut items = load();
        let action = field(&event, "action_id").unwrap_or_default();
        if action == "add" {
            if let Some(text) = field(&event, "text") {
                let text = text.trim();
                if BUGGY && text.is_empty() {
                    let none: Option<u8> = None;
                    none.unwrap(); // injected bug: trap on empty add
                }
                if !text.is_empty() {
                    let mut title = text.to_string();
                    if QUANTITY {
                        if let Some(q) = field(&event, "qty") {
                            let q = q.trim();
                            if !q.is_empty() {
                                title = format!("{title} ×{q}");
                            }
                        }
                    }
                    items.push((false, title));
                    // NOTIFY_HOOK
                }
            }
        } else if action == "open" {
            if let Some(id) = field(&event, "item_id") {
                if let Ok(idx) = id.parse::<usize>() {
                    if idx < items.len() {
                        items[idx].0 = !items[idx].0;
                    }
                }
            }
        }
        save(&items);
        render(&items);
    }
}

bindings::export!(App with_types_in bindings);

#[global_allocator]
static ALLOC: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// no_std wasm doesn't ship these libc mem routines that codegen references.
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
