// Fixture app for the browser tests (host-web/e2e/fixtures/apps/gate-play): a view app a test can PRESS, and
// one that deliberately emits what a hostile app would — a <script>, inline event handlers, a javascript: URL,
// an <iframe>, a link, a remote url() in a style, a file input. The shell's view renderer must drop every one
// of them; the test looks at what reached the screen. Not an example to copy. No capabilities, English.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::string::{String, ToString};
use bindings::pai::os::view;
use bindings::Guest;
use core::sync::atomic::{AtomicU32, Ordering};
use pai_sdk::{doc, el, ev_action, ev_value, Node};

static COUNT: AtomicU32 = AtomicU32::new(0);
static mut ECHO: Option<String> = None;

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.wrap{min-height:100vh;background:#ffffff;color:#14161a;font-family:system-ui,sans-serif;padding:18px}\
.h{font-size:20px;font-weight:800;margin:0 0 12px}\
.row{display:flex;gap:8px;align-items:center;margin-bottom:10px}\
.btn{padding:8px 14px;border:0;border-radius:8px;background:#2f30d6;color:#fff;font-weight:700;cursor:pointer}\
.in{padding:8px 10px;border:1px solid #c9ccd3;border-radius:8px;font-size:14px}\
.count,.echo{font-size:16px;font-weight:700}";

// What a hostile app would try. Each is a raw node: the builder would not write them.
const HOSTILE: [&str; 7] = [
    r#"{"t":"script","txt":"window.__pwned='script'"}"#,
    r#"{"t":"div","c":"h-attr","a":{"onclick":"window.__pwned='onclick'","onmouseover":"window.__pwned='over'"},"txt":"handlers"}"#,
    r#"{"t":"img","c":"h-img","a":{"src":"javascript:window.__pwned='src'","onerror":"window.__pwned='onerror'","alt":"x"}}"#,
    r#"{"t":"iframe","c":"h-frame","a":{"src":"https://example.com/"}}"#,
    r#"{"t":"a","c":"h-link","a":{"href":"javascript:window.__pwned='href'"},"txt":"link"}"#,
    r#"{"t":"div","c":"h-css","s":"color:red;background:url(https://evil.example/x.png)","txt":"style"}"#,
    r#"{"t":"input","c":"h-file","a":{"type":"file","name":"f"}}"#,
];

#[allow(static_mut_refs)]
fn render() {
    let n = COUNT.load(Ordering::Relaxed);
    let echo = unsafe { ECHO.clone() }.unwrap_or_default();
    let mut root = el("div")
        .class("wrap")
        .child(el("h1").class("h").text("Gate Play"))
        .child(
            el("div")
                .class("row")
                .child(el("button").class("btn").attr("data-act", "inc").on("click", "inc").text("Add one"))
                .child(el("div").class("count").text(&alloc::format!("Count: {n}"))),
        )
        .child(
            el("div")
                .class("row")
                .child(el("input").class("in").attr("name", "text").attr("placeholder", "Type here"))
                .child(el("button").class("btn").attr("data-act", "echo").on("click", "echo").text("Echo"))
                .child(el("div").class("echo").text(&alloc::format!("You typed: {echo}"))),
        );
    for h in HOSTILE {
        root = root.child(Node::raw(h));
    }
    let _ = view::present(&doc(STYLE, &root));
}

struct App;

impl Guest for App {
    fn init() -> Result<(), String> {
        render();
        Ok(())
    }

    #[allow(static_mut_refs)]
    fn on_event(event: String) {
        let ev = match pai_sdk::parse(&event) {
            Some(j) => j,
            None => return,
        };
        let action = ev_action(&ev);
        if action == "inc" {
            COUNT.fetch_add(1, Ordering::Relaxed);
        } else if action == "echo" {
            let text = ev_value(&ev, "text").unwrap_or_default();
            unsafe { ECHO = Some(text.trim().to_string()) };
        }
        render();
    }
}

bindings::export!(App with_types_in bindings);
