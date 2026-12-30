// Core host: WIT bindings, host-side implementations of the imported
// interfaces, limits, and the run loop.

use anyhow::{Context, Result};
use std::collections::BTreeMap;
use std::path::Path;
use wasmtime::component::{Component, HasSelf, Linker};
use wasmtime::{Config, Engine, Store, StoreLimits, StoreLimitsBuilder};
use wasmtime_wasi::{ResourceTable, WasiCtx, WasiCtxBuilder, WasiCtxView, WasiView};

use wasmtime_wasi_http::{RequestOptions, WasiBody, WasiHttpCtx, WasiHttpCtxView, WasiHttpHooks, WasiHttpView};

use crate::bundle;
use crate::report::*;

wasmtime::component::bindgen!({
    world: "app",
    path: "../contracts/wit",
});

use pai::os::log::Level;
use pai::os::storage::ListPage;

// Boundary limits — must match the doc-comments in contracts/wit/world.wit.
const TREE_MAX: usize = 262_144;
const VALUE_MAX: usize = 65_536;
const TOTAL_MAX: usize = 5_242_880;
const LIST_LIMIT: u32 = 1000;
const NOTIFY_TITLE_MAX: usize = 200;
const NOTIFY_BODY_MAX: usize = 2000;
const LOG_MAX: usize = 8192;
const SCRATCH_MAX: usize = 1_048_576;

pub struct Limits {
    pub timeout_ms: u64,
    pub memory_mb: u32,
}

struct State {
    limits: StoreLimits,
    // Sealed WASI: the language runtime substrate with no ambient authority
    // (no preopened dirs, empty env, no stdio). Real authority stays in the
    // pai:os interfaces, gated by capabilities.
    wasi: WasiCtx,
    table: ResourceTable,
    // wasi:http, for the engine inside a JS app. Linked so such an app can be instantiated and fuzzed at all;
    // every outgoing request is refused (NoHttp below).
    http: WasiHttpCtx,
    no_http: NoHttp,
    storage: BTreeMap<String, Vec<u8>>,
    storage_bytes: usize,
    scratch: BTreeMap<String, String>,
    scratch_bytes: usize,
    cards_validator: jsonschema::Validator,
    view_validator: jsonschema::Validator,
    during: String,
    renders: Vec<RenderRecord>,
    notifications: Vec<NotifyRecord>,
    logs: Vec<LogRecord>,
    schema_error: bool,
    limit_error: bool,
    frames: usize,
}

/// The test host's answer to any outgoing HTTP request: no. An app reaches the network only through the
/// OS's `net` capability, never by itself — and a fuzz run reaches nothing at all.
struct NoHttp;

impl WasiHttpHooks for NoHttp {
    fn is_supported_scheme(&mut self, _scheme: &http::uri::Scheme) -> bool {
        false
    }

    fn send_request(
        &mut self,
        _request: http::Request<WasiBody>,
        _options: Option<RequestOptions>,
        _fut: Box<dyn std::future::Future<Output = Result<(), wasmtime_wasi_http::Error>> + Send>,
    ) -> Box<
        dyn std::future::Future<
                Output = Result<(
                    http::Response<WasiBody>,
                    Box<dyn std::future::Future<Output = Result<(), wasmtime_wasi_http::Error>> + Send>,
                ), wasmtime_wasi_http::Error>,
            > + Send,
    > {
        Box::new(async { Err(wasmtime_wasi_http::Error::DestinationIpProhibited) })
    }
}

impl WasiHttpView for State {
    fn http(&mut self) -> WasiHttpCtxView<'_> {
        WasiHttpCtxView {
            ctx: &mut self.http,
            table: &mut self.table,
            hooks: &mut self.no_http,
        }
    }
}

impl WasiView for State {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

fn truncate_bytes(s: &mut String, max: usize) {
    if s.len() <= max {
        return;
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
}

impl pai::os::ui::Host for State {
    fn render(&mut self, tree: String) -> Result<(), String> {
        let bytes = tree.len();
        if bytes > TREE_MAX {
            let msg = format!("tree too large: {bytes} > {TREE_MAX} bytes");
            self.limit_error = true;
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: false,
                error: Some(msg.clone()),
            });
            return Err(msg);
        }
        let value: serde_json::Value = match serde_json::from_str(&tree) {
            Ok(v) => v,
            Err(e) => {
                let msg = format!("invalid JSON: {e}");
                self.schema_error = true;
                self.renders.push(RenderRecord {
                    during: self.during.clone(),
                    bytes,
                    accepted: false,
                    error: Some(msg.clone()),
                });
                return Err(msg);
            }
        };
        if self.cards_validator.is_valid(&value) {
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: true,
                error: None,
            });
            Ok(())
        } else {
            let errs: Vec<String> = self
                .cards_validator
                .iter_errors(&value)
                .map(|e| e.to_string())
                .take(5)
                .collect();
            let msg = format!("schema: {}", errs.join("; "));
            self.schema_error = true;
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: false,
                error: Some(msg.clone()),
            });
            Err(msg)
        }
    }
}

impl pai::os::view::Host for State {
    // Mirrors ui::render: bound the size, parse JSON, validate against the view
    // schema. A view app that emits a malformed/oversize view is caught here at
    // fuzz time (schema_error/limit_error feed the fault report), exactly like a
    // bad card tree — the pre-install safety net (docs/view-layer.md section 1).
    fn present(&mut self, doc: String) -> Result<(), String> {
        let bytes = doc.len();
        if bytes > TREE_MAX {
            let msg = format!("view too large: {bytes} > {TREE_MAX} bytes");
            self.limit_error = true;
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: false,
                error: Some(msg.clone()),
            });
            return Err(msg);
        }
        let value: serde_json::Value = match serde_json::from_str(&doc) {
            Ok(v) => v,
            Err(e) => {
                let msg = format!("invalid JSON: {e}");
                self.schema_error = true;
                self.renders.push(RenderRecord {
                    during: self.during.clone(),
                    bytes,
                    accepted: false,
                    error: Some(msg.clone()),
                });
                return Err(msg);
            }
        };
        if self.view_validator.is_valid(&value) {
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: true,
                error: None,
            });
            Ok(())
        } else {
            let errs: Vec<String> = self
                .view_validator
                .iter_errors(&value)
                .map(|e| e.to_string())
                .take(5)
                .collect();
            let msg = format!("schema: {}", errs.join("; "));
            self.schema_error = true;
            self.renders.push(RenderRecord {
                during: self.during.clone(),
                bytes,
                accepted: false,
                error: Some(msg.clone()),
            });
            Err(msg)
        }
    }
}

impl pai::os::storage::Host for State {
    fn get(&mut self, key: String) -> Result<Option<Vec<u8>>, String> {
        Ok(self.storage.get(&key).cloned())
    }

    fn put(&mut self, key: String, value: Vec<u8>) -> Result<(), String> {
        if value.len() > VALUE_MAX {
            self.limit_error = true;
            return Err(format!("value too large: {} > {VALUE_MAX}", value.len()));
        }
        let prev = self.storage.get(&key).map(|v| v.len()).unwrap_or(0);
        let new_total = self.storage_bytes - prev + value.len();
        if new_total > TOTAL_MAX {
            self.limit_error = true;
            return Err(format!("storage quota exceeded: {new_total} > {TOTAL_MAX}"));
        }
        self.storage_bytes = new_total;
        self.storage.insert(key, value);
        Ok(())
    }

    fn delete(&mut self, key: String) -> Result<(), String> {
        if let Some(v) = self.storage.remove(&key) {
            self.storage_bytes -= v.len();
        }
        Ok(())
    }

    fn list_keys(
        &mut self,
        prefix: String,
        cursor: Option<String>,
        limit: u32,
    ) -> Result<ListPage, String> {
        let lim = limit.min(LIST_LIMIT) as usize;
        let mut keys: Vec<String> = self
            .storage
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        keys.sort();
        let start = match &cursor {
            Some(c) => keys.iter().position(|k| k > c).unwrap_or(keys.len()),
            None => 0,
        };
        let page: Vec<String> = keys.iter().skip(start).take(lim).cloned().collect();
        let next = if start + page.len() < keys.len() {
            page.last().cloned()
        } else {
            None
        };
        Ok(ListPage { keys: page, cursor: next })
    }
}

// Per-app UI-state store (narrowed successor to storage).
impl pai::os::scratch::Host for State {
    fn get(&mut self, key: String) -> Result<Option<String>, String> {
        Ok(self.scratch.get(&key).cloned())
    }
    fn set(&mut self, key: String, value: String) -> Result<(), String> {
        if value.len() > VALUE_MAX {
            self.limit_error = true;
            return Err(format!("value too large: {} > {VALUE_MAX}", value.len()));
        }
        let prev = self.scratch.get(&key).map(|v| v.len()).unwrap_or(0);
        let new_total = self.scratch_bytes - prev + value.len();
        if new_total > SCRATCH_MAX {
            self.limit_error = true;
            return Err(format!("scratch quota exceeded: {new_total} > {SCRATCH_MAX}"));
        }
        self.scratch_bytes = new_total;
        self.scratch.insert(key, value);
        Ok(())
    }
    fn delete(&mut self, key: String) -> Result<(), String> {
        if let Some(v) = self.scratch.remove(&key) {
            self.scratch_bytes -= v.len();
        }
        Ok(())
    }
}

// Shared entity store. In host-test these are inert stubs so a data-app instantiates
// and fuzzes without trapping; the REAL store is the orchestrator (the browser host
// forwards `data` calls to it). host-test only checks the app doesn't crash.
impl pai::os::data::Host for State {
    fn query(&mut self, _filter: String) -> Result<String, String> {
        Ok("{\"items\":[],\"cursor\":null}".to_string())
    }
    fn get(&mut self, _id: String) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn commit(&mut self, _ops: String) -> Result<String, String> {
        Ok("{\"results\":[]}".to_string())
    }
    fn subscribe(&mut self, _filter: String) -> Result<String, String> {
        Ok("{}".to_string())
    }
}

// Host-mediated LLM. In host-test this is an inert stub: `ask` returns a request-id
// and no answer event is delivered, so an ai-app instantiates and fuzzes without
// trapping. The real call is the orchestrator's (provider + vault).
impl pai::os::ai::Host for State {
    fn ask(&mut self, _prompt: String) -> Result<String, String> {
        Ok("ai-req-test".to_string())
    }
}

impl pai::os::net::Host for State {
    // host-test stubs the network: returns a request-id like the real host; the
    // actual fetch is the orchestrator's job (net.mjs). Keeps fuzz deterministic.
    fn get(&mut self, _url: String) -> Result<String, String> {
        Ok("net-req-test".to_string())
    }
    // Same stub for a request with a method, headers and a body: nothing is sent from the fuzz host.
    fn request(&mut self, req: String) -> Result<String, String> {
        if req.len() > 300_000 {
            return Err(format!("request too large: {} > 300000", req.len()));
        }
        Ok("net-req-test".to_string())
    }
}

impl pai::os::files::Host for State {
    // host-test stubs blob storage: each op returns a request-id like the real host;
    // the actual R2 op is the orchestrator's job (file.mjs). Keeps fuzz deterministic.
    fn put(&mut self, _key: String, _content: String) -> Result<String, String> {
        Ok("file-req-test".to_string())
    }
    fn get(&mut self, _key: String) -> Result<String, String> {
        Ok("file-req-test".to_string())
    }
    fn delete(&mut self, _key: String) -> Result<String, String> {
        Ok("file-req-test".to_string())
    }
    fn list_keys(&mut self, _prefix: String) -> Result<String, String> {
        Ok("file-req-test".to_string())
    }
    fn request_upload(&mut self, _prompt: String) -> Result<String, String> {
        // No device picker in the native fuzz harness — return a request-id like the real host.
        Ok("file-req-test".to_string())
    }
    fn request_photo(&mut self, _prompt: String) -> Result<String, String> {
        // No camera in the native fuzz harness — return a request-id like the real host.
        Ok("file-req-test".to_string())
    }
}

// The five interfaces below were not linked at all: an app that imports one of them failed to instantiate
// here ("missing_import"), which the fuzz gate does not count as a fault — so those apps were never fuzzed
// (AUDIT.md B14). They are stubbed like `files`: an async op returns a request id as the real host does (the
// result would arrive later through on-event, which the fuzzer drives with its own events); a synchronous op
// answers as an OS with nothing mounted or approved would.
impl pai::os::bucket::Host for State {
    fn get(&mut self, _key: String) -> Result<String, String> {
        Ok("bucket-req-test".to_string())
    }
    fn list_keys(&mut self, _prefix: String) -> Result<String, String> {
        Ok("bucket-req-test".to_string())
    }
    fn put(&mut self, _key: String, _content: String, _content_type: String) -> Result<String, String> {
        Ok("bucket-req-test".to_string())
    }
}

impl pai::os::player::Host for State {
    // No media element in the native harness: accept the control calls, as a mounted player slot would.
    fn play(&mut self, _key: String) -> Result<(), String> {
        Ok(())
    }
    fn pause(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn resume(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn seek(&mut self, _seconds: f64) -> Result<(), String> {
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn set_rate(&mut self, rate: f64) -> Result<(), String> {
        // Two decimals, as the other hosts: a stepped 0.1 arrives as 3.0000000000000004.
        if (0.5..=3.0).contains(&((rate * 100.0).round() / 100.0)) {
            Ok(())
        } else {
            Err("rate must be between 0.5 and 3".to_string())
        }
    }
}

impl pai::os::connector::Host for State {
    fn request(&mut self, _connector: String, _op: String) -> Result<String, String> {
        Ok("connector-req-test".to_string())
    }
}

impl pai::os::context::Host for State {
    // No pack has been approved in the harness: the documented answer for that is the empty string.
    fn get(&mut self) -> Result<String, String> {
        Ok(String::new())
    }
}

impl pai::os::location::Host for State {
    fn request(&mut self) -> Result<String, String> {
        Ok("location-req-test".to_string())
    }
}

impl pai::os::notify::Host for State {
    fn post(&mut self, title: String, body: String, _card_id: Option<String>) {
        let mut t = title;
        let mut b = body;
        truncate_bytes(&mut t, NOTIFY_TITLE_MAX);
        truncate_bytes(&mut b, NOTIFY_BODY_MAX);
        self.notifications.push(NotifyRecord {
            during: self.during.clone(),
            title: t,
            body: b,
        });
    }
}

impl pai::os::canvas::Host for State {
    fn present(&mut self, scene: String) {
        // host-test just bounds the frame size and counts it; the real renderer
        // is the web/native host.
        if scene.len() <= TREE_MAX {
            self.frames += 1;
        } else {
            self.limit_error = true;
        }
    }
}

impl pai::os::log::Host for State {
    fn write(&mut self, level: Level, message: String) {
        let mut m = message;
        truncate_bytes(&mut m, LOG_MAX);
        let lvl = match level {
            Level::Debug => "debug",
            Level::Info => "info",
            Level::Warn => "warn",
            Level::Error => "error",
        };
        self.logs.push(LogRecord {
            during: self.during.clone(),
            level: lvl.to_string(),
            message: m,
        });
    }
}

fn trap_msg(e: &wasmtime::Error) -> String {
    if let Some(t) = e.downcast_ref::<wasmtime::Trap>() {
        if matches!(t, wasmtime::Trap::Interrupt) {
            return "timeout (epoch deadline exceeded)".to_string();
        }
        return format!("trap: {t:?}");
    }
    format!("{e:#}")
}

pub fn run(dir: &Path, limits: Limits, events: &[String]) -> Result<Report> {
    let b = bundle::load(dir)?;
    let storage_on = b.manifest.capabilities.storage_granted();
    let notify_on = b.manifest.capabilities.notify;

    let mut cfg = Config::new();
    cfg.epoch_interruption(true);
    let engine = Engine::new(&cfg)?;

    let tick_ms = 250u64;
    let deadline_ticks = limits.timeout_ms.div_ceil(tick_ms).max(1);
    {
        let engine = engine.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(tick_ms));
            engine.increment_epoch();
        });
    }

    let schema: serde_json::Value =
        serde_json::from_str(include_str!("../../contracts/schema/cards.schema.json"))
            .context("parsing embedded cards schema")?;
    let validator = jsonschema::validator_for(&schema)
        .map_err(|e| anyhow::anyhow!("compiling cards schema: {e}"))?;
    let view_schema: serde_json::Value =
        serde_json::from_str(include_str!("../../contracts/schema/view.schema.json"))
            .context("parsing embedded view schema")?;
    let view_validator = jsonschema::validator_for(&view_schema)
        .map_err(|e| anyhow::anyhow!("compiling view schema: {e}"))?;

    let state = State {
        limits: StoreLimitsBuilder::new()
            .memory_size(limits.memory_mb as usize * 1024 * 1024)
            .memories(1)
            .tables(8)
            .table_elements(100_000)
            .instances(16)
            .build(),
        wasi: WasiCtxBuilder::new().build(),
        table: ResourceTable::new(),
        http: WasiHttpCtx::new(),
        no_http: NoHttp,
        storage: BTreeMap::new(),
        storage_bytes: 0,
        scratch: BTreeMap::new(),
        scratch_bytes: 0,
        cards_validator: validator,
        view_validator,
        during: "init".to_string(),
        renders: vec![],
        notifications: vec![],
        logs: vec![],
        schema_error: false,
        limit_error: false,
        frames: 0,
    };

    let mut store = Store::new(&engine, state);
    store.limiter(|s| &mut s.limits);

    let component = Component::from_binary(&engine, &b.wasm)
        .map_err(|e| anyhow::anyhow!("loading app.wasm as a component: {e}"))?;

    let mut linker: Linker<State> = Linker::new(&engine);
    // Sealed WASI substrate for std-based apps (no real filesystem/net/env).
    wasmtime_wasi::p2::add_to_linker_sync(&mut linker)?;
    // wasi:http only (the rest of WASI is linked just above): present for JS apps, refusing every request.
    wasmtime_wasi_http::p2::add_only_http_to_linker_sync(&mut linker)?;
    pai::os::ui::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    // `view` is always available (like `ui`); the manifest `tier` selects it.
    pai::os::view::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    pai::os::log::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    if storage_on {
        pai::os::storage::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if notify_on {
        pai::os::notify::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.canvas {
        pai::os::canvas::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.scratch_granted() {
        pai::os::scratch::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.data_granted() {
        pai::os::data::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.ai_granted() {
        pai::os::ai::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.net_granted() {
        pai::os::net::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.files_granted() {
        pai::os::files::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.bucket_granted() {
        pai::os::bucket::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.player_granted() {
        pai::os::player::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.connector_granted() {
        pai::os::connector::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.context_granted() {
        pai::os::context::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }
    if b.manifest.capabilities.location_granted() {
        pai::os::location::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s)?;
    }

    let granted = Granted {
        storage: storage_on,
        notify: notify_on,
        ui: true,
        log: true,
    };
    let mut faults: Vec<String> = vec![];

    store.set_epoch_deadline(deadline_ticks);
    let app = match App::instantiate(&mut store, &component, &linker) {
        Ok(a) => a,
        Err(e) => {
            let message = format!("{e:#}");
            let lower = message.to_lowercase();
            // Classify the two instantiation failures M1 cares about: an
            // ungranted import, and the multi-memory limit (audit F3).
            let fault = if lower.contains("import") {
                "missing_import"
            } else if lower.contains("memor") {
                "limit_error"
            } else {
                "instantiation_error"
            };
            faults.push(fault.to_string());
            return Ok(Report {
                ok: false,
                app_id: b.manifest.id,
                version: b.manifest.version,
                granted,
                instantiation: StepOutcome::Error { message },
                init: None,
                events: vec![],
                renders: vec![],
                notifications: vec![],
                logs: vec![],
                frames: 0,
                faults,
            });
        }
    };

    store.set_epoch_deadline(deadline_ticks);
    store.data_mut().during = "init".to_string();
    let init_outcome = match app.call_init(&mut store) {
        Ok(Ok(())) => StepOutcome::Ok,
        Ok(Err(msg)) => {
            faults.push("init_error".to_string());
            StepOutcome::Error { message: msg }
        }
        Err(e) => {
            faults.push("trap".to_string());
            StepOutcome::Trap { message: trap_msg(&e) }
        }
    };

    let mut events_out = vec![];
    if matches!(init_outcome, StepOutcome::Ok) {
        for (i, ev) in events.iter().enumerate() {
            store.set_epoch_deadline(deadline_ticks);
            store.data_mut().during = i.to_string();
            let outcome = match app.call_on_event(&mut store, ev) {
                Ok(()) => StepOutcome::Ok,
                Err(e) => {
                    faults.push("trap".to_string());
                    StepOutcome::Trap { message: trap_msg(&e) }
                }
            };
            let trapped = matches!(outcome, StepOutcome::Trap { .. });
            events_out.push(EventOutcome { index: i, outcome });
            if trapped {
                // Instance state is unreliable after a trap; stop here.
                break;
            }
        }
    }

    if store.data().schema_error {
        faults.push("schema_error".to_string());
    }
    if store.data().limit_error {
        faults.push("limit_error".to_string());
    }
    faults.sort();
    faults.dedup();

    let data = store.into_data();
    Ok(Report {
        ok: faults.is_empty(),
        app_id: b.manifest.id,
        version: b.manifest.version,
        granted,
        instantiation: StepOutcome::Ok,
        init: Some(init_outcome),
        events: events_out,
        renders: data.renders,
        notifications: data.notifications,
        logs: data.logs,
        frames: data.frames,
        faults,
    })
}
