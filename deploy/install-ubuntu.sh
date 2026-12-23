#!/usr/bin/env bash
# ManQI installer for a fresh Ubuntu server (docs/OPERATIONS.md, "Install on Ubuntu with one
# script"). It does everything the Docker Compose install needs:
#
#   1. installs Docker Engine and the Compose plugin from Docker's own repository
#      (git, curl and openssl too);
#   2. clones ManQI into the install directory, or updates the clone that is already there;
#   3. writes `.env` once, with a random database password and the address users open;
#   4. builds the ManQI image, pulls PostgreSQL 18 and starts both containers;
#   5. checks the host ports first (PostgreSQL moves to a free one; ManQI and MQTT stop the
#      install with a message), then waits until ManQI answers;
#   6. on a new installation, loads the invented demo plant with a demo user for every role and
#      sample work (`manqi seed --with-activity`), and saves their sign-in details next to
#      `.env`; with --no-demo it prints the first-run setup token instead.
#
# It also installs the command `manqi-upgrade`. Upgrading is `sudo manqi-upgrade`: it runs this
# script again from the installation, which backs up the database, fetches the version to
# install, continues with that version's installer, rebuilds and restarts ManQI, and reports
# "upgraded from … to …" (also in install-history.log). It never deletes data and never loads
# the demo into an installation that has some.
#
# And the command `manqi-cert` for the HTTPS certificate from your own CA (deploy/manqi-cert.sh):
# `sudo manqi-cert request` makes the key and the request, `sudo manqi-cert install FILE` checks
# and installs what the CA returned, `sudo manqi-cert status` shows the expiry date.
#
# Which version: the newest release tag (vX.Y.Z; a pre-release such as v1.0.0-rc.1 only while no
# release exists; `main` while there are no tags). Another --ref is remembered: later upgrades
# follow it (a branch: its newest commit; a tag: stays there) until another --ref is given.
#
# Usage (as root, e.g. with sudo):
#   sudo bash install-ubuntu.sh [options]      first install (or upgrade)
#   sudo manqi-upgrade [options]               upgrade an installation (same options)
#
# Options:
#   --dir DIR            Install directory (default /opt/manqi)
#   --source URL|PATH    Git repository to clone (default: the checkout this script is in,
#                        else https://github.com/flashmood69/manqi.git)
#   --ref REF            latest (newest release, the default), or a branch, tag or commit
#   --public-url URL     The address users open (default http(s)://<this server's IP>:<port>)
#   --port PORT          Host port of ManQI (default 3000)
#   --name NAME          Installation name on PDF reports (default "ManQI test", with
#                        --no-demo "ManQI")
#   --tls-cert FILE      Built-in HTTPS: the certificate from your CA: the .p7b certreq wrote
#                        (with the chain), a .pfx with its key (asks for its password), or a
#                        PEM chain. Its key: from `manqi-cert request` on this server, in the
#                        .pfx, or --tls-key. Checked before use (deploy/manqi-cert.sh)
#   --tls-key FILE       Built-in HTTPS: private key (PEM), for a certificate requested elsewhere
#   --no-demo            Start empty: no demo data, create the first admin at /setup
#   --no-backup          Upgrade without backing up the database first (not recommended)
#   --data-dir DIR       Keep Docker's data (database, uploaded files, backups) under
#                        DIR/docker, e.g. /data on a separate data disk. DIR must be on a
#                        mounted filesystem listed in /etc/fstab, not the system disk. Existing
#                        Docker data is copied there (ManQI stops for the copy); Docker then
#                        waits for that disk at boot. Remembered by Docker: give it once
#   -h, --help           Show this help
#
# Phones need HTTPS for the camera, the installed app, offline work and push. Over plain HTTP
# everything else works from a browser. Give a certificate with --tls-cert/--tls-key, or put
# the HTTPS reverse proxy you already run in front of the port (docs/OPERATIONS.md, HTTPS).

set -Eeuo pipefail

DEFAULT_SOURCE="https://github.com/flashmood69/manqi.git"
INSTALL_DIR="/opt/manqi"
SOURCE=""
REF=""
PUBLIC_URL=""
PORT="3000"
INSTALLATION_NAME=""
TLS_CERT=""
TLS_KEY=""
DEMO=1
BACKUP=1
DATA_DIR=""
# The arguments as given, for continuing with the installed version's installer.
ORIGINAL_ARGS=("$@")

# ── Output ────────────────────────────────────────────────────────
step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33mWarning:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31mError:\033[0m %s\n' "$*" >&2
  exit 1
}
trap 'die "the installer stopped at line $LINENO (exit code $?). Fix the cause and run it again: it continues where it can."' ERR

usage() {
  sed -n '/^# Usage/,/^# Phones/p' "$0" | sed '$d; s/^# \{0,1\}//'
}

# ── Options ───────────────────────────────────────────────────────
need_value() { [[ $# -ge 2 && -n "$2" ]] || die "$1 needs a value (see --help)"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) need_value "$@"; INSTALL_DIR="$2"; shift 2 ;;
    --source) need_value "$@"; SOURCE="$2"; shift 2 ;;
    --ref) need_value "$@"; REF="$2"; shift 2 ;;
    --public-url) need_value "$@"; PUBLIC_URL="${2%/}"; shift 2 ;;
    --port) need_value "$@"; PORT="$2"; shift 2 ;;
    --name) need_value "$@"; INSTALLATION_NAME="$2"; shift 2 ;;
    --tls-cert) need_value "$@"; TLS_CERT="$2"; shift 2 ;;
    --tls-key) need_value "$@"; TLS_KEY="$2"; shift 2 ;;
    --no-demo) DEMO=0; shift ;;
    --no-backup) BACKUP=0; shift ;;
    --data-dir) need_value "$@"; DATA_DIR="${2%/}"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done

[[ "$PORT" =~ ^[0-9]+$ && "$PORT" -ge 1 && "$PORT" -le 65535 ]] || die "--port must be a port number"
if [[ -z "$TLS_CERT" && -n "$TLS_KEY" ]]; then die "--tls-key needs --tls-cert"; fi
# Absolute paths: the script changes into the install directory before using them.
if [[ -n "$TLS_CERT" ]]; then
  [[ -r "$TLS_CERT" ]] || die "cannot read $TLS_CERT"
  TLS_CERT="$(realpath "$TLS_CERT")"
fi
if [[ -n "$TLS_KEY" ]]; then
  [[ -r "$TLS_KEY" ]] || die "cannot read $TLS_KEY"
  TLS_KEY="$(realpath "$TLS_KEY")"
fi
[[ "$INSTALLATION_NAME" != *$'\n'* && "$INSTALLATION_NAME" != *'"'* ]] ||
  die "--name must be one line without double quotes"
if [[ -z "$INSTALLATION_NAME" ]]; then
  if [[ "$DEMO" -eq 1 ]]; then INSTALLATION_NAME="ManQI test"; else INSTALLATION_NAME="ManQI"; fi
fi

# A copy of this script as it was started: the checkout below may replace the file itself.
SELF_COPY="$(mktemp)"
cp "${BASH_SOURCE[0]}" "$SELF_COPY" 2>/dev/null || : >"$SELF_COPY"
trap 'rm -f "$SELF_COPY"' EXIT

# ── Checks ────────────────────────────────────────────────────────
step "Checking the server"
[[ $EUID -eq 0 ]] || die "run as root, e.g. sudo bash $0"
[[ -r /etc/os-release ]] || die "cannot read /etc/os-release"
# shellcheck source=/dev/null
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "this script is for Ubuntu (found ${PRETTY_NAME:-unknown}); see docs/OPERATIONS.md for other systems"
CODENAME="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
[[ -n "$CODENAME" ]] || die "cannot tell the Ubuntu release codename"
ARCH="$(dpkg --print-architecture)"
[[ "$ARCH" == "amd64" || "$ARCH" == "arm64" ]] || die "unsupported architecture $ARCH (amd64 or arm64)"
info "${PRETTY_NAME} (${CODENAME}, ${ARCH})"

MEM_MB=$(awk '/MemTotal/ { print int($2 / 1024) }' /proc/meminfo)
[[ "$MEM_MB" -ge 1800 ]] || warn "only ${MEM_MB} MB of memory: 4 GB are recommended, building the image may fail below 2 GB"
DISK_PARENT="$(dirname "$INSTALL_DIR")"
mkdir -p "$DISK_PARENT"

# --data-dir: a separately mounted filesystem that comes back after a reboot. Checked on the
# nearest existing folder, before anything is created: an unmounted disk leaves an empty folder
# on the system disk, where Docker would otherwise start a new, empty database.
DOCKER_ROOT=""
if [[ -n "$DATA_DIR" ]]; then
  [[ "$DATA_DIR" == /* ]] || die "--data-dir must be an absolute path, e.g. /data"
  PROBE="$DATA_DIR"
  while [[ ! -e "$PROBE" ]]; do PROBE="$(dirname "$PROBE")"; done
  DATA_MOUNT="$(findmnt -n -o TARGET --target "$PROBE")"
  if [[ "$DATA_MOUNT" == "/" ]]; then
    die "$DATA_DIR is on the system disk, not on a separate one. Mount the data disk first (docs/OPERATIONS.md, \"A separate data disk\"), or leave out --data-dir"
  fi
  findmnt --fstab -n "$DATA_MOUNT" >/dev/null ||
    die "$DATA_MOUNT is mounted but not listed in /etc/fstab, so it would be missing after a reboot. Add it to /etc/fstab first"
  mkdir -p "$DATA_DIR"
  DOCKER_ROOT="$DATA_DIR/docker"
  info "Data: $DOCKER_ROOT (disk $(findmnt -n -o SOURCE --target "$DATA_DIR") on $DATA_MOUNT)"
fi

# Free space where the data will grow.
SPACE_DIR="${DATA_DIR:-$DISK_PARENT}"
FREE_GB=$(df -Pk "$SPACE_DIR" | awk 'NR == 2 { print int($4 / 1048576) }')
[[ "$FREE_GB" -ge 10 ]] || warn "only ${FREE_GB} GB free under ${SPACE_DIR}: 40 GB are recommended"

# The source: an explicit one; for an existing clone, its own origin; else the checkout this
# script lives in; else GitHub.
SOURCE_GIVEN=0
if [[ -n "$SOURCE" ]]; then SOURCE_GIVEN=1; fi
if [[ -z "$SOURCE" && -d "$INSTALL_DIR/.git" ]]; then
  SOURCE="$(git -C "$INSTALL_DIR" remote get-url origin 2>/dev/null || true)"
fi
if [[ -z "$SOURCE" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
  if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/../compose.yaml" && -d "$SCRIPT_DIR/../.git" ]]; then
    SOURCE="$(cd "$SCRIPT_DIR/.." && pwd)"
  else
    SOURCE="$DEFAULT_SOURCE"
  fi
fi
# The version to install: --ref, else the one remembered by an earlier run, else the newest
# release.
REF_FILE="$INSTALL_DIR/.install-ref"
if [[ -z "$REF" && -f "$REF_FILE" ]]; then REF="$(head -n 1 "$REF_FILE")"; fi
REF="${REF:-latest}"
# Never print a token given in the URL.
info "Source: $(echo "$SOURCE" | sed -E 's#://[^/@]+@#://***@#') ($REF)"
info "Install directory: $INSTALL_DIR"

# ── Packages ──────────────────────────────────────────────────────
export DEBIAN_FRONTEND=noninteractive
apt_install() { apt-get install -y --no-install-recommends "$@"; }

step "Installing git, curl and openssl"
apt-get update -q
apt_install ca-certificates curl git openssl gnupg rsync python3

# Docker's data root (--data-dir), written before Docker first starts. A drop-in makes Docker
# need the data disk: without it mounted Docker does not start, instead of starting empty.
configure_docker_root() {
  mkdir -p /etc/docker "$DOCKER_ROOT"
  # Keeps any other setting already in daemon.json.
  python3 - "$DOCKER_ROOT" <<'PY' || die "cannot update /etc/docker/daemon.json (is it valid JSON?)"
import json, os, sys
path = "/etc/docker/daemon.json"
config = {}
if os.path.exists(path) and os.path.getsize(path) > 0:
    with open(path) as f:
        config = json.load(f)
config["data-root"] = sys.argv[1]
with open(path, "w") as f:
    json.dump(config, f, indent=2)
    f.write("\n")
PY
  mkdir -p /etc/systemd/system/docker.service.d
  printf '# Written by ManQI'"'"'s deploy/install-ubuntu.sh (--data-dir).\n[Unit]\nRequiresMountsFor=%s\n' \
    "$DATA_DIR" >/etc/systemd/system/docker.service.d/manqi-data-dir.conf
  systemctl daemon-reload
}
if [[ -n "$DOCKER_ROOT" ]]; then
  CURRENT_ROOT=""
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    CURRENT_ROOT="$(docker info --format '{{.DockerRootDir}}')"
  elif [[ -n "$(ls -A /var/lib/docker/volumes 2>/dev/null | grep -v -e '^metadata.db$' -e '^backingFsBlockDev$' || true)" ]]; then
    die "Docker is not running but has data in /var/lib/docker. Start it (systemctl start docker) and run this again, so the data can be moved"
  fi
  if [[ -z "$CURRENT_ROOT" || "$CURRENT_ROOT" == "$DOCKER_ROOT" ]]; then
    step "Keeping Docker's data in $DOCKER_ROOT"
    configure_docker_root
    if [[ -n "$CURRENT_ROOT" ]]; then info "Already there"; fi
  else
    step "Moving Docker's data from $CURRENT_ROOT to $DOCKER_ROOT"
    NEEDED_KB=$(du -sxk "$CURRENT_ROOT" | awk '{ print $1 }')
    FREE_KB=$(df -Pk "$DATA_DIR" | awk 'NR == 2 { print $4 }')
    [[ "$FREE_KB" -gt $((NEEDED_KB + 1048576)) ]] ||
      die "$DATA_DIR has $((FREE_KB / 1048576)) GB free; Docker's data needs $((NEEDED_KB / 1048576)) GB plus room to grow"
    if [[ -f "$INSTALL_DIR/compose.yaml" ]]; then
      info "Stopping ManQI for the copy"
      (cd "$INSTALL_DIR" && docker compose stop)
    fi
    systemctl stop docker.socket docker
    info "Copying $((NEEDED_KB / 1024)) MB"
    rsync -aHAX --numeric-ids --delete "$CURRENT_ROOT/" "$DOCKER_ROOT/"
    configure_docker_root
    systemctl start docker
    [[ "$(docker info --format '{{.DockerRootDir}}')" == "$DOCKER_ROOT" ]] ||
      die "Docker did not start on $DOCKER_ROOT; the old data is unchanged in $CURRENT_ROOT"
    info "Moved. The old copy stays in $CURRENT_ROOT: delete it (sudo rm -rf $CURRENT_ROOT) once ManQI shows your data"
  fi
fi

step "Installing Docker Engine and the Compose plugin"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  info "Already installed: $(docker --version)"
else
  # Ubuntu's own docker.io / podman-docker packages conflict with Docker's (dev/docker-on-linux.md).
  for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
    if dpkg -s "$pkg" >/dev/null 2>&1; then
      info "Removing conflicting package $pkg"
      apt-get remove -y "$pkg"
    fi
  done
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  info "Installed: $(docker --version)"
fi
systemctl enable --now docker >/dev/null 2>&1 || true
docker info >/dev/null 2>&1 || die "Docker is installed but not running: see 'systemctl status docker'"
info "Docker's data: $(docker info --format '{{.DockerRootDir}}')"
if [[ -n "$DOCKER_ROOT" && "$(docker info --format '{{.DockerRootDir}}')" != "$DOCKER_ROOT" ]]; then
  die "Docker does not use $DOCKER_ROOT; check /etc/docker/daemon.json"
fi

# ── ManQI source ──────────────────────────────────────────────────
step "Getting ManQI"
# Root runs git on folders it may not own: a checkout used as --source, the clone itself.
trust_dir() {
  git config --global --get-all safe.directory 2>/dev/null | grep -qxF "$1" ||
    git config --global --add safe.directory "$1"
}
trust_dir "$INSTALL_DIR"
# A local source is checked as the folder when cloning, and as its .git when fetching.
if [[ -d "$SOURCE" ]]; then
  trust_dir "$SOURCE"
  trust_dir "${SOURCE%/}/.git"
fi
# The version installed before this run (empty on a first install), kept across the restart below.
FROM_VERSION="${MANQI_INSTALLER_FROM:-}"
if [[ -z "${MANQI_INSTALLER_RESTARTED:-}" && -d "$INSTALL_DIR/.git" ]]; then
  FROM_VERSION="$(git -C "$INSTALL_DIR" describe --tags --always 2>/dev/null || true)"
fi
if [[ -d "$INSTALL_DIR/.git" ]]; then
  info "Updating the existing clone"
  if [[ "$SOURCE_GIVEN" -eq 1 ]]; then git -C "$INSTALL_DIR" remote set-url origin "$SOURCE"; fi
  # --force: a tag that was replaced in the source is updated here; without it git refuses it
  # ("would clobber existing tag") and the upgrade stops.
  GIT_TERMINAL_PROMPT=0 git -C "$INSTALL_DIR" fetch --tags --force --prune origin
elif [[ -e "$INSTALL_DIR" && -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
  die "$INSTALL_DIR exists, is not empty and is not a ManQI clone; choose another --dir"
else
  # A private repository needs credentials in the URL (a read-only token) or an SSH URL.
  GIT_TERMINAL_PROMPT=0 git clone "$SOURCE" "$INSTALL_DIR" ||
    die "cannot clone $SOURCE. For a private repository use --source https://<token>@github.com/... or copy the repository to the server and pass its path"
fi
cd "$INSTALL_DIR"
# `latest`: the newest release tag; a pre-release only while there is no release; else main.
TARGET="$REF"
if [[ "$REF" == "latest" ]]; then
  TARGET="$(git tag -l 'v[0-9]*' --sort=-v:refname | { grep -v -- '-' || true; } | head -n 1)"
  if [[ -z "$TARGET" ]]; then TARGET="$(git tag -l 'v[0-9]*' --sort=-v:refname | head -n 1)"; fi
  if [[ -z "$TARGET" ]]; then
    TARGET="main"
    info "No release tags yet: installing main"
  else
    info "Newest release: $TARGET"
  fi
fi
# A branch follows its remote; a tag or commit is checked out as it is.
if git rev-parse --verify --quiet "refs/remotes/origin/$TARGET" >/dev/null; then
  git checkout -q -B "$TARGET" "origin/$TARGET"
else
  git checkout -q --detach "$TARGET" || die "no branch, tag or commit $TARGET in $SOURCE"
fi
TO_VERSION="$(git describe --tags --always)"
info "At $TO_VERSION: $(git log -1 --format='%s')"

# Continue with the installer of the version being installed, which knows what that version
# needs. Once only: it fetches again (nothing new) and picks the same version.
if [[ -z "${MANQI_INSTALLER_RESTARTED:-}" ]] && ! cmp -s "$SELF_COPY" deploy/install-ubuntu.sh; then
  info "Continuing with the installer of $TO_VERSION"
  rm -f "$SELF_COPY"
  trap - EXIT ERR
  MANQI_INSTALLER_RESTARTED=1 MANQI_INSTALLER_FROM="$FROM_VERSION" \
    exec bash "$INSTALL_DIR/deploy/install-ubuntu.sh" "${ORIGINAL_ARGS[@]}"
fi

# ── Configuration ─────────────────────────────────────────────────
step "Writing the configuration"
NEW_INSTALL=0
if [[ -f .env ]]; then
  info ".env exists: kept as it is (edit it and run this script again to change settings)"
  # The port and address of the existing installation, for the checks below.
  PORT="$(sed -n 's/^MANQI_HOST_PORT=//p' .env | tail -n 1)"
  PORT="${PORT:-3000}"
  PUBLIC_URL="$(sed -n 's/^MANQI_PUBLIC_URL=//p' .env | tail -n 1)"
else
  NEW_INSTALL=1
  if [[ -z "$PUBLIC_URL" ]]; then
    IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1) }' | head -n 1)"
    IP="${IP:-$(hostname -I | awk '{ print $1 }')}"
    PUBLIC_URL="$([[ -n "$TLS_CERT" ]] && echo https || echo http)://${IP}:${PORT}"
  fi
  # Letters and digits only: the password is placed in a connection URL.
  DB_PASSWORD="$(openssl rand -hex 24)"
  umask 077
  cat >.env <<EOF
# Written by deploy/install-ubuntu.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Every setting is
# described in .env.example. After a change: sudo bash deploy/install-ubuntu.sh (or
# docker compose up -d).
POSTGRES_PASSWORD=${DB_PASSWORD}
MANQI_PUBLIC_URL=${PUBLIC_URL}
MANQI_HOST_PORT=${PORT}
MANQI_INSTALLATION_NAME="${INSTALLATION_NAME}"
EOF
  umask 022
  info "Wrote .env (readable by root only) with a random database password"
fi
info "Address: ${PUBLIC_URL}"

TLS_REQUEST=""
if [[ -n "$TLS_CERT" ]]; then
  # Read and checked by manqi-cert (any format, the key it belongs to, the name in
  # MANQI_PUBLIC_URL, the chain, the dates) before anything is changed.
  TLS_READY="$(mktemp -d)"
  TLS_HOST="${PUBLIC_URL#*://}"
  TLS_HOST="${TLS_HOST%%/*}"
  TLS_HOST="${TLS_HOST%%:*}"
  TLS_ARGS=(prepare --dir "$INSTALL_DIR" --out "$TLS_READY/out" --name "$TLS_HOST")
  if [[ -n "$TLS_KEY" ]]; then TLS_ARGS+=(--key "$TLS_KEY"); fi
  bash deploy/manqi-cert.sh "${TLS_ARGS[@]}" "$TLS_CERT" ||
    die "the certificate was not installed (see above); nothing else was changed"
  # The container runs as the `node` user (uid 1000): it must read the key.
  install -d -m 0750 -o 1000 -g 1000 certs
  install -m 0644 -o 1000 -g 1000 "$TLS_READY/out/fullchain.pem" certs/manqi.crt
  install -m 0600 -o 1000 -g 1000 "$TLS_READY/out/manqi.key" certs/manqi.key
  TLS_REQUEST="$(cat "$TLS_READY/out/request")"
  rm -rf "$TLS_READY"
  if [[ -f compose.override.yaml ]] && ! grep -q 'install-ubuntu.sh' compose.override.yaml; then
    warn "compose.override.yaml exists and was not written by this script: add the TLS settings to it yourself (docs/OPERATIONS.md, HTTPS)"
  else
    cat >compose.override.yaml <<'EOF'
# Written by deploy/install-ubuntu.sh: built-in HTTPS with the certificate in ./certs, and MQTT
# over TLS on 8883 (the plain MQTT port is closed when TLS is on). Replace the files in ./certs
# and run `docker compose up -d --force-recreate manqi` to renew the certificate.
services:
  manqi:
    environment:
      MANQI_TLS_CERT_FILE: /certs/manqi.crt
      MANQI_TLS_KEY_FILE: /certs/manqi.key
    volumes:
      - ./certs:/certs:ro
    ports:
      - "8883:8883"
EOF
    info "Built-in HTTPS on with the given certificate (compose.override.yaml)"
  fi
fi
if [[ -f certs/manqi.crt ]]; then SCHEME=https; else SCHEME=http; fi

# ── Host ports ────────────────────────────────────────────────────
step "Checking the host ports"
# The value of KEY in .env (last one wins, quotes removed), or DEFAULT.
env_value() {
  local value
  value="$(sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '"'"'")"
  echo "${value:-$2}"
}
# Sets KEY=VALUE in .env, replacing an earlier value.
set_env() {
  if grep -q "^$1=" .env; then
    sed -i "s/^$1=.*/$1=$2/" .env
  else
    echo "$1=$2" >>.env
  fi
}
# Host ports published by this installation's own containers: in use by us, not a conflict.
# None when the containers are not running (a first install): grep then finds nothing.
OWN_PORTS=" $(docker ps --filter label=com.docker.compose.project=manqi --format '{{.Ports}}' |
  { grep -oE ':[0-9]+->' || true; } | tr -d ':>-' | sort -u | tr '\n' ' ')"
port_taken() {
  [[ "$OWN_PORTS" != *" $1 "* ]] && [[ -n "$(ss -ltnH "( sport = :$1 )" 2>/dev/null)" ]]
}
# "by <program>" for the listener on a port, as far as ss can tell.
holder() {
  local name
  name="$(ss -ltnpH "( sport = :$1 )" 2>/dev/null | grep -oE '"[^"]+"' | head -n 1 | tr -d '"')"
  echo "by ${name:-another program}"
}

# PostgreSQL is published on 127.0.0.1 for administration only; nothing outside the server
# connects to it, so another free port is chosen (an existing PostgreSQL often holds 5432).
PG_PORT="$(env_value MANQI_POSTGRES_HOST_PORT 5432)"
if port_taken "$PG_PORT"; then
  FREE=""
  for candidate in $(seq 5433 5532); do
    if ! port_taken "$candidate"; then FREE="$candidate"; break; fi
  done
  [[ -n "$FREE" ]] || die "port $PG_PORT is in use and no free port was found in 5433–5532 for PostgreSQL"
  info "Port $PG_PORT is used $(holder "$PG_PORT"): PostgreSQL is published on 127.0.0.1:$FREE instead (MANQI_POSTGRES_HOST_PORT in .env)"
  set_env MANQI_POSTGRES_HOST_PORT "$FREE"
  PG_PORT="$FREE"
fi
# ManQI and MQTT are what users and sensors connect to: never moved silently.
MQTT_PORT="$(env_value MANQI_MQTT_HOST_PORT 1883)"
CONFLICTS=()
if port_taken "$PORT"; then
  CONFLICTS+=("ManQI port $PORT is used $(holder "$PORT"): set MANQI_HOST_PORT in $INSTALL_DIR/.env (or --port on a first install)")
fi
if port_taken "$MQTT_PORT"; then
  CONFLICTS+=("MQTT port $MQTT_PORT is used $(holder "$MQTT_PORT") (often a Mosquitto broker): set MANQI_MQTT_HOST_PORT in $INSTALL_DIR/.env")
fi
if [[ "$SCHEME" == "https" ]] && port_taken 8883; then
  CONFLICTS+=("MQTT over TLS port 8883 is used $(holder 8883): change it in $INSTALL_DIR/compose.override.yaml")
fi
if [[ ${#CONFLICTS[@]} -gt 0 ]]; then
  for conflict in "${CONFLICTS[@]}"; do warn "$conflict"; done
  die "free the ports above or change them as shown, then run the script again"
fi
MQTTS_NOTE=""
if [[ "$SCHEME" == "https" ]]; then MQTTS_NOTE=", MQTT/TLS 8883"; fi
info "Free: ManQI $PORT, MQTT $MQTT_PORT$MQTTS_NOTE, PostgreSQL 127.0.0.1:$PG_PORT"

# ── Backup before an upgrade ──────────────────────────────────────
manqi_cli() { docker compose exec -T manqi node src/server/cli.ts "$@"; }
if [[ -n "$(docker compose ps -q --status running manqi 2>/dev/null)" ]]; then
  if [[ "$BACKUP" -eq 1 ]]; then
    step "Backing up the database before the upgrade"
    # The running (old) version backs up into its backup directory (Admin → System shows it).
    if ! BACKUP_OUTPUT="$(manqi_cli backup 2>&1)"; then
      echo "$BACKUP_OUTPUT" | sed 's/^/    /' >&2
      die "the backup failed, so nothing was changed. Fix the cause (Admin → System), or upgrade without a backup with --no-backup"
    fi
    echo "$BACKUP_OUTPUT" | sed 's/^/    /'
  else
    warn "upgrading without a backup first (--no-backup)"
  fi
fi

# ── Containers ────────────────────────────────────────────────────
step "Building ManQI and starting PostgreSQL and ManQI (the first build takes a few minutes)"
docker compose pull postgres
docker compose build --pull manqi
docker compose up -d --remove-orphans
# ManQI reads the certificate at start-up only, and `up` leaves an unchanged container running.
if [[ -n "$TLS_CERT" ]]; then docker compose up -d --no-deps --force-recreate manqi; fi

step "Waiting for ManQI to answer"
HEALTH_URL="${SCHEME}://127.0.0.1:${PORT}/health"
for attempt in $(seq 1 90); do
  if curl -fsSk --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    info "ManQI is up ($HEALTH_URL)"
    # The key of a request made with manqi-cert is in certs/ now.
    if [[ -n "$TLS_REQUEST" ]]; then rm -f "$TLS_REQUEST".key "$TLS_REQUEST".csr "$TLS_REQUEST".name; fi
    break
  fi
  if [[ $attempt -eq 90 ]]; then
    docker compose ps
    docker compose logs --tail 40 manqi
    die "ManQI did not answer within 3 minutes; the log above shows why"
  fi
  sleep 2
done

# ── Demo data or first admin ─────────────────────────────────────
CREDENTIALS="$INSTALL_DIR/demo-credentials.txt"
USERS=$(docker compose exec -T postgres sh -c 'psql -tAq -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "select count(*) from users"' | tr -d '[:space:]')

if [[ "$DEMO" -eq 1 && "$USERS" == "0" ]]; then
  step "Loading the demo plant, demo users and sample work"
  umask 077
  if OUTPUT="$(manqi_cli seed --with-activity 2>&1)"; then
    {
      echo "ManQI demo accounts, created $(date -u +%Y-%m-%dT%H:%M:%SZ). Invented data for testing."
      echo "Change the passwords (or disable the accounts) before real use."
      echo
      echo "$OUTPUT"
    } >"$CREDENTIALS"
    umask 022
    echo "$OUTPUT" | sed 's/^/    /'
    info ""
    info "Saved to $CREDENTIALS (readable by root only)."
  else
    umask 022
    echo "$OUTPUT" | sed 's/^/    /' >&2
    die "the demo data could not be loaded. Start over with: cd $INSTALL_DIR && docker compose down -v && sudo bash deploy/install-ubuntu.sh"
  fi
elif [[ "$USERS" == "0" ]]; then
  step "First sign-in"
  TOKEN_LINE="$(docker compose logs --no-color manqi 2>/dev/null | grep 'First-run setup' | tail -n 1 || true)"
  info "Open ${PUBLIC_URL}/setup and create the first administrator with the setup token:"
  info "${TOKEN_LINE:-(not found yet: see 'docker compose logs manqi | grep First-run')}"
else
  info "The installation has ${USERS} users: no demo data loaded."
  if [[ -f "$CREDENTIALS" ]]; then info "Demo sign-in details: $CREDENTIALS"; fi
fi

# ── Version and the upgrade command ──────────────────────────────
echo "$REF" >"$REF_FILE"
# The image each rebuild replaces stays behind untagged; remove those so the system disk, where
# Docker keeps images, does not fill up over many upgrades. Tagged images are left alone.
PRUNED="$(docker image prune -f 2>/dev/null | sed -n 's/^Total reclaimed space: //p')"
if [[ -n "$PRUNED" && "$PRUNED" != "0B" ]]; then info "Removed superseded images: $PRUNED"; fi
if [[ -z "$FROM_VERSION" ]]; then
  CHANGE="installed $TO_VERSION"
elif [[ "$FROM_VERSION" == "$TO_VERSION" ]]; then
  CHANGE="rebuilt $TO_VERSION (no new version; base image updates applied)"
else
  CHANGE="upgraded from $FROM_VERSION to $TO_VERSION"
fi
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $CHANGE (ref $REF)" >>install-history.log
cat >/usr/local/bin/manqi-upgrade <<UPGRADE
#!/bin/sh
# Written by ManQI's deploy/install-ubuntu.sh: upgrades the ManQI installed in $INSTALL_DIR.
# Options as for the installer, e.g. --ref v1.2.0 (see --help).
exec bash "$INSTALL_DIR/deploy/install-ubuntu.sh" --dir "$INSTALL_DIR" "\$@"
UPGRADE
chmod 0755 /usr/local/bin/manqi-upgrade
cat >/usr/local/bin/manqi-cert <<CERT
#!/bin/sh
# Written by ManQI's deploy/install-ubuntu.sh: the HTTPS certificate of the ManQI installed in
# $INSTALL_DIR (request, install, status; see --help).
exec bash "$INSTALL_DIR/deploy/manqi-cert.sh" --dir "$INSTALL_DIR" "\$@"
CERT
chmod 0755 /usr/local/bin/manqi-cert

# ── Summary ───────────────────────────────────────────────────────
step "Done: $CHANGE"
info "ManQI:          ${PUBLIC_URL}"
info "Request portal: ${PUBLIC_URL}/request"
info "Install dir:    ${INSTALL_DIR} (settings in .env)"
info "Status:         cd ${INSTALL_DIR} && docker compose ps"
info "Logs:           cd ${INSTALL_DIR} && docker compose logs -f manqi"
info "Upgrade:        sudo manqi-upgrade   (follows: $REF; history in install-history.log)"
if [[ "$SCHEME" == "https" ]]; then
  info "Certificate:    sudo manqi-cert status   (renew: sudo manqi-cert request)"
fi
info "Start over:     cd ${INSTALL_DIR} && docker compose down -v   (deletes all data)"
if [[ "$SCHEME" == "http" ]]; then
  info ""
  info "Plain HTTP: fine for browsers on PCs. Phones need HTTPS for the camera, the installed"
  info "app, offline work and push. For a certificate from your own CA: sudo manqi-cert request"
  info "(it shows the steps), or put a reverse proxy with a certificate in front of port ${PORT}."
fi
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  info ""
  info "ufw is active. Docker publishes ports past ufw: ${PORT} and MQTT (1883 or 8883) are"
  info "reachable from the network regardless of ufw rules."
fi
