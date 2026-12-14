#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
# Removes the separate approver identity installed by install-approver-identity.sh (run as root).
# Before running it, set "security.approver.mode" back to "in-process" (or remove the key) in the
# global config.json (~/.kelvyron or ~/.bootstrap): in daemon mode KELVYRON fails closed without it.
#
# By default the daemon home (/var/lib/kelvyron-approver, or /var/lib/bootstrap-approver for an
# installation made before the rename: private key, passphrase hash, ledger) is kept, so a reinstall
# keeps the same key; --purge also deletes it. Idempotent; every action is printed; --dry-run prints
# the actions without changing anything (and does not need root).
#
# Usage: sudo scripts/uninstall-approver-identity.sh --client-user USER [--dry-run] [--purge]
#        [--user NAME] [--group NAME] [--names kelvyron|bootstrap]
set -euo pipefail

DRY_RUN=0
PURGE=0
APPROVER_USER=
APPROVER_GROUP=
NAMES=
CLIENT_USER="${SUDO_USER:-}"
PREFIX=${KELVYRON_APPROVER_PREFIX:-${BOOTSTRAP_APPROVER_PREFIX:-}}

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --purge) PURGE=1 ;;
    --user) APPROVER_USER="$2"; shift ;;
    --group) APPROVER_GROUP="$2"; shift ;;
    --client-user) CLIENT_USER="$2"; shift ;;
    --names) NAMES="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
run() { if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else say "+ $*"; "$@"; fi; }
skip() { say "= $* (nothing to do)"; }
# The installation present: kelvyron, or bootstrap for one made before the rename; both is refused.
installed() { [ -e "$PREFIX/etc/$1-approver" ] || [ -e "$PREFIX/opt/$1-approver" ] || [ -e "$PREFIX/var/lib/$1-approver" ] || [ -e "$PREFIX/etc/systemd/system/$1-approverd.service" ]; }
case "$NAMES" in
  kelvyron|bootstrap) ;;
  '') if installed kelvyron && installed bootstrap; then
        echo "both the approver identity installed before the rename (bootstrap-approver) and the one named kelvyron-approver are present; say which one to remove with --names bootstrap or --names kelvyron" >&2; exit 2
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
valid_name() { [[ "$1" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; }
valid_name "$APPROVER_USER" || { echo "invalid --user" >&2; exit 2; }
valid_name "$APPROVER_GROUP" || { echo "invalid --group" >&2; exit 2; }
if [ -n "$CLIENT_USER" ]; then valid_name "$CLIENT_USER" || { echo "invalid --client-user" >&2; exit 2; }; fi
if [ "$DRY_RUN" != 1 ] && [ "$(id -u)" != 0 ]; then echo "run as root (or use --dry-run)" >&2; exit 1; fi

say "KELVYRON approver identity uninstall (dry-run=$DRY_RUN, purge=$PURGE, names=$NAMES)"

if [ -f "$UNIT_FILE" ]; then
  run systemctl disable --now "$UNIT"
  run rm -f "$UNIT_FILE"
  run systemctl daemon-reload
else skip "unit $UNIT_FILE"; fi
if [ -e "$ETC_DIR" ]; then run rm -rf "$ETC_DIR"; else skip "$ETC_DIR"; fi
if [ -e "$INSTALL_DIR" ]; then run rm -rf "$INSTALL_DIR"; else skip "$INSTALL_DIR"; fi
if [ -n "$CLIENT_USER" ] && id -nG "$CLIENT_USER" 2>/dev/null | tr ' ' '\n' | grep -qx "$APPROVER_GROUP"; then
  run gpasswd --delete "$CLIENT_USER" "$APPROVER_GROUP"
else skip "membership of ${CLIENT_USER:-<no client user>} in $APPROVER_GROUP"; fi
if [ "$PURGE" = 1 ]; then
  if [ -e "$APPROVER_HOME" ]; then run rm -rf "$APPROVER_HOME"; else skip "$APPROVER_HOME"; fi
  if id -u "$APPROVER_USER" >/dev/null 2>&1; then run userdel "$APPROVER_USER"; else skip "user $APPROVER_USER"; fi
  if getent group "$APPROVER_GROUP" >/dev/null; then run groupdel "$APPROVER_GROUP"; else skip "group $APPROVER_GROUP"; fi
else
  say "= kept $APPROVER_HOME, user $APPROVER_USER and group $APPROVER_GROUP (use --purge to delete them; the private key is lost then)"
fi
say "Done. Make sure the global config.json (~/.kelvyron or ~/.bootstrap) no longer sets security.approver.mode to \"daemon\"."
