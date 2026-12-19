// Report types (serialized to JSON) and the fuzz event generator.

use rand::{Rng, SeedableRng};
use rand_pcg::Pcg64;
use serde::Serialize;

#[derive(Serialize)]
pub struct Report {
    /// True iff the app behaved correctly: instantiated, init ok, no traps,
    /// no schema errors, no limit violations. The host process itself never
    /// crashes regardless of this flag.
    pub ok: bool,
    pub app_id: String,
    pub version: String,
    pub granted: Granted,
    pub instantiation: StepOutcome,
    pub init: Option<StepOutcome>,
    pub events: Vec<EventOutcome>,
    pub renders: Vec<RenderRecord>,
    pub notifications: Vec<NotifyRecord>,
    pub logs: Vec<LogRecord>,
    /// Frames presented via canvas.present (tier "canvas").
    pub frames: usize,
    /// Categorized faults the host caught (empty on a clean run).
    pub faults: Vec<String>,
}

#[derive(Serialize)]
pub struct Granted {
    pub storage: bool,
    pub notify: bool,
    /// ui and log are always available.
    pub ui: bool,
    pub log: bool,
}

#[derive(Serialize, Debug)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StepOutcome {
    Ok,
    /// App returned Err(string) from a result.
    Error { message: String },
    /// App trapped (including epoch timeout and limit traps).
    Trap { message: String },
}

#[derive(Serialize)]
pub struct EventOutcome {
    pub index: usize,
    pub outcome: StepOutcome,
}

#[derive(Serialize)]
pub struct RenderRecord {
    /// "init" or the event index as a string.
    pub during: String,
    pub bytes: usize,
    pub accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct NotifyRecord {
    pub during: String,
    pub title: String,
    pub body: String,
}

#[derive(Serialize)]
pub struct LogRecord {
    pub during: String,
    pub level: String,
    pub message: String,
}

/// Generates N event payload strings: a mix of well-formed events, malformed
/// JSON, oversized strings, and noise. Deterministic for a given seed.
pub fn generate_fuzz_events(n: u32, seed: u64) -> Vec<String> {
    let mut rng = Pcg64::seed_from_u64(seed);
    let mut out = Vec::with_capacity(n as usize);
    for i in 0..n {
        let pick = rng.gen_range(0..6);
        let s = match pick {
            0 => format!(
                r#"{{"card_id":"c{}","action_id":"a{}","ts":"2026-11-02T08:00:00Z"}}"#,
                rng.gen_range(0..50),
                rng.gen_range(0..50)
            ),
            1 => format!(
                r#"{{"source":"audio","event":"{}","index":{}}}"#,
                ["started", "progress", "paused", "ended", "skip"][rng.gen_range(0..5)],
                rng.gen_range(0..1000)
            ),
            2 => "{ this is not valid json ]".to_string(),
            3 => {
                let len = rng.gen_range(0..2000);
                let noise: String = (0..len)
                    .map(|_| char::from(rng.gen_range(32u8..127)))
                    .collect();
                noise
            }
            4 => {
                // Oversized payload.
                let len = rng.gen_range(300_000..400_000);
                format!(r#"{{"card_id":"big","action_id":"{}"}}"#, "x".repeat(len))
            }
            _ => format!("{}", i),
        };
        out.push(s);
    }
    out
}
