#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
# Installs the separate approver identity for KELVYRON (opt-in, run as root).
#
# Creates: the system user kelvyron-approver, the group kelvyron-approval (the human account is
# added to it so it can reach the socket), a root-owned copy of the runtime in /opt, the daemon home
# /var/lib/kelvyron-approver (0700, Ed25519 key 0600), the pinned public key in
# /etc/kelvyron-approver/approver.pub (root, 0644) and the systemd unit kelvyron-approverd.service.
# An installation made before the rename keeps its names (bootstrap-approver, bootstrap-approval,
# bootstrap-approverd.service) and is updated in place; both present is refused unless --names says
# which one is meant. Idempotent: every step checks the current state first. Every action is
# printed. --dry-run prints the actions without changing anything (and does not need root).
#
# Usage: sudo scripts/install-approver-identity.sh --client-user USER [--dry-run] [--no-start]
#        [--user NAME] [--group NAME] [--node PATH] [--source DIR] [--names kelvyron|bootstrap]
#        [--rp-id ID] [--origin URL[,URL]]
# --rp-id and --origin: the address of the web UI, for passkeys (security.web.rpId and origins of the
# global config; default localhost and http://localhost:7878). Without them, an update keeps the
# ones the installed unit has.
set -euo pipefail

DRY_RUN=0
START=1
APPROVER_USER=
APPROVER_GROUP=
NAMES=
RP_ID=
ORIGINS=
CLIENT_USER="${SUDO_USER:-}"
NODE_BIN="$(command -v node || true)"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREFIX=${KELVYRON_APPROVER_PREFIX:-${BOOTSTRAP_APPROVER_PREFIX:-}}

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --no-start) START=0 ;;
    --user) APPROVER_USER="$2"; shift ;;
    --group) APPROVER_GROUP="$2"; shift ;;
    --client-user) CLIENT_USER="$2"; shift ;;
    --names) NAMES="$2"; shift ;;
    --rp-id) RP_ID="$2"; shift ;;
    --origin) ORIGINS="$2"; shift ;;
    --node) NODE_BIN="$2"; shift ;;
    --source) SOURCE_DIR="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
run() {
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else say "+ $*"; "$@"; fi
}
skip() { say "= $* (already in place)"; }

# Names: kelvyron for a new installation; bootstrap (the former name) for one made before the rename,
# kept so that its account and private key never move; both present is refused, never guessed.
installed() { [ -e "$PREFIX/etc/$1-approver" ] || [ -e "$PREFIX/opt/$1-approver" ] || [ -e "$PREFIX/var/lib/$1-approver" ] || [ -e "$PREFIX/etc/systemd/system/$1-approverd.service" ]; }
case "$NAMES" in
  kelvyron|bootstrap) ;;
  '') if installed kelvyron && installed bootstrap; then
        echo "both the approver identity installed before the rename (bootstrap-approver) and the one named kelvyron-approver are present; say which one to install with --names bootstrap or --names kelvyron (remove the other with scripts/uninstall-approver-identity.sh --names ...)" >&2; exit 2
      elif installed bootstrap; then NAMES=bootstrap; else NAMES=kelvyron; fi ;;
  *) echo "invalid --names (kelvyron or bootstrap)" >&2; exit 2 ;;
esac
APPROVER_USER=${APPROVER_USER:-$NAMES-approver}
APPROVER_GROUP=${APPROVER_GROUP:-$NAMES-approval}
APPROVER_HOME="$PREFIX/var/lib/$NAMES-approver"
INSTALL_DIR="$PREFIX/opt/$NAMES-approver"
ETC_DIR="$PREFIX/etc/$NAMES-approver"
UNIT="$NAMES-approverd.service"
UNIT_FILE="$PREFIX/etc/systemd/system/$UNIT"
RUNTIME_DIR="$NAMES-approver"
SOCKET_PATH="/run/$RUNTIME_DIR/approverd.sock"

valid_name() { [[ "$1" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; }
valid_name "$APPROVER_USER" || { echo "invalid --user" >&2; exit 2; }
valid_name "$APPROVER_GROUP" || { echo "invalid --group" >&2; exit 2; }
[ -n "$CLIENT_USER" ] || { echo "--client-user USER is required (the human account that runs kelvyron)" >&2; exit 2; }
# The web UI address for passkeys: given, else the one the installed unit has, else the daemon default.
if [ -z "$RP_ID" ] && [ -f "$UNIT_FILE" ]; then RP_ID="$(sed -n 's/^ExecStart=.* --rp-id \([^ ]*\).*/\1/p' "$UNIT_FILE")"; fi
if [ -z "$ORIGINS" ] && [ -f "$UNIT_FILE" ]; then ORIGINS="$(sed -n 's/^ExecStart=.* --origin \([^ ]*\).*/\1/p' "$UNIT_FILE")"; fi
if [ -n "$RP_ID" ] && ! [[ "$RP_ID" =~ ^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$ ]]; then echo "invalid --rp-id (a host name such as localhost or kelvyron.localhost)" >&2; exit 2; fi
if [ -n "$ORIGINS" ]; then
  IFS=',' read -r -a ORIGIN_LIST <<< "$ORIGINS"
  for o in "${ORIGIN_LIST[@]}"; do [[ "$o" =~ ^https?://[a-z0-9.-]+(:[0-9]{1,5})?$ ]] || { echo "invalid --origin $o (http(s)://host[:port], comma separated)" >&2; exit 2; }; done
fi
WEB_ARGS="${RP_ID:+ --rp-id $RP_ID}${ORIGINS:+ --origin $ORIGINS}"
valid_name "$CLIENT_USER" || { echo "invalid --client-user" >&2; exit 2; }
[ "$CLIENT_USER" != "$APPROVER_USER" ] || { echo "--client-user must differ from the approver user" >&2; exit 2; }
[ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || { echo "node not found; pass --node PATH" >&2; exit 2; }
[ -f "$SOURCE_DIR/runtime/cli/approverd.mjs" ] || { echo "$SOURCE_DIR does not contain runtime/cli/approverd.mjs; pass --source DIR" >&2; exit 2; }
if [ "$DRY_RUN" != 1 ] && [ "$(id -u)" != 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 1; fi

say "KELVYRON approver identity install (dry-run=$DRY_RUN)"
if [ "$NAMES" = bootstrap ]; then say "  installed before the rename: its names are kept (unit $UNIT)"; fi
say "  approver user: $APPROVER_USER, group: $APPROVER_GROUP, client user: $CLIENT_USER"
say "  node: $NODE_BIN, source: $SOURCE_DIR"

# 1. Group and system user.
if getent group "$APPROVER_GROUP" >/dev/null; then skip "group $APPROVER_GROUP"; else run groupadd --system "$APPROVER_GROUP"; fi
if id -u "$APPROVER_USER" >/dev/null 2>&1; then skip "user $APPROVER_USER"; else
  run useradd --system --user-group --home-dir "$APPROVER_HOME" --no-create-home --shell /usr/sbin/nologin --comment "KELVYRON approval daemon" "$APPROVER_USER"
fi
if id -nG "$CLIENT_USER" 2>/dev/null | tr ' ' '\n' | grep -qx "$APPROVER_GROUP"; then skip "$CLIENT_USER in group $APPROVER_GROUP"; else
  run usermod --append --groups "$APPROVER_GROUP" "$CLIENT_USER"
fi

# 2. Root-owned copy of the runtime: the daemon never runs code the user account can modify.
run install -d -o root -g root -m 0755 "$INSTALL_DIR"
run rm -rf "$INSTALL_DIR/runtime.new"
run cp -R "$SOURCE_DIR/runtime" "$INSTALL_DIR/runtime.new"
run install -o root -g root -m 0644 "$SOURCE_DIR/package.json" "$INSTALL_DIR/package.json"
run chown -R root:root "$INSTALL_DIR/runtime.new"
run chmod -R u=rwX,go=rX "$INSTALL_DIR/runtime.new"
# The node binary is copied too: a node under the user's home (nvm, for example) is writable by the
# user account, and the daemon must not execute anything that account can change.
run install -d -o root -g root -m 0755 "$INSTALL_DIR/bin"
run install -o root -g root -m 0755 "$(readlink -f "$NODE_BIN")" "$INSTALL_DIR/bin/node"
DAEMON_NODE="$INSTALL_DIR/bin/node"
run rm -rf "$INSTALL_DIR/runtime.old"
if [ -d "$INSTALL_DIR/runtime" ]; then run mv "$INSTALL_DIR/runtime" "$INSTALL_DIR/runtime.old"; fi
run mv "$INSTALL_DIR/runtime.new" "$INSTALL_DIR/runtime"
run rm -rf "$INSTALL_DIR/runtime.old"

# 3. Private daemon home and key pair (an existing key is never replaced).
run install -d -o "$APPROVER_USER" -g "$APPROVER_USER" -m 0700 "$APPROVER_HOME"
run runuser -u "$APPROVER_USER" -- "$DAEMON_NODE" "$INSTALL_DIR/runtime/cli/approverd.mjs" init --home "$APPROVER_HOME"

# 4. Pinned public key, root-owned (the runtime refuses a key file owned by the user account).
run install -d -o root -g root -m 0755 "$ETC_DIR"
run install -o root -g root -m 0644 "$APPROVER_HOME/keys/approver.pub" "$ETC_DIR/approver.pub"

# 5. systemd unit.
UNIT_CONTENT="[Unit]
Description=KELVYRON approval daemon (separate approver identity)
After=local-fs.target

[Service]
Type=simple
User=$APPROVER_USER
Group=$APPROVER_GROUP
ExecStart=$DAEMON_NODE $INSTALL_DIR/runtime/cli/approverd.mjs serve --home $APPROVER_HOME --socket $SOCKET_PATH --socket-mode 660$WEB_ARGS
RuntimeDirectory=$RUNTIME_DIR
RuntimeDirectoryMode=0750
UMask=0077
Restart=on-failure
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictNamespaces=yes
LockPersonality=yes
CapabilityBoundingSet=
ReadWritePaths=$APPROVER_HOME

[Install]
WantedBy=multi-user.target
"
if [ -f "$UNIT_FILE" ] && [ "$(cat "$UNIT_FILE")" = "$(printf '%s' "$UNIT_CONTENT")" ]; then skip "unit $UNIT_FILE"; else
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] write $UNIT_FILE (0644):"; printf '%s' "$UNIT_CONTENT" | sed 's/^/[dry-run]   /'; else
    say "+ write $UNIT_FILE (0644)"; umask 022; printf '%s' "$UNIT_CONTENT" > "$UNIT_FILE.new"; chmod 0644 "$UNIT_FILE.new"; mv "$UNIT_FILE.new" "$UNIT_FILE"
  fi
  run systemctl daemon-reload
fi
if [ "$START" = 1 ]; then run systemctl enable "$UNIT"; run systemctl restart "$UNIT"; else say "= --no-start: service not enabled or started"; fi

say ""
say "Next steps (as described in docs/security.md, section \"Separate approver identity\"):"
say "  1. Set the approver passphrase (owned by the daemon, unreadable by $CLIENT_USER):"
say "     sudo -u $APPROVER_USER $DAEMON_NODE $INSTALL_DIR/runtime/cli/approverd.mjs set-passphrase --home $APPROVER_HOME"
say "  2. Log out and back in as $CLIENT_USER (new group membership), then add to the global config.json (~/.kelvyron, or ~/.bootstrap for an existing installation):"
say "     \"security\": { \"approver\": { \"mode\": \"daemon\", \"socket\": \"$SOCKET_PATH\", \"publicKeyFile\": \"/etc/$NAMES-approver/approver.pub\" } }"
say "  3. Check: kelvyron approver status"
