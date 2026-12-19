// Flappy Bird for the pai:os `app` world (tier "canvas"). no_std + alloc keeps
// it WASI-free. The app only emits draw-op scenes via canvas::present; the host
// renders them. Input (tap) and `tick` arrive through on_event.
#![no_std]
extern crate alloc;

#[allow(warnings)]
mod bindings;

use alloc::format;
use alloc::string::String;
use bindings::pai::os::{canvas, log, storage};
use bindings::Guest;

const W: i32 = 288;
const H: i32 = 512;
const GROUND: i32 = 448;
const BIRD_X: i32 = 80;
const BIRD_R: i32 = 13;
const GAP: i32 = 150;
const PIPE_W: i32 = 56;
const SPEED: i32 = 2;
const GRAVITY: i32 = 1;
const FLAP: i32 = -9;
const SPACING: i32 = 170;

struct Pipe {
    x: i32,
    gap_y: i32,
    scored: bool,
}

struct Game {
    y: i32,
    vy: i32,
    pipes: [Pipe; 3],
    score: u32,
    best: u32,
    dead: bool,
    started: bool,
    rng: u32,
}

static mut GAME: Option<Game> = None;

#[allow(static_mut_refs)]
fn game() -> &'static mut Game {
    unsafe {
        if GAME.is_none() {
            GAME = Some(new_game(read_best()));
        }
        GAME.as_mut().unwrap()
    }
}

fn read_best() -> u32 {
    if let Ok(Some(b)) = storage::get("best") {
        if let Ok(s) = core::str::from_utf8(&b) {
            return s.parse().unwrap_or(0);
        }
    }
    0
}

fn next_rng(g: &mut Game) -> u32 {
    g.rng = g.rng.wrapping_mul(1103515245).wrapping_add(12345);
    (g.rng >> 16) & 0x7fff
}

fn spawn_gap(g: &mut Game) -> i32 {
    60 + (next_rng(g) % (GROUND - GAP - 120) as u32) as i32
}

fn new_game(best: u32) -> Game {
    let mut g = Game {
        y: H / 2,
        vy: 0,
        pipes: [
            Pipe { x: W + 40, gap_y: 180, scored: false },
            Pipe { x: W + 40 + SPACING, gap_y: 220, scored: false },
            Pipe { x: W + 40 + SPACING * 2, gap_y: 160, scored: false },
        ],
        score: 0,
        best,
        dead: false,
        started: false,
        rng: 0x1234_5678,
    };
    for i in 0..3 {
        g.pipes[i].gap_y = spawn_gap(&mut g);
        g.pipes[i].x = W + 40 + SPACING * i as i32;
    }
    g
}

fn tick(g: &mut Game) {
    if g.dead || !g.started {
        return;
    }
    g.vy += GRAVITY;
    g.y += g.vy;

    let mut max_x = 0;
    for p in g.pipes.iter() {
        if p.x > max_x {
            max_x = p.x;
        }
    }
    // Recycle pipes and update score (two passes to avoid borrow issues).
    let mut gained = 0;
    for p in g.pipes.iter_mut() {
        p.x -= SPEED;
        if !p.scored && p.x + PIPE_W < BIRD_X {
            p.scored = true;
            gained += 1;
        }
    }
    g.score += gained;
    for i in 0..3 {
        if g.pipes[i].x + PIPE_W < 0 {
            g.pipes[i].x = max_x + SPACING;
            g.pipes[i].scored = false;
            g.pipes[i].gap_y = spawn_gap(g);
        }
    }

    // Collisions.
    if g.y + BIRD_R >= GROUND || g.y - BIRD_R <= 0 {
        die(g);
        return;
    }
    for p in g.pipes.iter() {
        if BIRD_X + BIRD_R > p.x && BIRD_X - BIRD_R < p.x + PIPE_W {
            if g.y - BIRD_R < p.gap_y || g.y + BIRD_R > p.gap_y + GAP {
                die(g);
                return;
            }
        }
    }
}

fn die(g: &mut Game) {
    g.dead = true;
    if g.score > g.best {
        g.best = g.score;
        let _ = storage::put("best", g.best_str().as_bytes());
    }
}

impl Game {
    fn best_str(&self) -> String {
        format!("{}", self.best)
    }
}

fn flap(g: &mut Game) {
    if g.dead {
        *g = new_game(g.best);
        g.started = true;
        g.vy = FLAP;
        return;
    }
    g.started = true;
    g.vy = FLAP;
}

struct Scene {
    s: String,
}

impl Scene {
    fn new() -> Self {
        Scene { s: format!("{{\"w\":{W},\"h\":{H},\"ops\":[") }
    }
    fn sep(&mut self) {
        if !self.s.ends_with('[') {
            self.s.push(',');
        }
    }
    fn clear(&mut self, c: &str) {
        self.sep();
        self.s.push_str(&format!("{{\"op\":\"clear\",\"color\":\"{c}\"}}"));
    }
    fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, c: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"rect\",\"x\":{x},\"y\":{y},\"w\":{w},\"h\":{h},\"color\":\"{c}\"}}"
        ));
    }
    fn circle(&mut self, x: i32, y: i32, r: i32, c: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"circle\",\"x\":{x},\"y\":{y},\"r\":{r},\"color\":\"{c}\"}}"
        ));
    }
    fn text(&mut self, x: i32, y: i32, t: &str, size: i32, c: &str) {
        self.sep();
        self.s.push_str(&format!(
            "{{\"op\":\"text\",\"x\":{x},\"y\":{y},\"size\":{size},\"color\":\"{c}\",\"text\":\"{t}\"}}"
        ));
    }
    fn present(mut self) {
        self.s.push_str("]}");
        canvas::present(&self.s);
    }
}

fn draw(g: &Game) {
    let mut s = Scene::new();
    s.clear("#4ec0ca"); // sky
    // pipes
    for p in g.pipes.iter() {
        s.rect(p.x, 0, PIPE_W, p.gap_y, "#5ec43a");
        s.rect(p.x, p.gap_y + GAP, PIPE_W, GROUND - (p.gap_y + GAP), "#5ec43a");
        s.rect(p.x - 3, p.gap_y - 22, PIPE_W + 6, 22, "#4a9e2f");
        s.rect(p.x - 3, p.gap_y + GAP, PIPE_W + 6, 22, "#4a9e2f");
    }
    // ground
    s.rect(0, GROUND, W, H - GROUND, "#ded895");
    s.rect(0, GROUND, W, 6, "#5ec43a");
    // bird
    s.circle(BIRD_X, g.y, BIRD_R, "#ffdd33");
    s.circle(BIRD_X + 5, g.y - 4, 4, "#ffffff");
    s.circle(BIRD_X + 6, g.y - 4, 2, "#000000");
    // score
    s.text(W / 2 - 8, 70, &format!("{}", g.score), 44, "#ffffff");
    if !g.started {
        s.text(W / 2 - 80, H / 2 - 10, "Chạm để bay", 24, "#ffffff");
    }
    if g.dead {
        s.rect(34, 190, W - 68, 130, "#00000088");
        s.text(W / 2 - 60, 230, "Game Over", 30, "#ffffff");
        s.text(W / 2 - 92, 270, &format!("Điểm {}  Kỷ lục {}", g.score, g.best), 18, "#ffffff");
        s.text(W / 2 - 74, 300, "Chạm để chơi lại", 18, "#ffdd33");
    }
    s.present();
}

struct Component;

impl Guest for Component {
    fn init() -> Result<(), String> {
        log::write(log::Level::Info, "flappy init");
        draw(game());
        Ok(())
    }

    fn on_event(event: String) {
        let g = game();
        if event.contains("\"tick\"") {
            tick(g);
        } else if event.contains("\"pointer\"") && event.contains("\"down\"") {
            flap(g);
        }
        draw(g);
    }
}

bindings::export!(Component with_types_in bindings);

#[global_allocator]
static ALLOC: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub unsafe extern "C" fn memcpy(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n {
        *dest.add(i) = *src.add(i);
        i += 1;
    }
    dest
}
#[no_mangle]
pub unsafe extern "C" fn memmove(dest: *mut u8, src: *const u8, n: usize) -> *mut u8 {
    if (dest as usize) < (src as usize) {
        let mut i = 0;
        while i < n {
            *dest.add(i) = *src.add(i);
            i += 1;
        }
    } else {
        let mut i = n;
        while i > 0 {
            i -= 1;
            *dest.add(i) = *src.add(i);
        }
    }
    dest
}
#[no_mangle]
pub unsafe extern "C" fn memset(s: *mut u8, c: i32, n: usize) -> *mut u8 {
    let mut i = 0;
    while i < n {
        *s.add(i) = c as u8;
        i += 1;
    }
    s
}
#[no_mangle]
pub unsafe extern "C" fn memcmp(a: *const u8, b: *const u8, n: usize) -> i32 {
    let mut i = 0;
    while i < n {
        let d = *a.add(i) as i32 - *b.add(i) as i32;
        if d != 0 {
            return d;
        }
        i += 1;
    }
    0
}
