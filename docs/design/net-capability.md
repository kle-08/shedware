> **Replaced on 2026-12-19 by [`docs/capabilities.md`](../capabilities.md) ("What an app can be granted"), written from the code.** This page was
> first written 2026-11-16 and is kept as it was: parts of it are out of date (file names, limits, what is built).

# Capability `net`: app lấy dữ liệu ngoài qua host

Status: **[BUILT] + verified end-to-end**. Nguồn sự thật: `orchestrator/integrations/net.mjs`,
`orchestrator/runtime/capabilities.mjs` (registry), `contracts/wit/world.wit` (`interface net`).
Bám đúng khuôn `ai` ([design/ai-capability.md](design/ai-capability.md)): host làm hộ, async qua
on-event, owner duyệt, key/mạng không vào app.

## Luồng

App gọi `net::get(url)` → trả **request-id** ngay; đáp về qua `on-event`
`{"source":"net","id","status","body"}` hoặc `{...,"error"}`. App **không bao giờ**
chạm mạng — orchestrator GET hộ.

## Quy tắc (enforce ở `net.mjs` + `server.handleNetGet`)

- **https-only.**
- Host của URL phải nằm trong **allowlist owner duyệt**: `[capabilities.net] hosts=[...]`
  (một host khớp chính nó hoặc subdomain). Ngoài allowlist → chặn.
- **Key tuỳ-host** (nếu API cần) đọc từ vault `~/.config/pai-os/secrets.json` key
  `net:<host>`, tiêm vào header **Authorization** — không vào request/response của app.
- Đáp **cắt theo cỡ** (256 KiB) + **timeout** (10s).
- Trần **số lần/ngày** mỗi app (`db.net_usage`); `net` là **sensitive** → mới gained →
  **owner ký**.

## Khai trong manifest

```toml
[capabilities.net]
hosts = ["api.example.com"]
daily_cap = 200
```

## Đã verify

Agent `claude -p` (sonnet) tự dựng app "tỉ giá" (view), **TỰ KHAI** `hosts=["frankfurter.app"]`,
pipeline honor (caps đọc từ manifest.toml), `signed_by=owner` (sensitive gated), render tỉ
giá LIVE trong browser; `/net/get` chặn host ngoài allowlist. Defer: POST/headers, per-host
key demo, streaming.

## Sending, and the app's own headers (`net::request`, 2026-12-13)

`net::request(req)` takes one JSON string — `{"method","url","headers"?,"body"?}` — and answers like
`net::get` (same `on-event`). It exists because a service an app books or orders from needs a POST, and
often a header of its own (an API version, an idempotency key).

- **Reading is not sending.** GET needs the `net` grant. POST/PUT/PATCH/DELETE need `write = true` under
  `[capabilities.net]`. Gaining it is a new grant: the owner approves again, and the card says the app
  "may SEND data to those hosts". Enforced in `runtime/cap-handlers.ts` (`handleNetRequest`, and the
  older `handleNetPost`).
- **Headers** are checked in `integrations/net.mjs` (`callerHeaders`): `authorization`, `cookie`, `host`,
  `user-agent`, `origin`, `content-length` and the hop headers are refused, as is a provider's own key
  header. The vault key is added after the caller's headers, so it cannot be set or displaced.
- **Trial runs never send.** The interactive probe (`host-web/e2e/explore.mjs`) replays a GET like
  `net::get`, and answers a write with an empty success without sending it — a probe that pressed
  "Book" would otherwise book. The headless playtest answers from its mock table.
- The whole `req` is capped at 300,000 bytes (SDK, shell bridge guard and fuzz host each check it).

```toml
[capabilities.net]
hosts = ["api.example.com"]
daily_cap = 200
write = true
```
