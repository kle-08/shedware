// Renders a card tree larger than the 256 KiB boundary. The host must return
// an error to the app (not crash); the app handles it gracefully.

#[allow(warnings)]
mod bindings;

use bindings::pai::os::{log, ui};
use bindings::Guest;

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        let body = "a".repeat(300_000);
        let tree = format!(
            r#"{{"type":"screen","cards":[{{"id":"x","type":"info","title":"big","body":"{body}"}}]}}"#
        );
        match ui::render(&tree) {
            Ok(()) => log::write(log::Level::Warn, "oversized tree unexpectedly accepted"),
            Err(e) => log::write(log::Level::Info, &format!("render rejected: {e}")),
        }
        Ok(())
    }

    fn on_event(_event: String) {}
}

bindings::export!(Component with_types_in bindings);
