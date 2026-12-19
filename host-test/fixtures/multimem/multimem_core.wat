;; Core module for the pai:os `app` world that declares TWO linear memories.
;; StoreLimits with memories = 1 must reject this at instantiation (audit F3).
;; init returns a pointer to a zeroed result area => ok. on-event is a no-op.
;; cabi_realloc is a trivial bump allocator (required so the host can pass the
;; event string in, though instantiation should fail before that).
(module
  (memory (export "memory") 1)   ;; memory 0 — canonical
  (memory 1)                     ;; memory 1 — the extra one that must be rejected
  (global $bump (mut i32) (i32.const 16))

  (func (export "init") (result i32)
    i32.const 0)                 ;; &[disc=0, ...] => result::ok

  (func (export "on-event") (param i32 i32))

  (func (export "cabi_realloc") (param i32 i32 i32 i32) (result i32)
    (local $ptr i32)
    global.get $bump
    local.set $ptr
    global.get $bump
    local.get 3
    i32.add
    global.set $bump
    local.get $ptr)
)
