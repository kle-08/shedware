// "Audio Library" — a CLIENT over a bucket the owner registered (id "audio-library"). A sample of the
// `bucket` and `player` capabilities. It never holds creds or does SigV4: it names keys, the OS
// signs server-side (docs/design/external-bucket.md). End-to-end smoke of the `bucket` capability:
//   - list("audio/")                     → build the library
//   - get("meta/library.json")          → titles/metadata (small JSON, <=256KB)
//   - video bucket-key="audio/<id>.m4a"  → Range-streamed playback (bytes NEVER cross WASM)
//   - put("meta/state.json", ...)       → write back the last-played track
// no_std + alloc, WASI-free.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use bindings::pai::os::{bucket, log, view};
use bindings::Guest;

const TITLE: &str = "Audio Library";
const LIB_KEY: &str = "meta/library.json";
const STATE_KEY: &str = "meta/state.json";
const AUDIO_PREFIX: &str = "audio/";

// Tiny JSON escape for the view doc we emit.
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

// Read a string field from a flat JSON object (good enough for the control files; mirrors ai-ask::field).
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

// App state kept in a static (single-user, single-threaded WASM). Keys discovered from list(); the
// currently-selected track key drives the player.
static mut KEYS: Vec<String> = Vec::new();
static mut SELECTED: Option<String> = None;
static mut STATUS: String = String::new();

fn set_status(s: &str) {
    unsafe { STATUS = s.to_string(); }
}

// Extract track keys from a bucket list result {source:"bucket",op:"list",keys:[{"key":"...",...}]}.
fn parse_list_keys(event: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut hay = event;
    // Find each "key":"..." occurrence (the list result holds objects with a "key" field).
    while let Some(pos) = hay.find("\"key\":") {
        let after = &hay[pos + "\"key\":".len()..];
        if let Some(rest) = after.trim_start().strip_prefix('"') {
            if let Some(endq) = rest.find('"') {
                let k = &rest[..endq];
                if k.ends_with(".m4a") {
                    out.push(k.to_string());
                }
                hay = &rest[endq + 1..];
                continue;
            }
        }
        hay = after;
    }
    out
}

fn short_name(key: &str) -> String {
    key.rsplit('/').next().unwrap_or(key).trim_end_matches(".m4a").to_string()
}

fn render() {
    let keys = unsafe { &KEYS };
    let selected = unsafe { SELECTED.clone() };
    let status = unsafe { STATUS.clone() };

    let mut root = String::new();
    root.push_str(r#"{"t":"div","c":"oa","ch":["#);
    root.push_str(&format!(r#"{{"t":"h2","txt":"{}"}}"#, esc(TITLE)));
    if !status.is_empty() {
        root.push_str(&format!(r#",{{"t":"p","c":"status","txt":"{}"}}"#, esc(&status)));
    }

    // Player (a <video> plays an audio-only .m4a fine; bytes stream via bucket-key, never through WASM).
    if let Some(sel) = &selected {
        root.push_str(&format!(
            r#",{{"t":"div","c":"player","ch":[{{"t":"p","c":"now","txt":"▶ {}"}},{{"t":"video","a":{{"bucket-key":"{}","controls":"true","preload":"none"}}}}]}}"#,
            esc(&short_name(sel)), esc(sel)
        ));
    }

    // Library list — click a row to select + play it.
    root.push_str(r#",{"t":"ul","c":"lib","ch":["#);
    for (i, k) in keys.iter().enumerate() {
        if i > 0 { root.push(','); }
        root.push_str(&format!(
            r#"{{"t":"li","k":"{}","c":"row","x":{{"click":"play"}},"a":{{"data-key":"{}"}},"ch":[{{"t":"span","txt":"{}"}}]}}"#,
            i, esc(k), esc(&short_name(k))
        ));
    }
    root.push_str("]}");
    root.push_str("]}");

    let doc = format!(r#"{{"style":".oa{{padding:12px;color:var(--fg)}} .row{{padding:8px;cursor:pointer;border-bottom:1px solid var(--line)}} .now{{font-weight:600}} video{{width:100%}}","root":{}}}"#, root);
    let _ = view::present(&doc);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "audio-library init");
        set_status("Đang tải thư viện…");
        // Kick off the two reads; results arrive via on-event {source:"bucket"}.
        let _ = bucket::list_keys(AUDIO_PREFIX); // → the track list
        let _ = bucket::get(LIB_KEY); // → optional metadata (titles etc.)
        render();
        Ok(())
    }

    fn on_event(event: String) {
        let source = field(&event, "source").unwrap_or_default();
        if source == "bucket" {
            let op = field(&event, "op").unwrap_or_default();
            if let Some(err) = field(&event, "error") {
                if err != "null" && !err.is_empty() {
                    set_status(&format!("Lỗi bucket ({op}): {err}"));
                    render();
                    return;
                }
            }
            if op == "list" {
                let found = parse_list_keys(&event);
                unsafe { KEYS = found; }
                let n = unsafe { KEYS.len() };
                set_status(&format!("{n} bài trong thư viện"));
                render();
            } else if op == "get" {
                // Library metadata JSON (optional); a real app would map ids→titles. Keep the smoke simple.
                set_status("");
                render();
            } else if op == "put" {
                set_status("Đã lưu trạng thái");
                render();
            }
            return;
        }
        if source == "view" {
            let action = field(&event, "action").unwrap_or_default();
            if action == "play" {
                // The clicked row carried its key in data-key (delivered in values).
                if let Some(k) = field(&event, "data-key") {
                    unsafe { SELECTED = Some(k.clone()); }
                    // Write back the last-played track (declared write prefix). Fire-and-forget.
                    let state = format!(r#"{{"lastPlayed":"{}"}}"#, esc(&k));
                    let _ = bucket::put(STATE_KEY, &state, "application/json");
                    render();
                }
            }
        }
    }
}

struct App;

bindings::export!(App with_types_in bindings);

#[global_allocator]
static ALLOC: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn memcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    let mut i = 0;
    while i < n {
        let x = *a.add(i);
        let y = *b.add(i);
        if x != y {
            return x as i32 - y as i32;
        }
        i += 1;
    }
    0
}
#[no_mangle]
pub unsafe extern "C" fn memset(dest: *mut u8, c: i32, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n {
        *dest.add(i) = c as u8;
        i += 1;
    }
    dest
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
