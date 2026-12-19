// Imports `storage` but is meant to be run with a manifest that does NOT grant
// it. The host must refuse to instantiate (unresolved import).

#[allow(warnings)]
mod bindings;

use bindings::pai::os::storage;
use bindings::Guest;

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        storage::put("k", b"v")?;
        Ok(())
    }

    fn on_event(_event: String) {
        let _ = storage::get("k");
    }
}

bindings::export!(Component with_types_in bindings);
