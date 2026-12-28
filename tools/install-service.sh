#!/bin/bash
# Keep Shedware running on a machine where it runs from source (Docker does this by itself): it starts when the
# machine starts, a part that dies is started again, and a part that stops answering is started again.
#
#   tools/install-service.sh install    write the systemd units of this user and start the OS under them
#   tools/install-service.sh status     what is running, and whether it answers
#   tools/install-service.sh remove     stop the OS and take the units away (the settings file is kept)
#
# Run it as the user the OS runs as, never root, from a shell in which the OS starts by hand: that shell's
# PATH is what builds will run with. See docs/keep-running.md.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
ENV_FILE="$UNITS/pai-os.env"
PARTS="pai-os.target pai-os-orchestrator.service pai-os-web.service pai-os-watch.service pai-os-watch.timer"

[ "$(id -u)" != 0 ] || { echo "run this as the user the OS runs as, not root" >&2; exit 1; }
need_systemd() {
  systemctl --user show-environment >/dev/null 2>&1 || { echo "this user has no systemd session (systemctl --user does not answer)" >&2; exit 1; }
}
find_node() {
  NODE="${NODE:-$(command -v node || true)}"
  [ -n "$NODE" ] && [ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 22 ] ||
    { echo "Node 22 or later is needed: put it first on PATH, or pass NODE=/path/to/node" >&2; exit 1; }
}

# Does something listen where the OS will? On its own address or on every address; a listener on another
# interface (Tailscale's own, for a phone) is not in the way.
listener() {
  ss -ltnH "sport = :$1" 2>/dev/null | awk '{print $4}' | grep -qE "^(${HOST:-127.0.0.1}|0\.0\.0\.0|\*|\[::\]):$1\$"
}

# The folders the OS needs on its PATH, and no others: where each command it runs lives, then the system's.
# The installing shell's whole PATH used to be copied, with whatever else was on it (a project folder, say):
# anything executable there was then on the path of every build.
TOOLS="claude opencode cargo rustc rustup cargo-component wasm-tools jco npm npx bwrap pasta podman ffmpeg google-chrome chromium python3 git"
service_path() {
  local out="" dir cmd
  add() {
    # The folder itself, not a link to it (/bin is a link to /usr/bin on most systems; a link's own
    # permissions say nothing).
    local d
    d="$(readlink -f "$1" 2>/dev/null || echo "$1")"
    case ":$out:" in *":$d:"*) return 0 ;; esac
    # A folder anyone may write to must not be on the path of what the OS runs.
    if [ -n "$(find "$d" -maxdepth 0 -perm -o+w 2>/dev/null)" ]; then
      echo "NOTE     left off the PATH (anyone can write there): $d" >&2
      return 0
    fi
    out="${out:+$out:}$d"
  }
  add "$(dirname "$NODE")"
  for cmd in $TOOLS; do
    dir="$(command -v "$cmd" 2>/dev/null || true)"
    [ -n "$dir" ] && [ "${dir#/}" != "$dir" ] && add "$(dirname "$dir")"
  done
  for dir in /usr/local/sbin /usr/local/bin /usr/sbin /usr/bin /sbin /bin; do [ -d "$dir" ] && add "$dir"; done
  echo "$out"
}

# One line of the settings file, as systemd reads it: NAME="value", with \ and " escaped. A value systemd
# would read as more than one setting (it holds a line break) is left out, and said.
setting() {
  local name="$1" value="$2"
  case "$value" in *$'\n'* | *$'\r'*)
    echo "NOTE     $name holds a line break and was left out of the settings" >&2
    return 0 ;;
  esac
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s="%s"\n' "$name" "$value"
}

write_env() {
  umask 077 # the file may hold settings that are secrets: never readable by others, not even for a moment
  local path
  path="$(service_path)"
  if [ -f "$ENV_FILE" ]; then
    chmod 600 "$ENV_FILE"
    # The owner's settings are kept. PATH is not a setting of theirs: it says where the tools are on this
    # machine, so it is written again.
    local rest
    rest="$(grep -vE '^PATH=' "$ENV_FILE" || true)"
    { setting PATH "$path"; printf '%s\n' "$rest"; } > "$ENV_FILE.new"
    mv "$ENV_FILE.new" "$ENV_FILE"
    echo "kept     $ENV_FILE (PATH written again)"
    return 0
  fi
  # The settings the OS is started with. What this shell has set for the OS is carried over; the rest of the
  # shell's environment (other programs' keys among it) is not. HOST is NOT taken from the shell: some shells
  # set it to the machine's name, which would open the API to the network. Pass PAI_SERVICE_HOST to choose.
  {
    echo "# Settings Shedware starts with (docs/configuration.md lists them). After a change:"
    echo "#   systemctl --user restart pai-os.target"
    setting PATH "$path"
    setting AGENT "${AGENT:-1}"
    setting HOST "${PAI_SERVICE_HOST:-127.0.0.1}"
    local name
    for name in $(compgen -e | grep -E '^(PAI_[A-Z0-9_]+|CARGO_HOME|RUSTUP_HOME)$' | grep -vE '^PAI_(WATCH_|SERVICE_HOST$)' | sort); do
      setting "$name" "${!name}"
    done
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  echo "wrote    $ENV_FILE ($(grep -cvE '^#' "$ENV_FILE") settings)"
}

write_units() {
  cat > "$UNITS/pai-os.target" <<UNIT
[Unit]
Description=Shedware
Wants=pai-os-orchestrator.service pai-os-web.service pai-os-watch.timer

[Install]
WantedBy=default.target
UNIT
  # Six starts in ten minutes and systemd stops trying: a part that cannot start is not started for ever.
  cat > "$UNITS/pai-os-orchestrator.service" <<UNIT
[Unit]
Description=Shedware orchestrator
PartOf=pai-os.target
StartLimitIntervalSec=600
StartLimitBurst=6

[Service]
WorkingDirectory=$REPO
EnvironmentFile=$ENV_FILE
ExecStart=$NODE orchestrator/run.mjs
Restart=always
RestartSec=3
KillMode=mixed
TimeoutStopSec=20

[Install]
WantedBy=pai-os.target
UNIT
  cat > "$UNITS/pai-os-web.service" <<UNIT
[Unit]
Description=Shedware shell (web server)
PartOf=pai-os.target
StartLimitIntervalSec=600
StartLimitBurst=6

[Service]
WorkingDirectory=$REPO/host-web
EnvironmentFile=$ENV_FILE
ExecStart=$NODE serve.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=pai-os.target
UNIT
  cat > "$UNITS/pai-os-watch.service" <<UNIT
[Unit]
Description=Shedware: does it still answer?

[Service]
Type=oneshot
EnvironmentFile=$ENV_FILE
ExecStart=/bin/bash $REPO/tools/service/watch.sh
UNIT
  cat > "$UNITS/pai-os-watch.timer" <<UNIT
[Unit]
Description=Shedware: look every minute
PartOf=pai-os.target

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=pai-os.target
UNIT
}

install() {
  need_systemd
  find_node
  # These paths are written into unit files, where a space, a quote, % or $ means something to systemd.
  for p in "$REPO" "$NODE" "$UNITS"; do
    case "$p" in *[!A-Za-z0-9_./-]*) echo "this path has a character a systemd unit cannot hold as it is: $p" >&2; exit 1 ;; esac
  done
  # Started by hand and still running? Two cannot listen on one port, and the unit would fail in a loop.
  for unit_port in pai-os-orchestrator.service:8790 pai-os-web.service:8787; do
    unit="${unit_port%:*}" port="${unit_port#*:}"
    if listener "$port" && [ "$(systemctl --user is-active "$unit" 2>/dev/null)" != "active" ]; then
      echo "something already listens on port $port: stop the OS you started by hand, then run this again" >&2
      exit 1
    fi
  done
  mkdir -p "$UNITS"
  write_env
  write_units
  systemctl --user daemon-reload
  systemctl --user enable --quiet pai-os.target pai-os-orchestrator.service pai-os-web.service pai-os-watch.timer
  systemctl --user restart pai-os.target
  systemctl --user start pai-os-watch.timer
  if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]; then
    echo "NOTE     the OS starts when you log in. To start it when the machine starts:  sudo loginctl enable-linger $USER"
  fi
  sleep 4
  status
}

status() {
  need_systemd
  for unit in pai-os-orchestrator.service pai-os-web.service pai-os-watch.timer; do
    printf '%-30s %s\n' "$unit" "$(systemctl --user is-active "$unit" 2>/dev/null || true)"
  done
  local host
  host="$(grep -E '^HOST=' "$ENV_FILE" 2>/dev/null | cut -d= -f2 | tr -d '"')"
  host="${host:-127.0.0.1}"
  printf '%-30s %s\n' "orchestrator answers" "$(curl -fsS -m 5 "http://$host:8790/health" 2>/dev/null || echo no)"
  printf '%-30s %s\n' "shell answers" "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$host:8787/" 2>/dev/null || echo no)"
  echo "log:  journalctl --user -u pai-os-orchestrator -u pai-os-web -u pai-os-watch -e"
}

remove() {
  need_systemd
  systemctl --user disable --now --quiet pai-os-watch.timer pai-os-orchestrator.service pai-os-web.service pai-os.target 2>/dev/null || true
  for part in $PARTS; do rm -f "$UNITS/$part"; done
  systemctl --user daemon-reload
  echo "removed. The settings file is kept: $ENV_FILE"
}

# What the settings file of a first install would hold, printed; nothing is written or started (for the test).
preview() {
  find_node
  ENV_FILE="$(mktemp -u)"
  write_env > /dev/null
  cat "$ENV_FILE"
  rm -f "$ENV_FILE"
}

case "${1:-}" in
  install) install ;;
  preview) preview ;;
  status) status ;;
  remove) remove ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
