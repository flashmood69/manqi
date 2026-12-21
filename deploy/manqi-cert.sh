#!/usr/bin/env bash
# manqi-cert: the HTTPS certificate of a ManQI installed with deploy/install-ubuntu.sh, from
# your own certificate authority (docs/OPERATIONS.md, "Certificates with manqi-cert"). The
# installer installs it as the command `manqi-cert`.
#
#   request   makes a new private key on this server (it never leaves it) and a certificate
#             request for ManQI's address, and prints the next steps for the CA;
#   install   takes what the CA returned (a .p7b with the chain, a .pfx with its own key, or
#             PEM/.cer files), checks it, puts it in use and restarts ManQI. If ManQI does not
#             come back with the new certificate, the old one is put back;
#   status    shows the certificate in use and when it expires.
#
# Before `install` changes anything it checks that the certificate belongs to a key it has,
# is for ManQI's address, is a server certificate, is valid now, is not valid for more than
# 825 days (iPhones refuse those), and that its chain is complete up to the CA.
#
# Usage (as root, e.g. with sudo):
#   sudo manqi-cert request [--name NAME]
#   sudo manqi-cert install FILE... [--key FILE] [--force]
#   sudo manqi-cert status
#   sudo bash manqi-cert.sh request --name NAME     before ManQI is installed; then give the
#                                                   certificate to the installer (--tls-cert)
#
# Options:
#   --name NAME     The name users open (default: the host of MANQI_PUBLIC_URL in .env)
#   --key FILE      The private key, for a certificate requested elsewhere (PEM)
#   --force         Accept a certificate valid for more than 825 days
#   --dir DIR       Install directory (default /opt/manqi)
#   -h, --help      Show this help
#
# For the installer only: prepare --out DIR [--name NAME] [--key FILE] [--force] FILE...
# runs the same checks and writes DIR/fullchain.pem and DIR/manqi.key without changing ManQI.

set -Eeuo pipefail

INSTALL_DIR="/opt/manqi"
STATE_DIR="/var/lib/manqi-cert"
COMMAND=""
NAME=""
KEY_FILE=""
OUT_DIR=""
FORCE=0
FILES=()

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33mWarning:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31mError:\033[0m %s\n' "$*" >&2
  exit 1
}
trap 'die "manqi-cert stopped at line $LINENO (exit code $?)"' ERR
usage() { sed -n '/^# Usage/,/^# For the installer/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

need_value() { [[ $# -ge 2 && -n "$2" ]] || die "$1 needs a value (see --help)"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) need_value "$@"; INSTALL_DIR="${2%/}"; shift 2 ;;
    --name) need_value "$@"; NAME="$2"; shift 2 ;;
    --key) need_value "$@"; KEY_FILE="$2"; shift 2 ;;
    --out) need_value "$@"; OUT_DIR="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) die "unknown option $1 (see --help)" ;;
    *)
      if [[ -z "$COMMAND" ]]; then COMMAND="$1"; else FILES+=("$1"); fi
      shift
      ;;
  esac
done
[[ -n "$COMMAND" ]] || { usage; exit 2; }
[[ $EUID -eq 0 ]] || die "run as root: sudo manqi-cert $COMMAND"
command -v openssl >/dev/null 2>&1 || die "openssl is not installed (apt-get install openssl)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ── Helpers ───────────────────────────────────────────────────────
ENV_FILE="$INSTALL_DIR/.env"
installed() { [[ -f "$ENV_FILE" && -f "$INSTALL_DIR/compose.yaml" ]]; }
# The value of KEY in .env (last one wins, quotes removed), or DEFAULT.
env_value() {
  local value=""
  if [[ -f "$ENV_FILE" ]]; then value="$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '"'"'")"; fi
  echo "${value:-$2}"
}
# The host of MANQI_PUBLIC_URL, e.g. manqi.example.com.
public_host() {
  local url host
  url="$(env_value MANQI_PUBLIC_URL "")"
  host="${url#*://}"
  host="${host%%/*}"
  echo "${host%%:*}"
}
is_ip() { [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; }
valid_name() { [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; }
# These print nothing (and still succeed) for a file they cannot read.
pub_hash() { { openssl "$1" -in "$2" -noout -pubkey 2>/dev/null | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1; } || true; }
key_hash() { { openssl pkey -in "$1" -pubout -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1; } || true; }
fingerprint() { openssl x509 -in "$1" -noout -fingerprint -sha256 | cut -d= -f2; }
san_of() { { openssl x509 -in "$1" -noout -ext subjectAltName 2>/dev/null | sed -n '2,$p' | tr -d ' ' | paste -sd, -; } || true; }
end_epoch() { date -u -d "$(openssl x509 -in "$1" -noout -enddate | cut -d= -f2)" +%s; }
start_epoch() { date -u -d "$(openssl x509 -in "$1" -noout -startdate | cut -d= -f2)" +%s; }
day_of() { date -u -d "@$1" +%Y-%m-%d; }

# ── Reading what the CA returned ──────────────────────────────────
mkdir -p "$WORK/certs" "$WORK/keys" "$WORK/tmp"
# A new, unique file name in $WORK/certs or $WORK/keys.
new_file() { mktemp --suffix=.pem "$WORK/$1/XXXXXX"; }
# One PEM certificate per file in $WORK/certs.
add_cert() {
  local out
  out="$(new_file certs)"
  openssl x509 -in "$1" -inform "$2" -out "$out" 2>/dev/null || { rm -f "$out"; return 1; }
}
# Every certificate of a PEM bundle.
add_pem_bundle() {
  local f
  awk -v dir="$WORK/tmp" '/-----BEGIN CERTIFICATE-----/ { n++; f = dir "/b" n ".pem" } f { print > f } /-----END CERTIFICATE-----/ { close(f); f = "" }' "$1"
  for f in "$WORK"/tmp/b*.pem; do
    [[ -e "$f" ]] || continue
    add_cert "$f" PEM
    rm -f "$f"
  done
}
add_pkcs7() { # FILE FORM
  openssl pkcs7 -in "$1" -inform "$2" -print_certs -out "$WORK/tmp/p7.pem" 2>/dev/null || return 1
  add_pem_bundle "$WORK/tmp/p7.pem"
}
load_pfx() {
  local f="$1" opt
  if [[ -z "${MANQI_PFX_PASSWORD+x}" ]]; then
    [[ -r /dev/tty ]] || die "$f needs its password: run this in a terminal"
    read -rsp "Password of $(basename "$f"): " MANQI_PFX_PASSWORD </dev/tty
    echo >&2
  fi
  export MANQI_PFX_PASSWORD
  # Older Windows exports use algorithms OpenSSL 3 only reads with -legacy.
  for opt in "" "-legacy"; do
    # shellcheck disable=SC2086
    if openssl pkcs12 $opt -in "$f" -passin env:MANQI_PFX_PASSWORD -nokeys -out "$WORK/tmp/pfx-certs.pem" 2>/dev/null &&
      openssl pkcs12 $opt -in "$f" -passin env:MANQI_PFX_PASSWORD -nocerts -nodes -out "$WORK/tmp/pfx-key.pem" 2>/dev/null; then
      add_pem_bundle "$WORK/tmp/pfx-certs.pem"
      openssl pkey -in "$WORK/tmp/pfx-key.pem" -out "$(new_file keys)" 2>/dev/null ||
        die "$f has no private key: export it again with 'Yes, export the private key'"
      rm -f "$WORK"/tmp/pfx-*.pem
      return 0
    fi
  done
  die "cannot open $f: wrong password, or not a .pfx file"
}
load_file() {
  local f="$1" norm blocks b label
  [[ -r "$f" ]] || die "cannot read $f"
  case "${f,,}" in
    *.pfx | *.p12) load_pfx "$f"; return ;;
    *.csr | *.req) die "$f is the certificate request; give the certificate the CA returned (the .p7b)" ;;
  esac
  norm="$WORK/tmp/norm"
  tr -d '\r' <"$f" >"$norm"
  if grep -q -- '-----BEGIN ' "$norm"; then
    # Each PEM block on its own; Windows tools also label a PKCS#7 chain "CERTIFICATE".
    blocks="$WORK/tmp/blocks"
    rm -rf "$blocks"
    mkdir -p "$blocks"
    awk -v dir="$blocks" '/^-----BEGIN / { n++; f = dir "/" n } f { print > f } /^-----END / { close(f); f = "" }' "$norm"
    for b in "$blocks"/*; do
      [[ -e "$b" ]] || continue
      label="$(head -n 1 "$b" | sed 's/^-----BEGIN //; s/-----$//')"
      case "$label" in
        *"CERTIFICATE REQUEST"*) die "$f is the certificate request; give the certificate the CA returned (the .p7b)" ;;
        *"PRIVATE KEY"*)
          openssl pkey -in "$b" -passin pass: -out "$(new_file keys)" 2>/dev/null ||
            die "cannot read the private key in $f (a key with a password is not supported: export it without one)"
          ;;
        PKCS7) add_pkcs7 "$b" PEM || die "cannot read the chain in $f" ;;
        *)
          if ! add_cert "$b" PEM; then
            sed '1d;$d' "$b" | base64 -d >"$WORK/tmp/der" 2>/dev/null || die "cannot read $f"
            add_pkcs7 "$WORK/tmp/der" DER || die "$f holds something that is not a certificate"
          fi
          ;;
      esac
    done
  else
    add_cert "$f" DER || add_pkcs7 "$f" DER ||
      die "$f is not a certificate, a .p7b or a .pfx"
  fi
}

# Reads FILES and the keys, checks everything and leaves the result in $WORK/ready:
# fullchain.pem, manqi.key, and request (the request files the key came from, if any).
prepare_certificate() {
  local f c k cert_hash leaf="" key="" key_source="" request="" n cur next_c root="" sh ih
  [[ ${#FILES[@]} -gt 0 ]] || die "give the file the CA returned, e.g. sudo manqi-cert install ~/manqi.p7b"
  [[ -n "$NAME" ]] || die "the name ManQI is reached by is unknown: give --name"
  for f in "${FILES[@]}"; do load_file "$f"; done
  if [[ -n "$KEY_FILE" ]]; then
    [[ -r "$KEY_FILE" ]] || die "cannot read $KEY_FILE"
    openssl pkey -in "$KEY_FILE" -out "$(new_file keys)" 2>/dev/null || die "$KEY_FILE is not a private key without a password"
  fi
  # Remove duplicate certificates (a .p7b and a .cer of the same certificate, say).
  declare -A seen=()
  for c in "$WORK"/certs/*.pem; do
    [[ -e "$c" ]] || continue
    f="$(fingerprint "$c")"
    if [[ -n "${seen[$f]:-}" ]]; then rm -f "$c"; else seen[$f]=1; fi
  done
  compgen -G "$WORK/certs/*.pem" >/dev/null || die "no certificate found in ${FILES[*]}"

  # The server certificate is the one whose key is here: given, in the .pfx, made by
  # `manqi-cert request` (the newest request first), or the key in use.
  local keys=()
  for k in "$WORK"/keys/*.pem; do [[ -e "$k" ]] && keys+=("$k"); done
  if [[ -d "$STATE_DIR" ]]; then
    while IFS= read -r k; do keys+=("$k"); done < <(ls -1t "$STATE_DIR"/request-*.key 2>/dev/null || true)
  fi
  # Last, the key in use: the same certificate again, or one renewed elsewhere for the same key.
  if [[ -r "$INSTALL_DIR/certs/manqi.key" ]]; then keys+=("$INSTALL_DIR/certs/manqi.key"); fi
  [[ ${#keys[@]} -gt 0 ]] || die "no private key for this certificate on this server. Make the request here with 'sudo manqi-cert request', or give a .pfx with its key, or --key"
  for c in "$WORK"/certs/*.pem; do
    cert_hash="$(pub_hash x509 "$c")"
    for k in "${keys[@]}"; do
      if [[ "$(key_hash "$k")" == "$cert_hash" ]]; then
        leaf="$c"
        key="$k"
        break 2
      fi
    done
  done
  if [[ -z "$leaf" ]]; then
    die "none of the certificates belongs to a key on this server (was the request made on another server, or made again after this certificate was issued?). Certificates found: $(for c in "$WORK"/certs/*.pem; do openssl x509 -in "$c" -noout -subject | sed 's/^subject=//'; done | paste -sd';' -)"
  fi
  if [[ "$key" == "$STATE_DIR"/request-*.key ]]; then
    request="${key%.key}"
    key_source="the request made on $(date -r "$key" +%Y-%m-%d)"
  elif [[ "$key" == "$INSTALL_DIR/certs/manqi.key" ]]; then
    key_source="the key in use"
  else
    key_source="the given key"
  fi

  # The chain: from the server certificate up through the CAs found; a self-signed one is the root.
  : >"$WORK/inter.pem"
  cur="$leaf"
  for n in 1 2 3 4 5 6; do
    sh="$(openssl x509 -in "$cur" -noout -subject_hash)"
    ih="$(openssl x509 -in "$cur" -noout -issuer_hash)"
    [[ "$sh" != "$ih" ]] || break
    next_c=""
    for c in "$WORK"/certs/*.pem; do
      [[ "$c" != "$cur" && "$(openssl x509 -in "$c" -noout -subject_hash)" == "$ih" ]] && { next_c="$c"; break; }
    done
    [[ -n "$next_c" ]] || break
    if [[ "$(openssl x509 -in "$next_c" -noout -subject_hash)" == "$(openssl x509 -in "$next_c" -noout -issuer_hash)" ]]; then
      root="$next_c"
      break
    fi
    cat "$next_c" >>"$WORK/inter.pem"
    cur="$next_c"
  done

  local args=(-purpose sslserver)
  if is_ip "$NAME"; then args+=(-verify_ip "$NAME"); else args+=(-verify_hostname "$NAME"); fi
  if [[ -s "$WORK/inter.pem" ]]; then args+=(-untrusted "$WORK/inter.pem"); fi
  if [[ -n "$root" ]]; then args+=(-CAfile "$root"); fi
  local out
  if ! out="$(openssl verify "${args[@]}" "$leaf" 2>&1)"; then
    case "$out" in
      *"hostname mismatch"* | *"IP address mismatch"*)
        die "the certificate is for $(san_of "$leaf" || true), not for $NAME (the name users open). Request it again for $NAME" ;;
      *"unable to get local issuer certificate"* | *"unable to get issuer certificate"*)
        die "the chain is incomplete: the certificate of the CA \"$(openssl x509 -in "$cur" -noout -issuer | sed 's/^issuer=//')\" is missing. Give the .p7b that certreq wrote (it has the whole chain), or add the CA's certificate file" ;;
      *"certificate has expired"*) die "the certificate has expired ($(openssl x509 -in "$leaf" -noout -enddate | cut -d= -f2))" ;;
      *"not yet valid"*) die "the certificate is not valid yet ($(openssl x509 -in "$leaf" -noout -startdate | cut -d= -f2)); check this server's clock" ;;
      *"unsupported certificate purpose"* | *"unsuitable certificate purpose"*) die "this is not a server certificate (no 'Server Authentication'): use the Web Server template" ;;
      *) die "the certificate does not check out: $(echo "$out" | grep -i error | head -n 2 | paste -sd' ' -)" ;;
    esac
  fi
  local days=$((($(end_epoch "$leaf") - $(start_epoch "$leaf")) / 86400))
  if [[ "$days" -gt 825 && "$FORCE" -eq 0 ]]; then
    die "the certificate is valid for $days days: iPhones refuse server certificates valid for more than 825 days. Ask the CA for a shorter one (2 years is fine), or accept it with --force"
  fi
  local left=$((($(end_epoch "$leaf") - $(date -u +%s)) / 86400))
  if [[ "$left" -lt 30 ]]; then warn "the certificate expires in $left days"; fi

  mkdir -p "$WORK/ready"
  cat "$leaf" "$WORK/inter.pem" >"$WORK/ready/fullchain.pem"
  openssl pkey -in "$key" -out "$WORK/ready/manqi.key" 2>/dev/null
  echo "$request" >"$WORK/ready/request"
  LEAF="$leaf"
  info "Certificate: $(san_of "$leaf"), valid until $(day_of "$(end_epoch "$leaf")") ($days days in all)"
  info "Issued by:   $(openssl x509 -in "$leaf" -noout -issuer | sed 's/^issuer=//')$([[ -s "$WORK/inter.pem" ]] && echo ", chain with $(grep -c 'BEGIN CERTIFICATE' "$WORK/inter.pem") intermediate CA")"
  info "Key:         from $key_source"
  info "Checks:      name, server use, dates and chain: OK"
}

forget_request() { [[ -n "$1" ]] && rm -f "$1".key "$1".csr "$1".name || true; }

# ── request ───────────────────────────────────────────────────────
cmd_request() {
  [[ -n "$NAME" ]] || NAME="$(public_host)"
  [[ -n "$NAME" ]] || die "give the name users open: sudo bash $0 request --name manqi.example.com"
  if is_ip "$NAME" && [[ -z "$(env_value MANQI_PUBLIC_URL "")" || "$(public_host)" == "$NAME" ]]; then
    warn "ManQI's address is the IP address $NAME. A certificate works best for a name: give --name with the DNS name users will open"
  fi
  valid_name "$NAME" || die "$NAME is not a server name"
  local san ts base user home ip
  if is_ip "$NAME"; then san="IP:$NAME"; else san="DNS:$NAME"; fi
  install -d -m 0700 "$STATE_DIR"
  ts="$(date -u +%Y%m%d%H%M%S)"
  base="$STATE_DIR/request-$ts"
  ( umask 077 && openssl req -new -newkey rsa:2048 -nodes -keyout "$base.key" -out "$base.csr" \
    -subj "/CN=$NAME" -addext "subjectAltName=$san" 2>/dev/null ) || die "openssl could not make the request"
  echo "$NAME" >"$base.name"
  user="${SUDO_USER:-}"
  if [[ -n "$user" && "$user" != "root" ]]; then
    home="$(getent passwd "$user" | cut -d: -f6)"
    install -m 0644 -o "$user" -g "$(id -gn "$user")" "$base.csr" "$home/manqi.csr"
  else
    user="root"
    home="$(pwd)"
    install -m 0644 "$base.csr" "$home/manqi.csr"
  fi
  ip="$(hostname -I 2>/dev/null | awk '{ print $1 }')"

  step "Certificate request for $NAME"
  info "Request: $home/manqi.csr"
  info "The private key stays on this server ($STATE_DIR, readable by root only)."
  step "Next: on a Windows PC in the domain, in PowerShell, in an empty folder"
  info "scp $user@$NAME:manqi.csr ."
  info "certreq -submit -attrib \"CertificateTemplate:WebServer\" manqi.csr manqi.cer manqi.p7b"
  info "scp manqi.p7b $user@$NAME:"
  info ""
  info "certreq opens a window to pick the CA. If it says the request is pending, the CA's"
  info "administrator issues it (certsrv.msc → Pending Requests → Issue); then fetch it with"
  info "the number certreq printed: certreq -retrieve <number> manqi.cer manqi.p7b"
  info "If your CA's server template has another name, use that instead of WebServer."
  info "If $NAME does not resolve yet, use the server's address${ip:+ ($ip)} in the two scp lines."
  step "Then here"
  if installed && grep -qs 'MANQI_TLS_CERT_FILE' "$INSTALL_DIR/compose.override.yaml"; then
    info "sudo manqi-cert install ~/manqi.p7b"
  elif installed; then
    info "ManQI runs on plain HTTP now. Set in $ENV_FILE:"
    info "  MANQI_PUBLIC_URL=https://$NAME   and   MANQI_HOST_PORT=443"
    info "then: sudo manqi-upgrade --tls-cert ~/manqi.p7b"
  else
    info "Install ManQI with the certificate:"
    info "  sudo bash install-ubuntu.sh --port 443 --public-url https://$NAME --tls-cert ~/manqi.p7b [other options]"
  fi
}

# ── install ───────────────────────────────────────────────────────
wait_for_manqi() { # PORT
  local i
  for i in $(seq 1 60); do
    curl -fsSk --max-time 3 "https://127.0.0.1:$1/health" >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}
served_fingerprint() { # PORT
  { openssl s_client -connect "127.0.0.1:$1" -servername "$NAME" </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2; } || true
}

cmd_install() {
  installed || die "ManQI is not installed in $INSTALL_DIR. On a new server give the certificate to the installer: --tls-cert FILE"
  cd "$INSTALL_DIR"
  if ! grep -qs 'MANQI_TLS_CERT_FILE' compose.override.yaml; then
    die "ManQI runs on plain HTTP. To turn HTTPS on, set MANQI_PUBLIC_URL=https://<name> and MANQI_HOST_PORT=443 in $ENV_FILE, then: sudo manqi-upgrade --tls-cert ${FILES[0]:-FILE}"
  fi
  [[ -n "$NAME" ]] || NAME="$(public_host)"
  local port
  port="$(env_value MANQI_HOST_PORT 3000)"

  step "Checking the certificate"
  prepare_certificate
  local new_fp
  new_fp="$(fingerprint "$LEAF")"
  if [[ -f certs/manqi.crt && "$(fingerprint certs/manqi.crt)" == "$new_fp" ]]; then
    info "This certificate is already in use: nothing to do"
    forget_request "$(cat "$WORK/ready/request")"
    return 0
  fi

  step "Putting it in use"
  install -d -m 0750 -o 1000 -g 1000 certs
  local had_old=0
  if [[ -f certs/manqi.crt && -f certs/manqi.key ]]; then
    cp -p certs/manqi.crt certs/manqi.crt.old
    cp -p certs/manqi.key certs/manqi.key.old
    had_old=1
  fi
  # The container runs as the `node` user (uid 1000): it must read the key.
  install -m 0644 -o 1000 -g 1000 "$WORK/ready/fullchain.pem" certs/manqi.crt
  install -m 0600 -o 1000 -g 1000 "$WORK/ready/manqi.key" certs/manqi.key
  info "Restarting ManQI (a few seconds without service)"
  docker compose up -d --force-recreate manqi >/dev/null 2>&1 || true
  if wait_for_manqi "$port" && [[ "$(served_fingerprint "$port")" == "$new_fp" ]]; then
    rm -f certs/manqi.crt.old certs/manqi.key.old
    forget_request "$(cat "$WORK/ready/request")"
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) certificate installed: $(san_of "$LEAF"), valid until $(day_of "$(end_epoch "$LEAF")") (manqi-cert)" >>install-history.log
    step "Done: ManQI serves the new certificate"
    info "Valid until $(day_of "$(end_epoch "$LEAF")"). Renew around $(day_of $(($(end_epoch "$LEAF") - 30 * 86400))): sudo manqi-cert request"
    return 0
  fi

  warn "ManQI did not come back with the new certificate:"
  docker compose logs --tail 20 manqi 2>&1 | sed 's/^/    /' >&2 || true
  if [[ "$had_old" -eq 1 ]]; then
    mv -f certs/manqi.crt.old certs/manqi.crt
    mv -f certs/manqi.key.old certs/manqi.key
    docker compose up -d --force-recreate manqi >/dev/null 2>&1 || true
    if wait_for_manqi "$port"; then
      die "the old certificate is back in use and ManQI is running. The new one was not installed (see the log above)"
    fi
    die "the old certificate is back, but ManQI does not answer either: see 'cd $INSTALL_DIR && docker compose logs manqi'"
  fi
  die "ManQI does not answer with the new certificate: see 'cd $INSTALL_DIR && docker compose logs manqi'"
}

# ── prepare (for the installer) ───────────────────────────────────
cmd_prepare() {
  [[ -n "$OUT_DIR" ]] || die "prepare needs --out DIR"
  prepare_certificate
  install -d -m 0700 "$OUT_DIR"
  install -m 0644 "$WORK/ready/fullchain.pem" "$OUT_DIR/fullchain.pem"
  install -m 0600 "$WORK/ready/manqi.key" "$OUT_DIR/manqi.key"
  install -m 0600 "$WORK/ready/request" "$OUT_DIR/request"
}

# ── status ────────────────────────────────────────────────────────
cmd_status() {
  local crt="$INSTALL_DIR/certs/manqi.crt" port served left r
  step "Certificate"
  if [[ ! -f "$crt" ]]; then
    if installed; then info "None: ManQI runs on plain HTTP ($(env_value MANQI_PUBLIC_URL ""))"; else info "ManQI is not installed in $INSTALL_DIR"; fi
  else
    left=$((($(end_epoch "$crt") - $(date -u +%s)) / 86400))
    info "For:         $(san_of "$crt")"
    info "Issued by:   $(openssl x509 -in "$crt" -noout -issuer | sed 's/^issuer=//')"
    info "Valid until: $(day_of "$(end_epoch "$crt")") ($left days left)"
    if [[ "$left" -lt 0 ]]; then
      warn "the certificate has expired: sudo manqi-cert request"
    elif [[ "$left" -lt 30 ]]; then
      warn "renew it now: sudo manqi-cert request"
    fi
    port="$(env_value MANQI_HOST_PORT 3000)"
    [[ -n "$NAME" ]] || NAME="$(public_host)"
    served="$(served_fingerprint "$port" || true)"
    if [[ -z "$served" ]]; then
      info "In use:      ManQI does not answer on port $port right now"
    elif [[ "$served" == "$(fingerprint "$crt")" ]]; then
      info "In use:      yes, ManQI serves it on port $port"
    else
      warn "ManQI serves another certificate on port $port: restart it (cd $INSTALL_DIR && docker compose up -d --force-recreate manqi)"
    fi
  fi
  if compgen -G "$STATE_DIR/request-*.key" >/dev/null; then
    step "Requests waiting for their certificate"
    for r in "$STATE_DIR"/request-*.key; do
      info "$(cat "${r%.key}.name" 2>/dev/null || echo '?'), made $(date -r "$r" '+%Y-%m-%d %H:%M')"
    done
    info "Install the certificate with: sudo manqi-cert install ~/manqi.p7b"
  fi
}

case "$COMMAND" in
  request) cmd_request ;;
  install) cmd_install ;;
  prepare) cmd_prepare ;;
  status) cmd_status ;;
  *) die "unknown command $COMMAND (request, install or status; see --help)" ;;
esac
