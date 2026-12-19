// "Nhịp" — a view-tier (freestyle UI) reference app. no_std + alloc, imports only
// pai:os (view/storage/log). It emits a node tree + a scoped stylesheet via
// `view::present`; the trusted in-iframe renderer sanitizes and draws it. The app
// never runs JS or touches the DOM — a click comes back through `on_event`, the
// app flips state and re-presents. See docs/view-layer.md.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::String;
use bindings::pai::os::{log, storage, view};
use bindings::Guest;

const KEY: &str = "done";
// (title, meta, chip-label, chip-class)
const SESSIONS: [(&str, &str, &str, &str); 3] = [
    ("Chạy bộ 6km", "Zone 2 · 38′ · Hồ Tây", "Nhẹ", "lo"),
    ("Đẩy ngực + vai", "Push · 5 bài · 12 400 kg", "Vừa", "md"),
    ("Chân — squat 5×5", "Tối 19:00 · mục tiêu 90kg", "Nặng", "hi"),
];
// (label, height%) for the weekly bars; the 5th (T6) is "today".
const WEEK: [(&str, u32); 7] = [
    ("T2", 58), ("T3", 82), ("T4", 14), ("T5", 70), ("T6", 95), ("T7", 14), ("CN", 14),
];

struct App;

fn load() -> [bool; 3] {
    let mut done = [true, true, false];
    if let Ok(Some(bytes)) = storage::get(KEY) {
        if let Ok(text) = core::str::from_utf8(&bytes) {
            for (i, c) in text.chars().take(3).enumerate() {
                done[i] = c == '1';
            }
        }
    }
    done
}

fn save(done: &[bool; 3]) {
    let s: String = done.iter().map(|d| if *d { '1' } else { '0' }).collect();
    let _ = storage::put(KEY, s.as_bytes());
}

/// Extract a string JSON field (shallow; the host emits well-formed events).
fn field(json: &str, name: &str) -> Option<String> {
    let pat = format!("\"{name}\":");
    let start = json.find(&pat)? + pat.len();
    let rest = json[start..].trim_start();
    let body = rest.strip_prefix('"')?;
    let mut out = String::new();
    for c in body.chars() {
        if c == '"' {
            break;
        }
        out.push(c);
    }
    Some(out)
}

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.wrap{min-height:100%;background:#E9EBE4;color:#14120C;font-family:system-ui,-apple-system,sans-serif;padding:20px 16px 34px}\
.app{max-width:560px;margin:0 auto}\
.top{display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:20px}\
.mark{font-size:28px;font-weight:850;letter-spacing:-.03em}\
.sub{font-size:12px;color:#6B6A5E}\
.lbl{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#6B6A5E;font-weight:700}\
.hero{background:#FBFBF7;border:1px solid #DAD9CF;border-radius:18px;padding:20px 20px 12px;margin-bottom:14px}\
.big{font-size:54px;font-weight:850;letter-spacing:-.04em;line-height:.95;margin:4px 0 12px}\
.big small{font-size:22px;font-weight:700;color:#6B6A5E}\
.bars{display:flex;align-items:flex-end;gap:9px;height:84px}\
.bar{flex:1;display:flex;flex-direction:column;align-items:center;gap:7px;justify-content:flex-end;height:100%}\
.col{width:100%;border-radius:7px 7px 3px 3px;background:#C9C8BB}\
.bar.today .col{background:#3A33E0}\
.d{font-size:10px;color:#6B6A5E;font-weight:700}\
.bar.today .d{color:#3A33E0}\
.sec{display:flex;justify-content:space-between;align-items:baseline;margin:20px 2px 10px}\
.sec .h{font-size:17px;font-weight:800}.sec .c{font-size:12px;color:#6B6A5E;font-weight:600}\
.row{display:flex;align-items:center;gap:13px;background:#FBFBF7;border:1px solid #DAD9CF;border-radius:14px;padding:13px 14px;margin-bottom:9px;cursor:pointer}\
.tick{width:25px;height:25px;border-radius:50%;border:2px solid #DAD9CF;flex:0 0 auto;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:13px}\
.row.done .tick{background:#1C8A5A;border-color:#1C8A5A}\
.row.done .name{color:#6B6A5E;text-decoration:line-through}\
.meat{flex:1;min-width:0}.name{font-weight:750;font-size:15px}.meta{font-size:12px;color:#6B6A5E;margin-top:2px}\
.chip{font-size:11px;font-weight:800;padding:3px 9px;border-radius:7px}\
.chip.hi{color:#D1452B;background:#f6e2dd}.chip.md{color:#3A33E0;background:#e4e3fb}.chip.lo{color:#6B6A5E;background:#ECEBE2}\
.strip{display:flex;gap:9px;margin-top:15px}\
.stat{flex:1;background:#FBFBF7;border:1px solid #DAD9CF;border-radius:14px;padding:13px 14px}\
.v{font-size:26px;font-weight:850;letter-spacing:-.03em}.v u{text-decoration:none;font-size:13px;color:#6B6A5E;font-weight:700}";

fn render(done: &[bool; 3]) {
    let count = done.iter().filter(|d| **d).count();
    let mut bars = String::new();
    for (lbl, h) in WEEK.iter() {
        let today = *lbl == "T6";
        bars.push_str(&format!(
            "{{\"t\":\"div\",\"c\":\"bar{}\",\"ch\":[{{\"t\":\"div\",\"c\":\"col\",\"s\":\"height:{}%\"}},{{\"t\":\"div\",\"c\":\"d\",\"txt\":\"{}\"}}]}},",
            if today { " today" } else { "" }, h, lbl
        ));
    }
    bars.pop(); // trailing comma

    let mut rows = String::new();
    for (i, (title, meta, chip, cls)) in SESSIONS.iter().enumerate() {
        rows.push_str(&format!(
            "{{\"t\":\"div\",\"c\":\"row{}\",\"k\":\"s{}\",\"x\":{{\"click\":\"toggle:{}\"}},\"ch\":[\
{{\"t\":\"div\",\"c\":\"tick\",\"txt\":\"{}\"}},\
{{\"t\":\"div\",\"c\":\"meat\",\"ch\":[{{\"t\":\"div\",\"c\":\"name\",\"txt\":\"{}\"}},{{\"t\":\"div\",\"c\":\"meta\",\"txt\":\"{}\"}}]}},\
{{\"t\":\"div\",\"c\":\"chip {}\",\"txt\":\"{}\"}}]}},",
            if done[i] { " done" } else { "" }, i, i,
            if done[i] { "✓" } else { "" }, title, meta, cls, chip
        ));
    }
    rows.pop();

    let doc = format!(
        "{{\"style\":\"{style}\",\"root\":{{\"t\":\"div\",\"c\":\"wrap\",\"ch\":[\
{{\"t\":\"div\",\"c\":\"app\",\"ch\":[\
{{\"t\":\"div\",\"c\":\"top\",\"ch\":[{{\"t\":\"div\",\"c\":\"mark\",\"txt\":\"Nhịp\"}},{{\"t\":\"div\",\"c\":\"sub\",\"txt\":\"Tập luyện · Training\"}}]}},\
{{\"t\":\"div\",\"c\":\"hero\",\"ch\":[\
{{\"t\":\"div\",\"c\":\"lbl\",\"txt\":\"Tuần này · This week\"}},\
{{\"t\":\"div\",\"c\":\"big\",\"ch\":[{{\"t\":\"span\",\"txt\":\"4\"}},{{\"t\":\"small\",\"txt\":\" /5 buổi\"}}]}},\
{{\"t\":\"div\",\"c\":\"bars\",\"ch\":[{bars}]}}]}},\
{{\"t\":\"div\",\"c\":\"sec\",\"ch\":[{{\"t\":\"span\",\"c\":\"h\",\"txt\":\"Hôm nay · Today\"}},{{\"t\":\"span\",\"c\":\"c\",\"txt\":\"{count}/3 xong\"}}]}},\
{rows},\
{{\"t\":\"div\",\"c\":\"strip\",\"ch\":[\
{{\"t\":\"div\",\"c\":\"stat\",\"ch\":[{{\"t\":\"div\",\"c\":\"v\",\"ch\":[{{\"t\":\"span\",\"txt\":\"9\"}},{{\"t\":\"u\",\"txt\":\"🔥 ngày\"}}]}},{{\"t\":\"div\",\"c\":\"lbl\",\"txt\":\"Chuỗi\"}}]}},\
{{\"t\":\"div\",\"c\":\"stat\",\"ch\":[{{\"t\":\"div\",\"c\":\"v\",\"ch\":[{{\"t\":\"span\",\"txt\":\"38.2\"}},{{\"t\":\"u\",\"txt\":\"km\"}}]}},{{\"t\":\"div\",\"c\":\"lbl\",\"txt\":\"Chạy · tháng\"}}]}},\
{{\"t\":\"div\",\"c\":\"stat\",\"ch\":[{{\"t\":\"div\",\"c\":\"v\",\"ch\":[{{\"t\":\"span\",\"txt\":\"11\"}},{{\"t\":\"u\",\"txt\":\"giờ\"}}]}},{{\"t\":\"div\",\"c\":\"lbl\",\"txt\":\"Tập · tháng\"}}]}}]}}\
]}}]}}}}",
        style = STYLE, bars = bars, rows = rows, count = count
    );
    let _ = view::present(&doc);
}

impl Guest for App {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "nhip view app init");
        render(&load());
        Ok(())
    }

    fn on_event(event: String) {
        let mut done = load();
        if let Some(action) = field(&event, "action") {
            if let Some(idx) = action.strip_prefix("toggle:") {
                if let Ok(i) = idx.parse::<usize>() {
                    if i < 3 {
                        done[i] = !done[i];
                        save(&done);
                    }
                }
            }
        }
        render(&done);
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
