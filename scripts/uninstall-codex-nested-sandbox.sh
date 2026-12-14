#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
# Removes what scripts/install-codex-nested-sandbox.sh installed: unloads the bootstrap_bwrap
# AppArmor profile, deletes /etc/apparmor.d/bootstrap-bwrap and /usr/local/lib/bootstrap/bwrap.
# Idempotent. Usage: sudo scripts/uninstall-codex-nested-sandbox.sh [--dry-run]
# A group created for --group is left in place (remove it with groupdel if you created it).
# Afterwards remove "security.sandbox.bwrapPath" from the global Bootstrap config: while it points
# to a missing file, Bootstrap refuses to start sandboxes (fail closed).
set -euo pipefail

DEST_DIR=/usr/local/lib/bootstrap
DEST_BWRAP=$DEST_DIR/bwrap
PROFILE_NAME=bootstrap_bwrap
PROFILE_DEST=/etc/apparmor.d/bootstrap-bwrap
PARSER=$(command -v apparmor_parser || echo /sbin/apparmor_parser)

DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
act() { if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else say "+ $*"; "$@"; fi; }

if [ "$DRY_RUN" = 0 ] && [ "$(id -u)" != 0 ]; then
  say "Run with sudo, or use --dry-run." >&2; exit 1
fi
say "== Bootstrap Codex nested sandbox: uninstall$([ "$DRY_RUN" = 1 ] && echo ' (dry run, no change)')"

say "-- 1. unload profile $PROFILE_NAME"
loaded=unknown
rc=0; grep -q "^$PROFILE_NAME " /sys/kernel/security/apparmor/profiles 2>/dev/null || rc=$?
case $rc in 0) loaded=yes ;; 1) loaded=no ;; *) loaded=unknown ;; esac
[ "$loaded" = unknown ] && say "   cannot read the loaded profile list (not root?): unloading anyway if the file exists"
if [ "$loaded" = no ]; then say "   not loaded"
elif [ -f "$PROFILE_DEST" ]; then act "$PARSER" -R "$PROFILE_DEST"
else say "   profile file missing; if still loaded, reboot or: echo -n $PROFILE_NAME | sudo tee /sys/kernel/security/apparmor/.remove"
fi

say "-- 2. remove $PROFILE_DEST"
if [ -e "$PROFILE_DEST" ]; then act rm -f "$PROFILE_DEST"; else say "   absent"; fi
[ -e "/var/cache/apparmor" ] && say "   (stale compiled cache entries, if any, are ignored once the source is gone)"

say "-- 3. remove $DEST_BWRAP"
if [ -e "$DEST_BWRAP" ] || [ -L "$DEST_BWRAP" ]; then act rm -f "$DEST_BWRAP"; else say "   absent"; fi
if [ -d "$DEST_DIR" ] && [ -z "$(ls -A "$DEST_DIR" 2>/dev/null)" ]; then act rmdir "$DEST_DIR"
elif [ -d "$DEST_DIR" ] && [ "$DRY_RUN" = 0 ]; then say "   $DEST_DIR not empty: kept"; fi

say "== done$([ "$DRY_RUN" = 1 ] && echo ' (dry run: nothing was changed)')"
say "Now remove \"sandbox\": { \"bwrapPath\": ... } from the security section of the global Bootstrap config."
