#!/usr/bin/env bash
#
# Vault Finance — interactive server installer (Linux / macOS).
#
# Asks a few questions (where to store data, which port, AI, owner account,
# email, optional NetBird so people can reach the server away from home),
# writes docker/.env, brings up the Docker Compose stack, and — if you want —
# creates your owner account. Safe to re-run: it reads your existing answers
# from docker/.env as defaults.
#
#   bash installers/server/install-server.sh
#
# Flags:
#   --dry-run   Show the .env and planned actions without touching Docker.
#   --yes       Accept all defaults / existing values, no prompts (CI/headless).
#
set -euo pipefail

# ---- locate the repo + compose dir -----------------------------------------
# This script lives at installers/server/ — the repo root is two levels up.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/../.." &>/dev/null && pwd)"
COMPOSE_DIR="$REPO_DIR/docker"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.yml"
ENV_FILE="$COMPOSE_DIR/.env"
# Written by vault-storage.sh when the data is passphrase-locked.
STORAGE_CONF="${VAULT_STORAGE_CONF:-/etc/vault-finance-storage.conf}"

DRY_RUN=0
ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --yes|-y) ASSUME_YES=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//' | sed '1d'; exit 0 ;;
    *) echo "unknown flag: $arg (try --help)" >&2; exit 2 ;;
  esac
done

# ---- pretty output ----------------------------------------------------------
if [ -t 1 ]; then B=$'\033[1m'; DIM=$'\033[2m'; GRN=$'\033[32m'; YLW=$'\033[33m'; RED=$'\033[31m'; RST=$'\033[0m'; else B= DIM= GRN= YLW= RED= RST=; fi
say()  { printf '%s\n' "$*"; }
hdr()  { printf '\n%s%s%s\n' "$B" "$*" "$RST"; }
ok()   { printf '%s✓%s %s\n' "$GRN" "$RST" "$*"; }
warn() { printf '%s!%s %s\n' "$YLW" "$RST" "$*"; }
die()  { printf '%s✗ %s%s\n' "$RED" "$*" "$RST" >&2; exit 1; }

# ask VAR "Prompt" "default" — reads a line, falls back to default.
ask() {
  local __var="$1" __prompt="$2" __default="${3:-}" __reply=""
  if [ "$ASSUME_YES" = "1" ]; then printf -v "$__var" '%s' "$__default"; return; fi
  if [ -n "$__default" ]; then
    read -r -p "$__prompt ${DIM}[$__default]${RST} " __reply || true
  else
    read -r -p "$__prompt " __reply || true
  fi
  printf -v "$__var" '%s' "${__reply:-$__default}"
}

# ask_secret VAR "Prompt" — hidden input, no default echoed.
ask_secret() {
  local __var="$1" __prompt="$2" __reply=""
  if [ "$ASSUME_YES" = "1" ]; then printf -v "$__var" '%s' ""; return; fi
  read -r -s -p "$__prompt " __reply || true; echo
  printf -v "$__var" '%s' "$__reply"
}

# yesno "Prompt" default(y/n) -> returns 0 for yes
yesno() {
  local __prompt="$1" __default="${2:-n}" __reply=""
  if [ "$ASSUME_YES" = "1" ]; then [ "$__default" = "y" ]; return; fi
  local hint="[y/N]"; [ "$__default" = "y" ] && hint="[Y/n]"
  read -r -p "$__prompt $hint " __reply || true
  __reply="${__reply:-$__default}"
  case "$__reply" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

rand() { # url-safe-ish random token
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 16
  else head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

# json_str "value" -> a safely-quoted JSON string literal (handles \ and ").
json_str() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '"%s"' "$s"
}

# Read an existing value out of docker/.env (for re-run defaults).
envget() {
  local key="$1"
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^${key}=//p" "$ENV_FILE" | head -n1
}

# Make sure `docker info` works, telling apart "daemon stopped" from "no
# permission" — they need different fixes. Offers to start the daemon.
docker_preflight() {
  local err me
  err="$(docker info 2>&1 >/dev/null)" && return 0
  me="$(id -un)"

  if printf '%s' "$err" | grep -qi 'permission denied'; then
    # `id -nG <user>` reads the group database; plain `id -nG` reflects this
    # shell's session, which only picks up new groups after a re-login.
    if id -nG "$me" | grep -qw docker; then
      die "You're in the 'docker' group, but this shell doesn't know yet. Log out and back in (or run 'newgrp docker'), then re-run."
    fi
    die "User '$me' can't talk to Docker. Run:
    sudo usermod -aG docker $me
    newgrp docker        # or log out and back in
  then re-run this installer."
  fi

  # Anything else means the daemon isn't reachable — usually just not started.
  if command -v systemctl >/dev/null 2>&1 && [ "$ASSUME_YES" != "1" ]; then
    warn "The Docker daemon isn't running."
    if yesno "Start it now (and on every boot) with 'sudo systemctl enable --now docker'?" "y"; then
      sudo systemctl enable --now docker || die "Couldn't start Docker. Check: sudo systemctl status docker"
      docker_preflight   # re-check: permission problems show up only once it's running
      return
    fi
  fi
  if command -v systemctl >/dev/null 2>&1; then
    die "The Docker daemon isn't running. Start it with 'sudo systemctl enable --now docker', then re-run."
  fi
  die "The Docker daemon isn't running. Start Docker (Docker Desktop on macOS), then re-run.
  Docker said: $err"
}

# ---- preflight --------------------------------------------------------------
hdr "Vault Finance server installer"
if [ "$ASSUME_YES" != "1" ]; then
  say "This sets up your own Vault Finance server. It takes about 10 minutes."
  say ""
  say "  • You'll answer 6 short questions. Suggestions are in ${DIM}[brackets]${RST}: press Enter to take them."
  say "  • Optional steps can be skipped and done later; the app works without them."
  say "  • Nothing changes until you confirm at the end. Re-run this any time to change an answer."
  say ""
  read -r -p "Press Enter to begin (Ctrl+C to quit) " _ || true
fi
[ -f "$COMPOSE_FILE" ] || die "Can't find $COMPOSE_FILE — run this from a Vault Finance checkout."

DC=""
if docker compose version >/dev/null 2>&1; then DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then DC="docker-compose"
fi
if [ "$DRY_RUN" != "1" ]; then
  command -v docker >/dev/null 2>&1 || die "Docker isn't installed. See https://docs.docker.com/engine/install/ then re-run."
  [ -n "$DC" ] || die "Docker Compose plugin not found. Install it (https://docs.docker.com/compose/install/) then re-run."
  docker_preflight
  ok "Docker and Compose detected ($DC)"
else
  DC="${DC:-docker compose}"
  warn "Dry run — Docker will not be touched."
fi

# ---- questions --------------------------------------------------------------
hdr "Step 1 of 6 · Where should Vault store its files?"
say "${DIM}Holds the database, uploaded receipts, TLS cert, and (if enabled) AI models.${RST}"
say "${DIM}Use a path on a big/dedicated drive if you have one.${RST}"
DEF_DISK="$(envget VAULT_DISK)"; DEF_DISK="${DEF_DISK:-$COMPOSE_DIR/data}"
ask VAULT_DISK "Data directory:" "$DEF_DISK"
# Resolve to an absolute path so Compose never guesses.
case "$VAULT_DISK" in
  /*) : ;;                                   # already absolute
  ~*) VAULT_DISK="${VAULT_DISK/#\~/$HOME}" ;;
  *)  VAULT_DISK="$COMPOSE_DIR/$VAULT_DISK" ;;
esac

# True when PATH (or the nearest folder above it that exists) sits on an
# encrypted block device — LUKS full-disk encryption, or our own vault volume.
on_encrypted_disk() {
  local p="$1" src
  while [ ! -e "$p" ] && [ "$p" != / ]; do p="$(dirname "$p")"; done
  src="$(findmnt -no SOURCE --target "$p" 2>/dev/null | sed 's/\[.*//')" || return 1
  [ -n "$src" ] && lsblk -nso TYPE "$src" 2>/dev/null | grep -qx crypt
}

hdr "Step 1 of 6 · Lock your data with a passphrase"
STORAGE_SETUP=0
if [ -f "$STORAGE_CONF" ]; then
  # Locked: writing into the empty mountpoint would put data on the plain disk.
  mountpoint -q "$VAULT_DISK" 2>/dev/null \
    || die "Your data is locked. Unlock it first: bash installers/server/vault-storage.sh unlock"
  ok "Passphrase-locked storage is already set up (installers/server/vault-storage.sh)."
elif [ "$(uname -s)" != Linux ]; then
  warn "Passphrase-locked storage needs Linux. Put $VAULT_DISK on an encrypted disk (FileVault on macOS)."
elif on_encrypted_disk "$VAULT_DISK"; then
  ok "$VAULT_DISK is on an encrypted disk."
else
  say "${DIM}Your finances are stored unencrypted on this disk unless you lock them away.${RST}"
  say "${DIM}With this on, everything in $VAULT_DISK lives in an encrypted volume: nobody can${RST}"
  say "${DIM}read it without your passphrase, and after a restart the server waits until you${RST}"
  say "${DIM}unlock it (bash installers/server/vault-storage.sh unlock).${RST}"
  if [ "$ASSUME_YES" = "1" ]; then
    warn "Skipped in --yes mode (it needs you to type a passphrase). Set it up later: bash installers/server/vault-storage.sh create"
  elif yesno "Lock your data with a passphrase? (recommended)" "y"; then
    STORAGE_SETUP=1
  else
    warn "Your data will be readable by anyone who can read this disk."
  fi
fi

hdr "Step 2 of 6 · Which port should the server use?"
say "${DIM}The apps connect to this port. Keep 8443 unless something else on this machine uses it.${RST}"
DEF_PORT="$(envget VAULT_PORT)"; DEF_PORT="${DEF_PORT:-8443}"
ask VAULT_PORT "Port:" "$DEF_PORT"
[[ "$VAULT_PORT" =~ ^[0-9]+$ ]] || die "Port must be a number (got '$VAULT_PORT')."

# The database password never leaves the Docker network: no need to ask.
POSTGRES_PASSWORD="$(envget POSTGRES_PASSWORD)"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$(rand)}"

hdr "Step 3 of 6 · Local AI (optional)"
say "${DIM}Runs an Ollama model on this machine so nothing leaves your hardware.${RST}"
say "${DIM}The app works fully without it; you can turn AI on later in Settings.${RST}"
DEF_MODEL="$(envget OLLAMA_MODEL)"; DEF_MODEL="${DEF_MODEL:-llama3.1:8b}"
PULL_MODEL=""
if yesno "Enable the bundled local AI now?" "n"; then
  ask OLLAMA_MODEL "Model to use:" "$DEF_MODEL"
  PULL_MODEL="$OLLAMA_MODEL"
else
  OLLAMA_MODEL="$DEF_MODEL"
fi

hdr "Step 4 of 6 · Owner account (optional)"
say "${DIM}The owner runs the household. Create your login now, or skip: the app asks the first time you connect.${RST}"
OWNER_EMAIL=""; OWNER_NAME=""; OWNER_PW=""
if yesno "Create the owner account now?" "n"; then
  ask OWNER_EMAIL "  Email:" ""
  ask OWNER_NAME  "  Display name:" ""
  while :; do
    ask_secret OWNER_PW "  Password (min 10 chars):"
    ask_secret OWNER_PW2 "  Confirm password:"
    [ "${#OWNER_PW}" -ge 10 ] || { warn "Too short — at least 10 characters."; continue; }
    [ "$OWNER_PW" = "$OWNER_PW2" ] || { warn "Passwords don't match."; continue; }
    break
  done
fi

hdr "Step 5 of 6 · Email (optional)"
say "${DIM}Lets the server email invites to your family and send you alerts.${RST}"
say "${DIM}Skip it and you copy invite messages from the app and send them yourself.${RST}"
SMTP_HOST="$(envget SMTP_HOST)"; SMTP_PORT="$(envget SMTP_PORT)"; SMTP_USER="$(envget SMTP_USER)"
SMTP_PASS="$(envget SMTP_PASS)"; SMTP_SECURE="$(envget SMTP_SECURE)"; MAIL_FROM="$(envget MAIL_FROM)"
if [ -n "$SMTP_HOST" ]; then
  ok "Email is set up: ${SMTP_USER:-no login} via $SMTP_HOST."
  SET_MAIL="$(yesno "Change it?" "n" && echo 1 || echo 0)"
else
  SET_MAIL="$(yesno "Set up email now?" "n" && echo 1 || echo 0)"
fi
while [ "$SET_MAIL" = "1" ]; do
  say "  1) Gmail"
  say "  2) Another email provider (you need its SMTP server, port, user and password)"
  ask MAIL_KIND "Choose 1 or 2:" "1"
  if [ "$MAIL_KIND" = "1" ]; then
    SMTP_HOST=smtp.gmail.com; SMTP_PORT=587; SMTP_SECURE=false
    say ""
    say "Gmail needs an ${B}app password${RST}, not your normal password:"
    say "  1. Turn on 2-Step Verification: ${B}https://myaccount.google.com/signinoptions/twosv${RST}"
    say "  2. Open ${B}https://myaccount.google.com/apppasswords${RST}, type the name Vault Finance, click Create."
    say "  3. Paste the 16-letter password Google shows (spaces are fine)."
    ask SMTP_USER "  Gmail address:" "$SMTP_USER"
    ask_secret SMTP_PASS "  App password (hidden):"
    SMTP_PASS="${SMTP_PASS// /}"
  else
    ask SMTP_HOST "  SMTP server (e.g. smtp.example.com):" "$SMTP_HOST"
    ask SMTP_PORT "  Port (587 for STARTTLS, 465 for SSL):" "${SMTP_PORT:-587}"
    ask SMTP_USER "  Login (usually your email address):" "$SMTP_USER"
    ask_secret SMTP_PASS "  Password (hidden):"
    SMTP_SECURE=false; [ "$SMTP_PORT" = "465" ] && SMTP_SECURE=true
  fi
  MAIL_FROM="Vault Finance <$SMTP_USER>"
  # Check the login now rather than finding out when an invite fails.
  # The password goes to curl on stdin, never on its command line.
  if command -v curl >/dev/null 2>&1; then
    scheme=smtp; [ "$SMTP_SECURE" = "true" ] && scheme=smtps
    rc=0
    printf 'user = "%s:%s"\n' "$SMTP_USER" "$SMTP_PASS" \
      | curl -sS --max-time 20 -K - --ssl-reqd --url "$scheme://$SMTP_HOST:$SMTP_PORT" -X NOOP >/dev/null 2>&1 || rc=$?
    if [ "$rc" = "0" ]; then ok "Signed in to $SMTP_HOST: email works."; break
    elif [ "$rc" = "67" ]; then
      warn "$SMTP_HOST refused that login. For Gmail, use an app password, not your normal one."
    else
      warn "Couldn't reach $SMTP_HOST:$SMTP_PORT to check the login (curl error $rc)."
    fi
    yesno "Try again?" "y" || { yesno "Keep these settings anyway?" "n" && break; SMTP_HOST=""; SMTP_PASS=""; break; }
  else
    break
  fi
done
[ -n "$SMTP_HOST" ] || { SMTP_PORT=""; SMTP_USER=""; SMTP_PASS=""; SMTP_SECURE=""; MAIL_FROM=""; }

hdr "Step 6 of 6 · Reach it away from home with NetBird (optional)"
say "${DIM}Skip this if everyone uses the app at home. With it, your family's apps reach this${RST}"
say "${DIM}server from anywhere through a private network, with nothing opened to the internet:${RST}"
say "${DIM}their invite carries a connection code and the app sets NetBird up for them.${RST}"
NETBIRD_MANAGEMENT_URL="$(envget NETBIRD_MANAGEMENT_URL)"
NETBIRD_SETUP_KEY="$(envget NETBIRD_SETUP_KEY)"
APP_PUBLIC_URL="$(envget APP_PUBLIC_URL)"
NB_SERVER_KEY=""
NB_ON=0
command -v netbird >/dev/null 2>&1 && netbird status 2>/dev/null | grep -q '^Management: Connected' && NB_ON=1

# nb_api METHOD PATH [JSON] — NetBird management API. The token goes to curl
# on stdin, never on its command line.
nb_api() {
  local args=(-fsS --max-time 20 -K - -X "$1" -H 'content-type: application/json')
  [ -n "${3:-}" ] && args+=(--data-binary "$3")
  printf 'header = "Authorization: Token %s"\n' "$NB_PAT" | curl "${args[@]}" "$NETBIRD_MANAGEMENT_URL/api$2"
}
# nb_json 'python expression on d' — reads JSON on stdin.
nb_json() { python3 -c "import json,sys; d=json.load(sys.stdin); a=sys.argv[2:]; print($1)" _ "${@:2}"; }
nb_group() { # nb_group NAME -> id (created if missing)
  local id
  id="$(nb_api GET /groups | nb_json 'next((g["id"] for g in d if g["name"]==a[0]), "")' "$1")" || return 1
  [ -n "$id" ] || id="$(nb_api POST /groups "{\"name\":\"$1\"}" | nb_json 'd["id"]')" || return 1
  printf '%s' "$id"
}
nb_key() { # nb_key NAME one-off|reusable SECONDS GROUP_ID -> key
  local limit=0; [ "$2" = "one-off" ] && limit=1
  nb_api POST /setup-keys "{\"name\":\"$1\",\"type\":\"$2\",\"expires_in\":$3,\"auto_groups\":[\"$4\"],\"usage_limit\":$limit,\"ephemeral\":false}" \
    | nb_json 'd["key"]'
}
# Creates the groups, a rule that lets invited people reach only this port,
# and the keys. Leaves anything that already exists alone.
nb_auto() {
  local srv ppl
  srv="$(nb_group vault)" && ppl="$(nb_group vault-users)" || return 1
  ok "Groups ready: vault (this server), vault-users (invited people)"
  if ! nb_api GET /policies | nb_json 'any(p["name"]=="vault-users -> vault" for p in d)' | grep -q True; then
    nb_api POST /policies "{\"name\":\"vault-users -> vault\",\"description\":\"Vault Finance: invited people reach the app only\",\"enabled\":true,\"rules\":[{\"name\":\"vault app\",\"enabled\":true,\"action\":\"accept\",\"bidirectional\":false,\"protocol\":\"tcp\",\"ports\":[\"$VAULT_PORT\"],\"sources\":[\"$ppl\"],\"destinations\":[\"$srv\"]}]}" >/dev/null || return 1
  fi
  ok "Rule ready: invited people reach port $VAULT_PORT on this server, nothing else"
  if [ "$NB_ON" != "1" ]; then
    NB_SERVER_KEY="$(nb_key vault-server one-off 3600 "$srv")" || return 1
  fi
  if [ -z "$NETBIRD_SETUP_KEY" ]; then
    NETBIRD_SETUP_KEY="$(nb_key "vault-users (invites)" reusable 31536000 "$ppl")" || return 1
    ok "Made the key that goes in invites (valid for a year)"
  fi
  if nb_api GET /policies | nb_json 'any(p["name"]=="Default" and p["enabled"] for p in d)' | grep -q True; then
    warn "Your NetBird still has its 'Default' rule, which lets every device reach every other."
    warn "To keep invited people to Vault only, turn it off: dashboard → Access Control → Policies."
  fi
}

if yesno "Set up NetBird?" "$([ -n "$NETBIRD_MANAGEMENT_URL" ] && echo y || echo n)"; then
  say ""
  say "You need a NetBird account. The easiest: sign up free at ${B}https://app.netbird.io${RST}"
  say "(its address is https://api.netbird.io), or run your own NetBird server."
  while :; do
    ask NETBIRD_MANAGEMENT_URL "  NetBird server address:" "${NETBIRD_MANAGEMENT_URL:-https://api.netbird.io}"
    NETBIRD_MANAGEMENT_URL="${NETBIRD_MANAGEMENT_URL%/}"
    case "$NETBIRD_MANAGEMENT_URL" in https://*) break ;; *) warn "Must start with https://." ;; esac
  done
  [ "$NB_ON" = "1" ] && ok "This machine is already on NetBird."
  say ""
  say "Let the installer do the NetBird setup for you with an access token:"
  say "  NetBird dashboard → ${B}Team → Users${RST} → your name → ${B}Create Token${RST} (1 day is enough)."
  say "${DIM}It's used once, right now, and not saved. Leave it blank to make the keys yourself.${RST}"
  ask_secret NB_PAT "  Access token (hidden):"
  AUTO=0
  if [ -n "$NB_PAT" ]; then
    if ! command -v python3 >/dev/null 2>&1; then
      warn "python3 is needed for this (install it, or make the keys yourself below)."
    elif [ "$DRY_RUN" = "1" ]; then
      ok "Dry run: would create the vault and vault-users groups, the port $VAULT_PORT rule and the keys."; AUTO=1
    elif nb_auto; then
      AUTO=1
    else
      warn "That didn't work (wrong token or address?). Make the keys yourself instead:"
    fi
  fi
  NB_PAT=""
  if [ "$AUTO" != "1" ]; then
    say "${DIM}In the NetBird dashboard:${RST}"
    say "${DIM}  1. Create a group for this server (vault) and one for people (vault-users).${RST}"
    say "${DIM}  2. Add an access policy: vault-users -> vault, TCP port $VAULT_PORT only.${RST}"
    say "${DIM}  3. Create a one-off setup key with auto-group 'vault' (for this server), and a${RST}"
    say "${DIM}     reusable setup key with auto-group 'vault-users' (shared in invites).${RST}"
    [ "$NB_ON" = "1" ] || ask_secret NB_SERVER_KEY "  One-off setup key for THIS server (hidden):"
    ask_secret NB_PEOPLE_KEY "  Reusable setup key for invited people (hidden, blank = keep current):"
    [ -n "$NB_PEOPLE_KEY" ] && NETBIRD_SETUP_KEY="$NB_PEOPLE_KEY"
  fi
  for k in "$NB_SERVER_KEY" "$NETBIRD_SETUP_KEY"; do
    [ -z "$k" ] || [[ "$k" =~ ^[A-Za-z0-9-]{8,100}$ ]] || die "That setup key doesn't look right (letters, digits and dashes only)."
  done
else
  NETBIRD_MANAGEMENT_URL=""; NETBIRD_SETUP_KEY=""
fi

# ---- write docker/.env ------------------------------------------------------
POSTGRES_USER="$(envget POSTGRES_USER)"; POSTGRES_USER="${POSTGRES_USER:-vault}"
POSTGRES_DB="$(envget POSTGRES_DB)"; POSTGRES_DB="${POSTGRES_DB:-vault}"

ENV_CONTENT="# Generated by installers/server/install-server.sh on $(date -u +%FT%TZ). Edit freely.

# All persistent data lives under this directory.
VAULT_DISK=$VAULT_DISK

# HTTPS port published on the host.
VAULT_PORT=$VAULT_PORT

# Postgres (internal to the compose network).
POSTGRES_USER=$POSTGRES_USER
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
POSTGRES_DB=$POSTGRES_DB

# Local AI (Ollama). OLLAMA_HOST=ollama is the bundled service; point it at
# another machine on your network to use an Ollama running elsewhere.
OLLAMA_HOST=ollama
OLLAMA_PORT=11434
OLLAMA_MODEL=$OLLAMA_MODEL

LOG_LEVEL=info
"
if [ -n "$SMTP_HOST" ]; then ENV_CONTENT+="
# Outbound email (invites, alerts).
SMTP_HOST=$SMTP_HOST
SMTP_PORT=$SMTP_PORT
SMTP_USER=$SMTP_USER
SMTP_PASS=$SMTP_PASS
SMTP_SECURE=$SMTP_SECURE
MAIL_FROM=$MAIL_FROM
"; fi
# Settings this installer doesn't ask about are carried over unchanged.
for key in SURVEY_URL \
           AI_HOST_PROXMOX_URL AI_HOST_PROXMOX_NODE AI_HOST_VMID AI_HOST_PROXMOX_TOKEN AI_HOST_PROXMOX_FINGERPRINT \
           UPDATE_CHECK_ENABLED UPDATE_OPERATOR_MANAGED VAULT_VERSION; do
  val="$(envget "$key")"
  [ -n "$val" ] && ENV_CONTENT+="$key=$val
"
done

hdr "Review"
say "Configuration to be written to ${B}$ENV_FILE${RST}:"
# Passwords and keys stay off the screen.
say "$DIM$(printf '%s' "$ENV_CONTENT" | sed -E 's/^((POSTGRES_PASSWORD|SMTP_PASS|NETBIRD_SETUP_KEY|AI_HOST_PROXMOX_TOKEN)=).+/\1•••• (hidden)/')$RST"
say "Data directory : ${B}$VAULT_DISK${RST}"
say "Server URL     : ${B}https://localhost:$VAULT_PORT${RST}"
[ -n "$PULL_MODEL" ] && say "Will pull model: ${B}$PULL_MODEL${RST} (this can be several GB)"
[ -n "$OWNER_EMAIL" ] && say "Owner account  : ${B}$OWNER_EMAIL${RST}"
[ -n "$SMTP_HOST" ] && say "Email          : ${B}$SMTP_USER${RST} via $SMTP_HOST"
[ -n "$NETBIRD_MANAGEMENT_URL" ] && say "NetBird        : ${B}$NETBIRD_MANAGEMENT_URL${RST}${NB_SERVER_KEY:+ (this server joins it; asks for sudo)}"

# ---- summary (also shown by --dry-run, as a preview) ------------------------
show_summary() {
  LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"; LAN_IP="${LAN_IP:-<this-machine-ip>}"
  # The fingerprint the app shows on first connect, so it can be checked here.
  FP=""
  if [ "$READY" = "1" ] && command -v openssl >/dev/null 2>&1; then
    FP="$(openssl s_client -connect "localhost:$VAULT_PORT" </dev/null 2>/dev/null \
      | openssl x509 -noout -fingerprint -sha256 2>/dev/null | sed 's/^[^=]*=//')"
  fi
  RELEASES="https://github.com/nomad9021/vault-finance/releases/latest"
  hdr "${GRN}Your server is running.${RST} What to do next:"
  say ""
  say "${B}1. Install the app${RST} on your computer (Windows, Mac or Linux) or Android phone:"
  say "     $RELEASES"
  say "${B}2. Connect.${RST} Open the app and type this address:"
  say "     ${B}https://$LAN_IP:$VAULT_PORT${RST}   (on this machine: https://localhost:$VAULT_PORT)"
  if [ -n "$FP" ]; then
    say "${B}3. Check the fingerprint.${RST} The app shows one the first time. It must match:"
    say "     ${B}$FP${RST}"
  else
    say "${B}3. Check the fingerprint.${RST} The app shows one the first time; compare it with:"
    say "     ${DIM}openssl s_client -connect localhost:$VAULT_PORT </dev/null | openssl x509 -noout -fingerprint -sha256${RST}"
  fi
  if [ -n "$OWNER_EMAIL" ]; then
    say "${B}4. Sign in${RST} as $OWNER_EMAIL. A guided tour shows you around."
  else
    say "${B}4. Create your owner account${RST} when the app asks. A guided tour then shows you around."
  fi
  say "${B}5. Invite your family${RST} from Settings → Members.$([ -n "$SMTP_HOST" ] && echo " The server emails them the steps." || echo " Copy the invite message and send it yourself.")"
  if [ -n "${NB_IP:-}" ]; then
    say "     Away from home they use ${B}https://$NB_IP:$VAULT_PORT${RST}: their invite's connection code sets that up."
  else
    say "     ${DIM}Away from home: re-run this installer and set up NetBird (step 6), or use Tailscale.${RST}"
  fi
  say ""
  say "${DIM}Data lives in $VAULT_DISK. Back it up: bash installers/server/backup-server.sh${RST}"
  say "${DIM}Status: (cd docker && $DC ps)   Logs: (cd docker && $DC logs -f server)   Update: bash installers/server/update-server.sh${RST}"
  say "${DIM}Full guide: docs/self-hosting.md${RST}"
  if [ -f "$STORAGE_CONF" ]; then
    say ""; say "${B}Your data is passphrase-locked.${RST} After this machine restarts, the server stays"
    say "off until you run:  ${B}bash installers/server/vault-storage.sh unlock${RST}"
  fi
}

if [ "$DRY_RUN" = "1" ]; then
  READY=0
  say ""; say "${DIM}Preview of the screen you get at the end:${RST}"
  show_summary
  echo; ok "Dry run complete — nothing was changed."
  exit 0
fi

echo
yesno "Write this config and start the server?" "y" || die "Aborted — nothing changed."

if [ "$STORAGE_SETUP" = "1" ]; then
  hdr "Creating your passphrase-locked storage"
  bash "$SCRIPT_DIR/vault-storage.sh" create --mount "$VAULT_DISK" \
    || die "Encrypted storage wasn't set up — nothing else was changed. Re-run the installer to try again."
fi
if [ -n "$NETBIRD_MANAGEMENT_URL" ]; then
  hdr "Joining NetBird"
  if ! command -v netbird >/dev/null 2>&1; then
    say "${DIM}Installing NetBird from its official package source (asks for sudo)…${RST}"
    nb_installer="$(mktemp)"
    curl -fsSL https://pkgs.netbird.io/install.sh -o "$nb_installer" || die "Couldn't download NetBird's installer."
    sudo sh "$nb_installer" || die "Installing NetBird failed."
    rm -f "$nb_installer"
  fi
  if [ -n "$NB_SERVER_KEY" ]; then
    # Through a private file so the key never shows in the process list.
    nb_key="$(mktemp)"; chmod 600 "$nb_key"; printf '%s' "$NB_SERVER_KEY" > "$nb_key"
    sudo netbird up --management-url "$NETBIRD_MANAGEMENT_URL" --setup-key-file "$nb_key" --hostname vault \
      || { rm -f "$nb_key"; die "NetBird didn't accept this server's setup key."; }
    rm -f "$nb_key"
  fi
  NB_IP=""
  for _ in $(seq 1 15); do
    NB_IP="$(netbird status 2>/dev/null | sed -n 's/^NetBird IP: \([0-9.]*\).*/\1/p')"
    [ -n "$NB_IP" ] && break; sleep 2
  done
  if [ -n "$NB_IP" ]; then
    ok "On NetBird as $NB_IP"
    # Invites use this address: it works for invited people wherever they are.
    APP_PUBLIC_URL="https://$NB_IP:$VAULT_PORT"
  else
    warn "NetBird hasn't connected yet; invites will use the address the app connects with."
  fi
  ENV_CONTENT+="
# NetBird: invites carry a connection code with these (docs/self-hosting.md).
NETBIRD_MANAGEMENT_URL=$NETBIRD_MANAGEMENT_URL
NETBIRD_SETUP_KEY=$NETBIRD_SETUP_KEY
"
fi
[ -n "$APP_PUBLIC_URL" ] && ENV_CONTENT+="APP_PUBLIC_URL=$APP_PUBLIC_URL
"
mkdir -p "$VAULT_DISK"/{postgres,vault,redis,ollama,update}
# Holds the database password: readable by you alone.
( umask 077; printf '%s' "$ENV_CONTENT" > "$ENV_FILE" )
chmod 600 "$ENV_FILE"
ok "Wrote $ENV_FILE (readable only by you)"
ok "Created data directories under $VAULT_DISK"

# ---- bring up the stack -----------------------------------------------------
hdr "Building and starting the stack"
say "${DIM}First run compiles the server image and pulls Postgres/Redis/Ollama — give it a few minutes.${RST}"
( cd "$COMPOSE_DIR" && $DC up -d --build )
# The server runs as the image's unprivileged `vault` user, but mkdir above
# made its bind-mounted data dir owned by whoever ran this script.
( cd "$COMPOSE_DIR" && $DC run --rm --no-deps --user root --entrypoint sh server -c 'chown -R vault:vault /data && chmod 700 /data' \
    && $DC restart server >/dev/null ) \
  || warn "Couldn't hand $VAULT_DISK/vault to the container's vault user — the server may not be able to write there."
ok "Containers are up."

# ---- wait for health --------------------------------------------------------
hdr "Waiting for the API to come up"
STATUS_URL="https://localhost:$VAULT_PORT/api/v1/setup/status"
READY=0
for i in $(seq 1 60); do
  if curl -ksf "$STATUS_URL" >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
[ "$READY" = "1" ] && ok "API is responding at https://localhost:$VAULT_PORT" \
  || warn "API didn't respond in time. Check: (cd docker && $DC logs -f server)"

# ---- optional owner setup ---------------------------------------------------
if [ -n "$OWNER_EMAIL" ] && [ "$READY" = "1" ]; then
  hdr "Creating your owner account"
  PAYLOAD="{\"ownerEmail\":$(json_str "$OWNER_EMAIL"),\"ownerPassword\":$(json_str "$OWNER_PW"),\"ownerDisplayName\":$(json_str "$OWNER_NAME")}"
  RESP="$(curl -ksS -X POST "https://localhost:$VAULT_PORT/api/v1/setup/complete" \
    -H 'content-type: application/json' \
    --data-binary "$PAYLOAD" || true)"
  if printf '%s' "$RESP" | grep -q 'SETUP_ALREADY_COMPLETE'; then
    warn "An owner account already exists on this server — skipped."
  elif printf '%s' "$RESP" | grep -qi 'error'; then
    warn "Setup responded: $RESP"
  else
    ok "Owner account created for $OWNER_EMAIL"
  fi
fi

# ---- pull AI model ----------------------------------------------------------
if [ -n "$PULL_MODEL" ]; then
  hdr "Pulling AI model: $PULL_MODEL"
  ( cd "$COMPOSE_DIR" && $DC exec -T ollama ollama pull "$PULL_MODEL" ) \
    && ok "Model ready." || warn "Model pull didn't finish — run later: (cd docker && $DC exec ollama ollama pull $PULL_MODEL)"
fi

# ---- in-app updates ---------------------------------------------------------
if [ "$READY" = "1" ] && command -v systemctl >/dev/null 2>&1 \
  && yesno "Let the owner update the server from the app's Settings? (installs a small systemd unit; asks for sudo)" "y"; then
  bash "$SCRIPT_DIR/enable-app-updates.sh" \
    || warn "Couldn't set up in-app updates — run later: bash installers/server/enable-app-updates.sh"
fi


show_summary
