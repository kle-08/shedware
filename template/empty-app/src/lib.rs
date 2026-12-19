// Smallest possible app for the pai:os `app` world. It implements the
// required exports as no-ops; its only job is to prove the WIT contract
// resolves and builds into a component (M0 acceptance).

#[allow(warnings)]
mod bindings;

use bindings::Guest;

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        Ok(())
    }

    fn on_event(_event: String) {}
}

bindings::export!(Component with_types_in bindings);
