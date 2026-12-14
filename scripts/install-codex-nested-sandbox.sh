#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
# Installs the dedicated bubblewrap copy and the bootstrap_bwrap AppArmor profile that let Codex
# start its own bubblewrap sandbox inside KELVYRON's sandbox. See docs/security.md,
# "Codex nested sandbox (dedicated AppArmor profile)".
#
# Usage:
#   sudo scripts/install-codex-nested-sandbox.sh [--group NAME]   install (idempotent)
#   scripts/install-codex-nested-sandbox.sh --dry-run [--group NAME]
#                                         print every action, check the profile syntax, change nothing
#   scripts/install-codex-nested-sandbox.sh --self-test
#                                         as your normal user: bwrap inside bwrap through the
#                                         dedicated path, prints PASS or FAIL
#
# --group NAME: the copy becomes root:NAME mode 0750, so only members of NAME (and root) can run
# it. The group must already exist (create it with groupadd and add your user with usermod -aG;
# log in again). Without --group the copy is root:root 0755.
#
# The script never edits your KELVYRON configuration; it prints the setting to add.
set -euo pipefail

SRC_BWRAP=/usr/bin/bwrap
DEST_DIR=/usr/local/lib/bootstrap
DEST_BWRAP=$DEST_DIR/bwrap
PROFILE_NAME=bootstrap_bwrap
PROFILE_DEST=/etc/apparmor.d/bootstrap-bwrap
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROFILE_SRC=${KELVYRON_AA_PROFILE_SRC:-${BOOTSTRAP_AA_PROFILE_SRC:-$SCRIPT_DIR/../installer/apparmor/bootstrap-bwrap}}
PARSER=$(command -v apparmor_parser || echo /sbin/apparmor_parser)

DRY_RUN=0; SELF_TEST=0; GROUP=root
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --self-test) SELF_TEST=1 ;;
    --group) shift; GROUP=${1:?--group needs a name} ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
act() { # print the action, run it unless --dry-run
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else say "+ $*"; "$@"; fi
}

self_test() {
  local inner=/usr/bin/bwrap
  local args=(--unshare-pid --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc --)
  local nested=("$inner" --unshare-user --unshare-pid --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc -- /bin/sh -c 'echo NESTED_OK')
  if [ "$(id -u)" = 0 ]; then say "FAIL: run --self-test as your normal user, not root"; return 1; fi
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $DEST_BWRAP ${args[*]} ${nested[*]}"; return 0; fi
  if [ ! -x "$DEST_BWRAP" ]; then say "FAIL: $DEST_BWRAP is missing or not executable by $(id -un)"; return 1; fi
  say "+ $DEST_BWRAP ${args[*]} ${nested[*]}"
  local out
  if out=$("$DEST_BWRAP" "${args[@]}" "${nested[@]}" 2>&1) && [ "$(printf '%s\n' "$out" | tail -n1)" = NESTED_OK ]; then
    say "PASS: a bubblewrap sandbox starts inside a sandbox launched through $DEST_BWRAP"
  else
    say "FAIL: nested sandbox through $DEST_BWRAP: ${out:-no output}"
    say "      check: journalctl -k | grep -E 'apparmor=\"DENIED\".*bwrap' | tail"
    return 1
  fi
  # Control: the stock path should keep its restriction (informational, not a failure).
  if "$SRC_BWRAP" "${args[@]}" "${nested[@]}" >/dev/null 2>&1; then
    say "NOTE: nesting also works through $SRC_BWRAP (no user namespace restriction for it on this host)"
  else
    say "OK: $SRC_BWRAP keeps the system restriction (nesting refused there, as expected)"
  fi
}

if [ "$SELF_TEST" = 1 ]; then self_test; exit $?; fi

if [ "$DRY_RUN" = 0 ] && [ "$(id -u)" != 0 ]; then
  say "This script installs a system file and an AppArmor profile: run it with sudo, or use --dry-run." >&2
  exit 1
fi

say "== KELVYRON Codex nested sandbox: install$([ "$DRY_RUN" = 1 ] && echo ' (dry run, no change)')"
[ -f "$PROFILE_SRC" ] || { say "profile source not found: $PROFILE_SRC" >&2; exit 1; }
[ -x "$SRC_BWRAP" ] && [ ! -L "$SRC_BWRAP" ] || { say "$SRC_BWRAP not found (install bubblewrap first)" >&2; exit 1; }
[ -x "$PARSER" ] || { say "apparmor_parser not found" >&2; exit 1; }
if command -v aa-enabled >/dev/null && ! aa-enabled -q 2>/dev/null; then say "AppArmor is not enabled on this host: nothing to do" >&2; exit 1; fi
if [ "$GROUP" != root ] && ! getent group "$GROUP" >/dev/null; then say "group $GROUP does not exist (groupadd $GROUP; usermod -aG $GROUP <user>)" >&2; exit 1; fi
MODE=0755; [ "$GROUP" != root ] && MODE=0750

say "-- 1. check the profile syntax (compile only: no kernel load, no cache; runs even in --dry-run)"
say "+ $PARSER -Q -K -T -S $PROFILE_SRC > /dev/null"
if "$PARSER" -Q -K -T -S "$PROFILE_SRC" >/dev/null; then say "   syntax OK"; else say "   profile syntax check FAILED: nothing installed" >&2; exit 1; fi

say "-- 2. dedicated directory $DEST_DIR (root:root 0755)"
act install -d -o root -g root -m 0755 "$DEST_DIR"

say "-- 3. dedicated bubblewrap copy $DEST_BWRAP (root:$GROUP $MODE, setuid bits never copied)"
if [ -f "$DEST_BWRAP" ] && [ ! -L "$DEST_BWRAP" ] && cmp -s "$SRC_BWRAP" "$DEST_BWRAP"; then
  say "   already identical to $SRC_BWRAP; ownership and mode are reapplied"
  act chown "root:$GROUP" "$DEST_BWRAP"
  act chmod "$MODE" "$DEST_BWRAP"
else
  [ -L "$DEST_BWRAP" ] && act rm -f "$DEST_BWRAP"
  act install -o root -g "$GROUP" -m "$MODE" "$SRC_BWRAP" "$DEST_BWRAP"
fi

say "-- 4. profile $PROFILE_DEST (root:root 0644)"
if [ -f "$PROFILE_DEST" ] && cmp -s "$PROFILE_SRC" "$PROFILE_DEST"; then
  say "   already up to date"
else
  act install -o root -g root -m 0644 "$PROFILE_SRC" "$PROFILE_DEST"
fi

say "-- 5. load (or replace) profile $PROFILE_NAME in the kernel"
act "$PARSER" -r -W "$PROFILE_DEST"

say "== done$([ "$DRY_RUN" = 1 ] && echo ' (dry run: nothing was changed)')"
cat <<MSG
Next steps (as your normal user):
  1. Self-test:  $SCRIPT_DIR/install-codex-nested-sandbox.sh --self-test     (must print PASS)
  2. Add to the GLOBAL KELVYRON config (KELVYRON_HOME/config.json; KELVYRON_HOME is ~/.kelvyron, or ~/.bootstrap for an existing installation), inside "security":
       "sandbox": { "bwrapPath": "$DEST_BWRAP" }
     Project config cannot set it. KELVYRON refuses to start sandboxes if the file is not
     root-owned, writable by group/other, or a symbolic link.
Rollback: sudo $SCRIPT_DIR/uninstall-codex-nested-sandbox.sh, then remove the "sandbox" entry.
MSG
