// Fixture widget for the skin gate: a figure tile that paints its own opaque card, like most real widgets.
// Static, English, no capabilities. Source of host-web/e2e/fixtures/widgets/gate-stat.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::string::String;
use bindings::pai::os::view;
use bindings::Guest;
use pai_sdk::{doc, el};

const STYLE: &str = "body{margin:0}*{box-sizing:border-box}\
.w{height:100vh;background:#ffffff;color:#14161a;font-family:system-ui,sans-serif;padding:14px 16px;display:flex;flex-direction:column;justify-content:space-between}\
.k{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#6a6f78}\
.v{font-size:40px;font-weight:800;letter-spacing:-.02em}\
.s{font-size:13px;color:#2f7a4f;font-weight:600}";

struct App;

impl Guest for App {
    fn init() -> Result<(), String> {
        let root = el("div")
            .class("w")
            .child(el("div").class("k").text("Unpaid invoices"))
            .child(el("div").class("v").text("$4,280"))
            .child(el("div").class("s").text("3 clients · 1 overdue"));
        let _ = view::present(&doc(STYLE, &root));
        Ok(())
    }
    fn on_event(_event: String) {}
}

bindings::export!(App with_types_in bindings);
