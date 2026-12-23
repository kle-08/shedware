# Notifications to the owner's devices (no page open)

`notify::post` used to reach the owner only as a toast in an open page. A scheduled run (docs/background-jobs.md)
has no page, so its notifications were only logged. This is the path that carries them — and the OS's own
"something waits for you" notices — to a phone or computer with the OS closed.

## Path

1. **Device opts in** — Settings → Notifications → Turn on. The browser asks the owner; the page subscribes
   with the browser's push service using the OS's public key, and hands the subscription to the orchestrator
   (`POST /push/subscribe`). Per device; turning it off removes it.
2. **Something to say** — `notifyOwner()` in `orchestrator/notify/notifications.ts`:
   - an app with `notify = true` calls `notify::post` from its `{source:"schedule"}` branch
     (`app-runtime.mjs`); the title is prefixed with the app's name and a tap opens that app;
   - the OS itself: a build that waits for approval, a build that failed.
3. **Send** — `push.mjs` encrypts the message for each device (RFC 8291, aes128gcm), signs the request with
   the OS's key pair (VAPID, RFC 8292) and POSTs it to the device's endpoint. No dependency.
4. **Show** — `sw.js` `push` handler shows it; `notificationclick` focuses or opens the OS and opens the app
   (`?open=<id>` when it had to open a window).

## Inbox

Every notification that gets through (its source is on, and within its bound) is also kept by the
orchestrator in `registry/notifications.json` (`PAI_NOTIF_FILE`, newest 200) and shown behind the bell in the
top bar, unread until the owner opens the box. One list for all devices; `GET /notifications`,
`POST /notifications/read {ids?}`. An app ON SCREEN (window or widget) that calls `notify::post` goes the
same way through `POST /notify/app` — kept and toasted, but not pushed to devices, since the owner is in
front of it. A tap on an app's entry opens that app. The "approval needed" notice of a build is marked read by
the orchestrator once the owner approves or refuses that build (`settleNotifs`), so the bell does not go on
asking for something already done.

## Chat messages, and the browser tab

- Every message the OS puts in the chat passes `broadcast({type:"reply"})`. When no OS page is on screen it
  also becomes a notification (source `os:chat`, its own switch, a wider bound). "On screen" is reported by
  the pages themselves: a visible page POSTs `/presence` every 20s and when it is hidden or closed; a page
  silent for 45s no longer counts.
- The tab shows what waits: `(n) <title>` and a dot drawn on the tab icon, counting unread notifications plus
  chat messages that arrived while the page was hidden. A browser has no badge API for a tab; an INSTALLED
  OS also gets the real one on its dock/taskbar icon (`navigator.setAppBadge`).

## Who may notify

Every source has one switch, shared by all devices: `os:chat`, `os:tasks`, `os:reminders`, `os:approval`, `os:failed`, and `app:<id>` for each app
that can notify while closed (`notify = true` and `schedule`). Off means nothing from that source is sent;
the app keeps running and keeps its permission. The owner flips them in Settings → Notifications; the master
can too (`set_notifications {source, on}` — only a source in the list it is shown). Stored in
`registry/notify-prefs.json` (`PAI_NOTIFY_PREFS`).

## Trust

- The push service (Google, Mozilla, Apple) relays ciphertext: it sees when and how big, not what.
- The VAPID private key and the subscriptions live in `~/.config/pai-os` (`push-vapid.json`,
  `push-devices.json`, 0600) — outside the repo, masked from the build agent, never logged or returned.
  `GET /push/state` gives the page the public key and a device list with no endpoint and no key.
- An endpoint comes from a device and the orchestrator POSTs to it, so only the known push services' hosts
  are accepted (`endpointAllowed`).
- The VAPID contact is a placeholder (`PAI_PUSH_CONTACT` overrides it); the owner's address is not sent.
- An app is untrusted: per source, at most 6 notifications an hour and 24 a day (`PAI_PUSH_PER_HOUR`,
  `PAI_PUSH_PER_DAY`); the rest are dropped and the activity feed says so.

## Limits

- A phone must open the OS over https. iOS also needs the OS added to the home screen.
- Brave ships with push off: enable "Use Google services for push messaging" in brave://settings/privacy.
- Reminders are as precise as the schedule sweep: one minute.
- The schedule event now carries the time (`epoch`, `h24`, `minute`, `weekday`, …) — an app has no clock.
- An OS notice that arrives while an OS window is visible is closed again after a few seconds.

Tests: `push-source-test.mjs` (the switch, end to end), `push-test.mjs` (the RFC 8291 example byte for byte, signature, device list), `sched-runtime-test.mjs` G.
