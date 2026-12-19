// M1 acceptance tests. Requires fixtures/bundles/* (run fixtures/assemble.sh).

use host_test::host::{run, Limits};
use host_test::report::StepOutcome;
use std::path::PathBuf;
use std::time::Instant;

fn bundle(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("fixtures/bundles")
        .join(name)
}

fn limits() -> Limits {
    Limits { timeout_ms: 1000, memory_mb: 64 }
}

#[test]
fn good_app_runs_and_renders() {
    let ev = vec![r#"{"card_id":"c","action_id":"a","ts":"2026-11-02T08:00:00Z"}"#.to_string()];
    let r = run(&bundle("good-app"), limits(), &ev).unwrap();
    assert!(r.ok, "faults: {:?}", r.faults);
    assert!(matches!(r.instantiation, StepOutcome::Ok));
    assert!(matches!(r.init, Some(StepOutcome::Ok)));
    assert!(r.renders.iter().any(|x| x.accepted), "no accepted render");
    assert!(!r.notifications.is_empty(), "no notification recorded");
    assert!(r.granted.storage && r.granted.notify);
}

#[test]
fn ungranted_import_fails_instantiation() {
    let r = run(&bundle("needs-storage"), limits(), &[]).unwrap();
    assert!(!r.ok);
    assert!(
        r.faults.iter().any(|f| f == "missing_import"),
        "faults: {:?}",
        r.faults
    );
    assert!(matches!(r.instantiation, StepOutcome::Error { .. }));
    assert!(r.init.is_none());
    assert!(!r.granted.storage);
}

#[test]
fn infinite_loop_stopped_within_budget() {
    let start = Instant::now();
    let r = run(&bundle("infinite-loop"), limits(), &[]).unwrap();
    let elapsed = start.elapsed();
    assert!(
        matches!(r.init, Some(StepOutcome::Trap { .. })),
        "init: {:?}",
        r.init
    );
    if let Some(StepOutcome::Trap { message }) = &r.init {
        assert!(message.contains("timeout"), "message: {message}");
    }
    assert!(
        elapsed.as_millis() <= 1500,
        "took {}ms (budget 1000ms, cap 1500ms)",
        elapsed.as_millis()
    );
    assert!(!r.ok);
}

#[test]
fn over_allocation_rejected() {
    let r = run(&bundle("big-memory"), limits(), &[]).unwrap();
    assert!(!r.ok, "faults: {:?}", r.faults);
    // Growth past the limit makes the allocation fail; init must not succeed.
    assert!(
        !matches!(r.init, Some(StepOutcome::Ok)),
        "init: {:?}",
        r.init
    );
}

#[test]
fn multi_memory_rejected() {
    let r = run(&bundle("multimem"), limits(), &[]).unwrap();
    assert!(!r.ok);
    assert!(
        r.faults
            .iter()
            .any(|f| f == "limit_error" || f == "instantiation_error"),
        "faults: {:?}",
        r.faults
    );
    assert!(matches!(r.instantiation, StepOutcome::Error { .. }));
}

#[test]
fn oversized_tree_errors_without_crash() {
    let r = run(&bundle("big-tree"), limits(), &[]).unwrap();
    let rec = r
        .renders
        .iter()
        .find(|x| !x.accepted)
        .expect("expected a rejected render");
    assert!(
        rec.error.as_deref().unwrap_or("").contains("too large"),
        "error: {:?}",
        rec.error
    );
    assert!(rec.bytes > 262_144, "bytes: {}", rec.bytes);
    assert!(r.faults.iter().any(|f| f == "limit_error"));
}

#[test]
fn fuzz_never_crashes_host() {
    let events = host_test::report::generate_fuzz_events(200, 1337);
    // A returned report (vs. a panic/abort) proves the host survived all events.
    let r = run(&bundle("good-app"), limits(), &events).unwrap();
    assert_eq!(r.app_id, "good-app");
    assert_eq!(r.events.len(), 200);
}
