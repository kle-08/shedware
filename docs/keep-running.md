# Keeping the OS running (from source)

The OS is two processes: the orchestrator (`orchestrator/run.mjs`, port 8790) and the shell's web server
(`host-web/serve.mjs`, port 8787). Started by hand in a terminal they live as long as the terminal, and
nothing starts them when the machine does. Everything the OS does by the clock (schedules, recurring tasks,
the nightly pass, backups) needs the orchestrator to be there.

Docker already does this (`restart: unless-stopped`). This page is for an OS that runs from source.

## Install

As the user the OS runs as, from a shell in which the OS starts by hand:

```bash
tools/install-service.sh install
```

It writes systemd units of that user (`~/.config/systemd/user/`), starts the OS under them, and prints what
answers. If the OS is still running from a terminal it says so and stops: two cannot listen on one port.

| Unit | What it is |
|---|---|
| `pai-os.target` | the whole OS; start, stop and restart it through this |
| `pai-os-orchestrator.service` | the orchestrator |
| `pai-os-web.service` | the shell's web server |
| `pai-os-watch.timer` → `pai-os-watch.service` | a look every minute (`tools/service/watch.sh`) |

```bash
systemctl --user restart pai-os.target        # both parts, together
tools/install-service.sh status               # what runs, and whether it answers
journalctl --user -u pai-os-orchestrator -e   # the orchestrator's output (the pairing code is here)
tools/install-service.sh remove               # stop, and take the units away
```

## What it does

- **Starts with the machine**, when the user has lingering on (`sudo loginctl enable-linger <user>`; the
  install says when it is off). Without it the OS starts when that user logs in.
- **A part that dies is started again** after 3 seconds. After six starts within ten minutes systemd stops
  trying; `systemctl --user reset-failed` and a restart begin again.
- **A part that is there and does not answer is started again.** Every minute the look asks the orchestrator
  for `/health` and the web server for its page; three failed looks in a row restart that part. This also
  covers a web server that is older than the code it serves: it answers 503 with "restart the web server"
  (`serve.mjs`, after a change to `js/frame-boot.js` or to itself), and three minutes later it has been
  restarted.
- A part that systemd is itself starting or has stopped is not counted.

Measured on the first install (2026-12-18): a killed orchestrator answered again after 4 seconds; a frozen
one (`SIGSTOP`) was started again after 2 min 49 s.

## Settings

`~/.config/systemd/user/pai-os.env`, readable by the user only (it is made that way, never readable by others
even for a moment). The first install writes:

- `PATH`: the folder of Node, the folders of the commands the OS runs (the model CLI, the Rust tools, `jco`,
  `bwrap`, `podman`, `ffmpeg`, Chrome), and the system's. Not the installing shell's whole PATH: whatever else
  was on it would be on the path of every build. A folder anyone can write to is left off, and named.
- `AGENT=1`, and `HOST=127.0.0.1`: this machine only. HOST is not taken from the shell (some shells set it to
  the machine's name, which would open the API to the network). To listen elsewhere, install with
  `PAI_SERVICE_HOST=<address>`; read `docs/install-ubuntu.md` on reaching the OS from another device first.
- every `PAI_*` setting the installing shell had. A value with a line break is left out, and named.

Nothing else of the shell's environment reaches the OS, so keys of other programs that happen to be exported
there are not handed to it or to what it starts.

That includes a model backend given as an environment variable (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`): it is NOT carried over. If the OS reaches its model that way and not through the CLI's own
sign-in, add that line to the settings file by hand. `CARGO_HOME` and `RUSTUP_HOME` are carried, when set.

A later install keeps the file and writes `PATH` again (it describes the machine, not a choice of yours). To
change a setting (say `PAI_ALLOWED_ORIGINS` for a phone), edit it and `systemctl --user restart pai-os.target`.

## Not done

- **A restart does not wait for a build.** Stopping the orchestrator ends a build that is running. Check
  `curl -s localhost:8790/health` for `"builds":0` first. The look restarts only what has not answered for
  three minutes, so it does not cut a healthy build.
- **Nothing tells the owner** that a part was started again, or that systemd gave up on it. It is in the
  journal only.
- A look right after a start may count once before the part listens; the next good look clears it.
- Containers of the service tier are started again by the orchestrator when it starts (seen on the first
  install). What a restart does to one that is in the middle of a request was not examined.
