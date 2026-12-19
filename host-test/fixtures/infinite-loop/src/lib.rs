// Spins forever in init. The epoch deadline must stop it.

#[allow(warnings)]
mod bindings;

use bindings::Guest;

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        let mut x: u64 = 0;
        loop {
            x = x.wrapping_add(1);
            std::hint::black_box(x);
        }
    }

    fn on_event(_event: String) {}
}

bindings::export!(Component with_types_in bindings);
