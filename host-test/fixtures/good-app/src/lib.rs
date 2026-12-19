#[allow(warnings)]
mod bindings;

use bindings::pai::os::{log, notify, storage, ui};
use bindings::Guest;

struct Component;

// Static card trees: no `format!`/`String` building, so this app imports only
// pai:os (no WASI) and runs in the browser host with just those imports.
const HELLO: &str = r#"{"type":"screen","cards":[{"id":"hello","type":"info","title":"Xin chào 👋","body":"App mẫu đang chạy trong WASM. Bấm để gửi một sự kiện về app.","status":"ok","actions":[{"id":"greet","label":"Chào lại","kind":"primary"}]}]}"#;
const TAPPED: &str = r#"{"type":"screen","cards":[{"id":"hello","type":"info","title":"Đã nhận sự kiện ✅","body":"App nhận on-event, đọc storage và gửi thông báo. Bấm tiếp để lặp lại.","status":"ok","actions":[{"id":"greet","label":"Bấm nữa","kind":"primary"}]}]}"#;

impl Guest for Component {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "init");
        storage::put("greeting", b"xin chao")?;
        ui::render(HELLO)?;
        Ok(())
    }

    fn on_event(event: String) {
        let _ = storage::get("greeting");
        let _ = ui::render(TAPPED);
        notify::post("Sự kiện", &event, None);
    }
}

bindings::export!(Component with_types_in bindings);
