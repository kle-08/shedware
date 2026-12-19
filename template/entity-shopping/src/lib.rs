// Shopping-list app as an entity-layer LENS (E2). It owns no data — it reads/writes
// `shopping_item` entities via pai:os/data. Delete this app and the items remain;
// a different lens over `shopping_item` sees the same list. no_std + alloc, WASI-free.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use bindings::pai::os::{data, log, ui};
use bindings::Guest;

const TITLE: &str = "Đi chợ";
const TYPE: &str = "shopping_item";

struct App;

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

/// First string value of `field` in `json` (shallow). For single-value events.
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
                    out.push(if n == 'n' { '\n' } else { n });
                }
            }
            '"' => break,
            _ => out.push(c),
        }
    }
    Some(out)
}

/// All string values of `field` across the json (repeated shallow scan) — used to
/// pull every item's `name` out of a data.query result page.
fn collect(json: &str, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let pat = format!("\"{name}\":\"");
    let mut rest = json;
    while let Some(p) = rest.find(&pat) {
        let after = &rest[p + pat.len()..];
        let mut val = String::new();
        let mut chars = after.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    if let Some(n) = chars.next() {
                        val.push(if n == 'n' { '\n' } else { n });
                    }
                }
                '"' => break,
                _ => val.push(c),
            }
        }
        out.push(val);
        rest = after;
    }
    out
}

fn items() -> Vec<String> {
    match data::query("{\"type\":\"shopping_item\"}") {
        Ok(page) => collect(&page, "name"),
        Err(_) => Vec::new(),
    }
}

fn render(items: &[String]) {
    let mut t = String::new();
    t.push_str(r#"{"type":"screen","cards":[{"id":"add","type":"form","title":""#);
    t.push_str(&esc(TITLE));
    t.push_str(r#"","fields":[{"id":"text","kind":"text","label":"Thêm món"}],"submit":{"id":"add","label":"Thêm"}},{"id":"list","type":"collection","title":"Cần mua","layout":"list","items":["#);
    for (i, name) in items.iter().enumerate() {
        if i > 0 {
            t.push(',');
        }
        t.push_str(r#"{"id":""#);
        t.push_str(&i.to_string());
        t.push_str(r#"","title":""#);
        t.push_str(&esc(name));
        t.push_str(r#""}"#);
    }
    t.push_str("]}]}");
    let _ = ui::render(&t);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "shopping lens init");
        let _ = data::subscribe("{\"type\":\"shopping_item\"}");
        render(&items());
        Ok(())
    }

    fn on_event(event: String) {
        let action = field(&event, "action_id").unwrap_or_default();
        let source = field(&event, "source").unwrap_or_default();
        if action == "add" {
            if let Some(text) = field(&event, "text") {
                let text = text.trim();
                if !text.is_empty() {
                    let ops = format!(
                        "[{{\"kind\":\"create\",\"type\":\"{TYPE}\",\"data\":{{\"name\":\"{}\"}}}}]",
                        esc(text)
                    );
                    let _ = data::commit(&ops);
                }
            }
        }
        // Either our own add or a "data" change from another lens -> re-read + render.
        let _ = source;
        render(&items());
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
