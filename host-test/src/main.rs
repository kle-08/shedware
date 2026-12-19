// host-test — native test host for pai:os apps (M1).
//
// Loads a bundle (manifest.toml + app.wasm), links ONLY the interfaces granted
// by the manifest's capabilities, runs the app under strict limits (epoch time
// bound; StoreLimits with memories = 1), validates every ui.render output
// against cards.schema.json, and prints a JSON report.

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use host_test::{host, report};
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "host-test", about = "Native test host for pai:os apps")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run an app over a list of events and report what it rendered.
    Run {
        /// Bundle directory (contains manifest.toml and app.wasm).
        bundle: PathBuf,
        /// JSON file: an array of event objects delivered to on-event.
        #[arg(long)]
        events: Option<PathBuf>,
        #[arg(long, default_value_t = 1000)]
        timeout_ms: u64,
        #[arg(long, default_value_t = 64)]
        memory_mb: u32,
    },
    /// Feed N generated events to the app; the host must never crash.
    Fuzz {
        bundle: PathBuf,
        #[arg(long, default_value_t = 200)]
        n: u32,
        #[arg(long, default_value_t = 1337)]
        seed: u64,
        #[arg(long, default_value_t = 1000)]
        timeout_ms: u64,
        #[arg(long, default_value_t = 64)]
        memory_mb: u32,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let report = match cli.cmd {
        Cmd::Run { bundle, events, timeout_ms, memory_mb } => {
            let evs = match events {
                Some(p) => {
                    let text = std::fs::read_to_string(&p)
                        .with_context(|| format!("reading events file {}", p.display()))?;
                    let v: serde_json::Value = serde_json::from_str(&text)
                        .context("events file must be JSON")?;
                    let items = match v {
                        serde_json::Value::Array(items) => items,
                        other => vec![other],
                    };
                    items
                        .iter()
                        .map(|it| serde_json::to_string(it).unwrap())
                        .collect::<Vec<String>>()
                }
                None => vec![],
            };
            host::run(&bundle, host::Limits { timeout_ms, memory_mb }, &evs)?
        }
        Cmd::Fuzz { bundle, n, seed, timeout_ms, memory_mb } => {
            let evs = report::generate_fuzz_events(n, seed);
            host::run(&bundle, host::Limits { timeout_ms, memory_mb }, &evs)?
        }
    };

    println!("{}", serde_json::to_string_pretty(&report)?);
    // Non-zero exit if the app misbehaved in a way the host caught, so CI/tests
    // can assert on it; the host itself never crashes.
    std::process::exit(if report.ok { 0 } else { 1 });
}
