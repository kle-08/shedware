//! Thin ergonomic layer over the pai:os view/data contract. Pure plumbing + sugar: it makes NO host
//! calls and grants NO capability — the app still calls `view::present` / `data::commit` itself via its
//! own bindings, feeding it strings this crate helps build/parse. A raw escape hatch (`Node::raw` /
//! `.raw_child`) means the builder never boxes an app in. Also provides the no_std runtime scaffolding
//! (allocator, panic handler, mem*) so each app doesn't repeat ~60 lines of boilerplate.
#![no_std]
extern crate alloc;

use alloc::string::{String, ToString};
use alloc::vec::Vec;

// ---------------------------------------------------------------------------
// JSON escaping (for embedding a value inside a JSON string literal).
// ---------------------------------------------------------------------------
pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => {}
            _ => o.push(c),
        }
    }
    o
}

// ---------------------------------------------------------------------------
// JSON value + parser (byte scan; structural chars are ASCII, so slicing inside
// strings never splits a multibyte char). Handles nested arrays/objects + \u escapes.
// ---------------------------------------------------------------------------
pub enum Json {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, k: &str) -> Option<&Json> {
        if let Json::Obj(m) = self {
            for (kk, v) in m {
                if kk == k {
                    return Some(v);
                }
            }
        }
        None
    }
    pub fn as_str(&self) -> Option<&str> {
        if let Json::Str(s) = self { Some(s) } else { None }
    }
    pub fn as_bool(&self) -> bool {
        matches!(self, Json::Bool(true))
    }
    pub fn as_arr(&self) -> Option<&Vec<Json>> {
        if let Json::Arr(a) = self { Some(a) } else { None }
    }
    pub fn as_f64(&self) -> Option<f64> {
        if let Json::Num(n) = self { n.parse::<f64>().ok() } else { None }
    }
}

struct P<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> P<'a> {
    fn ws(&mut self) {
        while self.i < self.b.len() {
            match self.b[self.i] {
                b' ' | b'\t' | b'\n' | b'\r' => self.i += 1,
                _ => break,
            }
        }
    }
    fn value(&mut self) -> Option<Json> {
        self.ws();
        if self.i >= self.b.len() {
            return None;
        }
        match self.b[self.i] {
            b'{' => self.object(),
            b'[' => self.array(),
            b'"' => self.string().map(Json::Str),
            b't' => { self.lit("true")?; Some(Json::Bool(true)) }
            b'f' => { self.lit("false")?; Some(Json::Bool(false)) }
            b'n' => { self.lit("null")?; Some(Json::Null) }
            _ => self.number(),
        }
    }
    fn lit(&mut self, s: &str) -> Option<()> {
        let sb = s.as_bytes();
        if self.i + sb.len() <= self.b.len() && &self.b[self.i..self.i + sb.len()] == sb {
            self.i += sb.len();
            Some(())
        } else {
            None
        }
    }
    fn number(&mut self) -> Option<Json> {
        let start = self.i;
        while self.i < self.b.len() {
            match self.b[self.i] {
                b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E' => self.i += 1,
                _ => break,
            }
        }
        if self.i == start {
            return None;
        }
        let s = core::str::from_utf8(&self.b[start..self.i]).ok()?;
        Some(Json::Num(s.to_string()))
    }
    fn string(&mut self) -> Option<String> {
        self.i += 1; // opening quote
        let mut buf: Vec<u8> = Vec::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c == b'"' {
                self.i += 1;
                return String::from_utf8(buf).ok();
            }
            if c == b'\\' {
                self.i += 1;
                if self.i >= self.b.len() {
                    return None;
                }
                match self.b[self.i] {
                    b'"' => buf.push(b'"'),
                    b'\\' => buf.push(b'\\'),
                    b'/' => buf.push(b'/'),
                    b'n' => buf.push(b'\n'),
                    b't' => buf.push(b'\t'),
                    b'r' => buf.push(b'\r'),
                    b'b' => buf.push(0x08),
                    b'f' => buf.push(0x0c),
                    b'u' => {
                        if self.i + 4 >= self.b.len() {
                            return None;
                        }
                        let hex = core::str::from_utf8(&self.b[self.i + 1..self.i + 5]).ok()?;
                        let cp = u32::from_str_radix(hex, 16).ok()?;
                        self.i += 4;
                        if let Some(ch) = char::from_u32(cp) {
                            let mut tmp = [0u8; 4];
                            buf.extend_from_slice(ch.encode_utf8(&mut tmp).as_bytes());
                        }
                    }
                    other => buf.push(other),
                }
                self.i += 1;
            } else {
                buf.push(c);
                self.i += 1;
            }
        }
        None
    }
    fn array(&mut self) -> Option<Json> {
        self.i += 1;
        let mut out = Vec::new();
        self.ws();
        if self.i < self.b.len() && self.b[self.i] == b']' {
            self.i += 1;
            return Some(Json::Arr(out));
        }
        loop {
            out.push(self.value()?);
            self.ws();
            if self.i >= self.b.len() {
                return None;
            }
            match self.b[self.i] {
                b',' => self.i += 1,
                b']' => { self.i += 1; return Some(Json::Arr(out)); }
                _ => return None,
            }
        }
    }
    fn object(&mut self) -> Option<Json> {
        self.i += 1;
        let mut out = Vec::new();
        self.ws();
        if self.i < self.b.len() && self.b[self.i] == b'}' {
            self.i += 1;
            return Some(Json::Obj(out));
        }
        loop {
            self.ws();
            if self.i >= self.b.len() || self.b[self.i] != b'"' {
                return None;
            }
            let k = self.string()?;
            self.ws();
            if self.i >= self.b.len() || self.b[self.i] != b':' {
                return None;
            }
            self.i += 1;
            let v = self.value()?;
            out.push((k, v));
            self.ws();
            if self.i >= self.b.len() {
                return None;
            }
            match self.b[self.i] {
                b',' => self.i += 1,
                b'}' => { self.i += 1; return Some(Json::Obj(out)); }
                _ => return None,
            }
        }
    }
}

/// Parse a JSON document. Returns None on malformed input.
pub fn parse(s: &str) -> Option<Json> {
    P { b: s.as_bytes(), i: 0 }.value()
}

// ---------------------------------------------------------------------------
// Event readers — the host delivers on_event JSON like
// {"source":"view","action":"toggle:3","values":{"name":"x"},...}
// ---------------------------------------------------------------------------
pub fn ev_source(ev: &Json) -> String {
    ev.get("source").and_then(|v| v.as_str()).unwrap_or("").to_string()
}
pub fn ev_action(ev: &Json) -> String {
    ev.get("action").and_then(|v| v.as_str()).unwrap_or("").to_string()
}
pub fn ev_value(ev: &Json, name: &str) -> Option<String> {
    ev.get("values").and_then(|v| v.get(name)).and_then(|v| v.as_str()).map(|s| s.to_string())
}

// ---------------------------------------------------------------------------
// View-node builder. Produces the same node-tree JSON the host sanitizes + renders.
// `el("div").class("row").on("click","toggle:3").child(el("span").text("hi"))`.
// Escape hatch: `Node::raw(json)` injects a verbatim node; `.raw_child(json)` injects verbatim kids.
// ---------------------------------------------------------------------------
enum Kids {
    None,
    Text(String),
    Nodes(Vec<Node>),
    Raw(String),
}

pub struct Node {
    tag: String,
    cls: Option<String>,
    key: Option<String>,
    sty: Option<String>,
    attrs: Vec<(String, String)>,
    events: Vec<(String, String)>,
    kids: Kids,
    raw: Option<String>, // a fully-verbatim node (ignores everything else)
}

/// A new element node with the given tag (e.g. "div", "button", "input").
pub fn el(tag: &str) -> Node {
    Node { tag: tag.to_string(), cls: None, key: None, sty: None, attrs: Vec::new(), events: Vec::new(), kids: Kids::None, raw: None }
}

impl Node {
    /// A verbatim node: `json` must be a complete JSON object like `{"t":"div",...}`.
    pub fn raw(json: &str) -> Node {
        let mut n = el("div");
        n.raw = Some(json.to_string());
        n
    }
    pub fn class(mut self, c: &str) -> Self { self.cls = Some(c.to_string()); self }
    pub fn key(mut self, k: &str) -> Self { self.key = Some(k.to_string()); self }
    pub fn style(mut self, s: &str) -> Self { self.sty = Some(s.to_string()); self }
    pub fn attr(mut self, k: &str, v: &str) -> Self { self.attrs.push((k.to_string(), v.to_string())); self }
    pub fn on(mut self, event: &str, action: &str) -> Self { self.events.push((event.to_string(), action.to_string())); self }
    pub fn text(mut self, t: &str) -> Self { self.kids = Kids::Text(t.to_string()); self }
    pub fn child(mut self, n: Node) -> Self {
        match &mut self.kids {
            Kids::Nodes(v) => v.push(n),
            _ => self.kids = Kids::Nodes({ let mut v = Vec::new(); v.push(n); v }),
        }
        self
    }
    pub fn children(mut self, ns: Vec<Node>) -> Self { self.kids = Kids::Nodes(ns); self }
    /// Inject a verbatim children fragment (comma-separated node JSON, no outer brackets).
    pub fn raw_child(mut self, json: &str) -> Self { self.kids = Kids::Raw(json.to_string()); self }

    pub fn to_json(&self) -> String {
        if let Some(r) = &self.raw {
            return r.clone();
        }
        let mut o = String::from("{\"t\":\"");
        o.push_str(&esc(&self.tag));
        o.push('"');
        if let Some(c) = &self.cls { o.push_str(",\"c\":\""); o.push_str(&esc(c)); o.push('"'); }
        if let Some(k) = &self.key { o.push_str(",\"k\":\""); o.push_str(&esc(k)); o.push('"'); }
        if let Some(s) = &self.sty { o.push_str(",\"s\":\""); o.push_str(&esc(s)); o.push('"'); }
        if !self.attrs.is_empty() {
            o.push_str(",\"a\":{");
            for (i, (k, v)) in self.attrs.iter().enumerate() {
                if i > 0 { o.push(','); }
                o.push('"'); o.push_str(&esc(k)); o.push_str("\":\""); o.push_str(&esc(v)); o.push('"');
            }
            o.push('}');
        }
        if !self.events.is_empty() {
            o.push_str(",\"x\":{");
            for (i, (k, v)) in self.events.iter().enumerate() {
                if i > 0 { o.push(','); }
                o.push('"'); o.push_str(&esc(k)); o.push_str("\":\""); o.push_str(&esc(v)); o.push('"');
            }
            o.push('}');
        }
        match &self.kids {
            Kids::Text(t) => { o.push_str(",\"txt\":\""); o.push_str(&esc(t)); o.push('"'); }
            Kids::Nodes(v) => {
                o.push_str(",\"ch\":[");
                for (i, c) in v.iter().enumerate() {
                    if i > 0 { o.push(','); }
                    o.push_str(&c.to_json());
                }
                o.push(']');
            }
            Kids::Raw(r) => { o.push_str(",\"ch\":["); o.push_str(r); o.push(']'); }
            Kids::None => {}
        }
        o.push('}');
        o
    }
}

/// Build a full view document string: `{"style":"<css>","root":<node>}`. Pass to `view::present`.
pub fn doc(style: &str, root: &Node) -> String {
    let mut o = String::from("{\"style\":\"");
    o.push_str(&esc(style));
    o.push_str("\",\"root\":");
    o.push_str(&root.to_json());
    o.push('}');
    o
}

// ---------------------------------------------------------------------------
// data-op JSON builders (sugar — feed the result to `data::commit`).
// ---------------------------------------------------------------------------
/// `[{"kind":"create","type":"<type>","data":<data_json>}]`. `data_json` is a complete JSON object.
pub fn op_create(type_: &str, data_json: &str) -> String {
    let mut o = String::from("[{\"kind\":\"create\",\"type\":\"");
    o.push_str(&esc(type_)); o.push_str("\",\"data\":"); o.push_str(data_json); o.push_str("}]");
    o
}
pub fn op_patch(id: &str, patch_json: &str) -> String {
    let mut o = String::from("[{\"kind\":\"patch\",\"id\":\"");
    o.push_str(&esc(id)); o.push_str("\",\"patch\":"); o.push_str(patch_json); o.push_str("}]");
    o
}
pub fn op_archive(id: &str) -> String {
    let mut o = String::from("[{\"kind\":\"archive\",\"id\":\"");
    o.push_str(&esc(id)); o.push_str("\"}]");
    o
}
/// A query filter `{"type":"<type>","limit":<n>}`.
pub fn query_type(type_: &str, limit: u32) -> String {
    let mut o = String::from("{\"type\":\"");
    o.push_str(&esc(type_)); o.push_str("\",\"limit\":"); o.push_str(&limit.to_string()); o.push('}');
    o
}

// ---------------------------------------------------------------------------
// no_std runtime scaffolding — defined ONCE here so apps don't repeat it. An app that uses this crate
// must NOT also define a #[global_allocator] / #[panic_handler] / mem* (duplicate symbol otherwise).
// ---------------------------------------------------------------------------
#[global_allocator]
static ALLOC: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn memcpy(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n { *dest.add(i) = *src.add(i); i += 1; }
    dest
}
#[no_mangle]
pub unsafe extern "C" fn memmove(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    if (dest as usize) < (src as usize) {
        let mut i = 0;
        while i < n { *dest.add(i) = *src.add(i); i += 1; }
    } else {
        let mut i = n;
        while i > 0 { i -= 1; *dest.add(i) = *src.add(i); }
    }
    dest
}
#[no_mangle]
pub unsafe extern "C" fn memset(s: *mut u8, c: i32, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n { *s.add(i) = c as u8; i += 1; }
    s
}
#[no_mangle]
pub unsafe extern "C" fn memcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    let mut i = 0;
    while i < n {
        let d = *a.add(i) as i32 - *b.add(i) as i32;
        if d != 0 { return d; }
        i += 1;
    }
    0
}
