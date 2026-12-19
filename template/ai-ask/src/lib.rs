// "Hỏi AI" — a lens that uses the host-mediated `ai` capability. It never touches the
// network or a key: it calls pai:os/ai.ask, and the host (orchestrator) calls the
// configured provider and returns the answer via on-event {source:"ai", text}.
// no_std + alloc, WASI-free.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::{String, ToString};
use bindings::pai::os::{ai, log, ui};
use bindings::Guest;

const TITLE: &str = "Hỏi AI";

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

fn render(status: &str, answer: &str) {
    let mut t = String::new();
    t.push_str(r#"{"type":"screen","cards":[{"id":"ask","type":"form","title":""#);
    t.push_str(TITLE);
    t.push_str(r#"","fields":[{"id":"q","kind":"text","label":"Hỏi gì?"}],"submit":{"id":"ask","label":"Hỏi"}}"#);
    if !status.is_empty() {
        t.push_str(r#",{"id":"st","type":"info","title":""#);
        t.push_str(&esc(status));
        t.push_str(r#""}"#);
    }
    if !answer.is_empty() {
        t.push_str(r#",{"id":"a","type":"info","title":"Trả lời","body":""#);
        t.push_str(&esc(answer));
        t.push_str(r#""}"#);
    }
    t.push_str("]}");
    let _ = ui::render(&t);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "ask-ai init");
        render("", "");
        Ok(())
    }

    fn on_event(event: String) {
        let source = field(&event, "source").unwrap_or_default();
        if source == "ai" {
            if let Some(err) = field(&event, "error") {
                if err != "null" && !err.is_empty() {
                    render(&format!("Lỗi: {err}"), "");
                    return;
                }
            }
            let text = field(&event, "text").unwrap_or_default();
            render("", &text);
            return;
        }
        if field(&event, "action_id").as_deref() == Some("ask") {
            if let Some(q) = field(&event, "q") {
                let q = q.trim();
                if !q.is_empty() {
                    let _ = ai::ask(q); // request-id; the answer arrives via on-event
                    render("Đang hỏi AI…", "");
                }
            }
        }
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
