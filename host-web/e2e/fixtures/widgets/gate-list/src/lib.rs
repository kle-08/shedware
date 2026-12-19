// Fixture widget for the skin gate: a list tile that paints its own opaque card, like most real widgets.
// Static, English, no capabilities. Source of host-web/e2e/fixtures/widgets/gate-list.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::string::String;
use bindings::pai::os::view;
use bindings::Guest;
use pai_sdk::{doc, el};

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.w{height:100vh;background:#1d2733;color:#eef2f6;font-family:system-ui,sans-serif;padding:14px 16px}\
.k{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#9fb0c2;margin-bottom:8px}\
.r{display:flex;justify-content:space-between;font-size:14px;padding:6px 0;border-bottom:1px solid #2e3b4a}\
.t{color:#9fb0c2}";

struct App;

impl Guest for App {
    fn init() -> Result<(), String> {
        let mut list = el("div").class("w").child(el("div").class("k").text("Today"));
        for (what, when) in [("Design review", "09:30"), ("Call with Acme", "11:00"), ("Send invoice", "15:00")] {
            list = list.child(el("div").class("r").child(el("span").text(what)).child(el("span").class("t").text(when)));
        }
        let _ = view::present(&doc(STYLE, &list));
        Ok(())
    }
    fn on_event(_event: String) {}
}

bindings::export!(App with_types_in bindings);
