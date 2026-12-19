// Tries to allocate far past the memory limit in init. The StoreLimits
// memory_size cap must deny growth; the allocation then fails (trap), and the
// host must stay up.

#[allow(warnings)]
mod bindings;

use bindings::Guest;

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        let size = 256 * 1024 * 1024;
        let v = vec![7u8; size];
        std::hint::black_box(&v);
        Ok(())
    }

    fn on_event(_event: String) {}
}

bindings::export!(Component with_types_in bindings);
