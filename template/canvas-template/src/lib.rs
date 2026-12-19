// Neutral canvas-tier starting point: the Scene draw-op SDK + the tick/pointer
// event loop, with NO game content (so an app built from this doesn't inherit
// another game's look). no_std + alloc keeps it WASI-free.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::String;
use bindings::pai::os::{canvas, log, storage};
use bindings::Guest;

// Logical canvas size (host scales to fit). Pick what suits the app.
const W: i32 = 360;
const H: i32 = 640;

/// Draw-op scene builder. Accumulates ops, then `present()` pushes one frame.
/// Available ops: clear, rect, circle, line, text.
struct Scene {
    s: String,
}
impl Scene {
    fn new() -> Self {
        Scene { s: format!("{{\"w\":{W},\"h\":{H},\"ops\":[") }
    }
    fn sep(&mut self) {
        if !self.s.ends_with('[') {
            self.s.push(',');
        }
    }
    fn clear(&mut self, color: &str) {
        self.sep();
        self.s.push_str(&format!("{{\"op\":\"clear\",\"color\":\"{color}\"}}"));
    }
    fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"rect\",\"x\":{x},\"y\":{y},\"w\":{w},\"h\":{h},\"color\":\"{color}\"}}"
        ));
    }
    fn circle(&mut self, x: i32, y: i32, r: i32, color: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"circle\",\"x\":{x},\"y\":{y},\"r\":{r},\"color\":\"{color}\"}}"
        ));
    }
    fn line(&mut self, x1: i32, y1: i32, x2: i32, y2: i32, width: i32, color: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"line\",\"x1\":{x1},\"y1\":{y1},\"x2\":{x2},\"y2\":{y2},\"width\":{width},\"color\":\"{color}\"}}"
        ));
    }
    fn text(&mut self, x: i32, y: i32, t: &str, size: i32, color: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"text\",\"x\":{x},\"y\":{y},\"size\":{size},\"color\":\"{color}\",\"text\":\"{t}\"}}"
        ));
    }
    /// Pixel-art sprite: `palette` maps a char to a color; each char in `rows`
    /// becomes one scale×scale pixel (a char not in the palette = transparent).
    /// Far less verbose than drawing a character out of many rects.
    fn sprite(&mut self, x: i32, y: i32, scale: i32, palette: &[(&str, &str)], rows: &[&str]) {
        self.sep();
        self.s.push_str(&format!("{{\"op\":\"sprite\",\"x\":{x},\"y\":{y},\"scale\":{scale},\"palette\":{{"));
        for (i, (k, c)) in palette.iter().enumerate() {
            if i > 0 {
                self.s.push(',');
            }
            self.s.push_str(&format!("\"{k}\":\"{c}\""));
        }
        self.s.push_str("},\"rows\":[");
        for (i, r) in rows.iter().enumerate() {
            if i > 0 {
                self.s.push(',');
            }
            self.s.push('"');
            self.s.push_str(r); // rows use palette-key chars only (JSON-safe)
            self.s.push('"');
        }
        self.s.push_str("]}");
    }
    fn present(mut self) {
        self.s.push_str("]}");
        canvas::present(&self.s);
    }
}

/// Pull an integer field out of an event JSON (e.g. pointer x/y).
fn field_i32(json: &str, name: &str) -> Option<i32> {
    let pat = format!("\"{name}\":");
    let start = json.find(&pat)? + pat.len();
    let rest = &json[start..];
    let end = rest.find(|c: char| c == ',' || c == '}')?;
    rest[..end].trim().parse().ok()
}

// --- demo state (replace with the real game) ---
static mut X: i32 = W / 2;

struct Component;
impl Guest for Component {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "canvas app init");
        let _ = storage::get("state"); // persist here if needed
        draw();
        Ok(())
    }

    fn on_event(event: String) {
        if event.contains("\"tick\"") {
            // per-frame update goes here
        } else if event.contains("\"pointer\"") && event.contains("\"down\"") {
            if let Some(x) = field_i32(&event, "x") {
                unsafe { X = x }
            }
        }
        draw();
    }
}

fn draw() {
    let mut s = Scene::new();
    s.clear("#101820");
    let x = unsafe { X };
    // Example sprite (a smiley) — draw characters this way instead of many rects.
    s.sprite(
        x - 24,
        H / 2 - 24,
        6,
        &[("y", "#ffd43b"), ("k", "#000000")],
        &[
            " yyyy ",
            "yyyyyy",
            "ykyyky",
            "yyyyyy",
            "yk  ky",
            " ykky ",
        ],
    );
    s.text(20, 24, "Canvas template: replace with your game", 16, "#ffffff");
    s.present();
}

bindings::export!(Component with_types_in bindings);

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
