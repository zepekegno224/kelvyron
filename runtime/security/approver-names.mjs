// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Names of the separate approver identity (scripts/install-approver-identity.sh).
//
// A new installation uses the kelvyron names. An installation made before the rename keeps its
// bootstrap names: renaming a system account and moving the daemon's private key needs root and could
// lose the key, so it is never done behind the human's back. Whichever installation is present is
// used; when both are, the current names win (the install script refuses to create the second one).
// Every path checked here is under a root-owned directory (/etc, /opt, /var/lib), so an account
// without root cannot steer the choice; the pinning checks of approver-client.mjs still apply.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const names = (base) => Object.freeze({ base, user: `${base}-approver`, group: `${base}-approval`, daemon: `${base}-approverd`, unit: `${base}-approverd.service`, dir: `${base}-approver` });
export const APPROVER_NAMES = names('kelvyron');
export const LEGACY_APPROVER_NAMES = names('bootstrap');

// Paths of one installation. The socket lives in the systemd runtime directory, never under a prefix.
export function approverLayout(n, root = '/') {
  const installDir = join(root, 'opt', n.dir);
  const home = join(root, 'var', 'lib', n.dir);
  const node = join(installDir, 'bin', 'node');
  const cli = join(installDir, 'runtime', 'cli', 'approverd.mjs');
  return Object.freeze({
    ...n, legacy: n.base !== APPROVER_NAMES.base, installDir, home, node, cli,
    etcDir: join(root, 'etc', n.dir), publicKeyFile: join(root, 'etc', n.dir, 'approver.pub'),
    unitFile: join(root, 'etc', 'systemd', 'system', n.unit), socket: `/run/${n.dir}/approverd.sock`,
    setPassphrase: `sudo -u ${n.user} ${node} ${cli} set-passphrase --home ${home}`,
  });
}

const present = (l, exists) => [l.etcDir, l.installDir, l.home, l.unitFile].some((p) => exists(p));

// The installation in use: the current one if present, else the former one if present, else the
// current names (what a new installation will create).
export function approverInstallation({ root = '/', exists = existsSync } = {}) {
  const current = approverLayout(APPROVER_NAMES, root);
  const former = approverLayout(LEGACY_APPROVER_NAMES, root);
  return !present(current, exists) && present(former, exists) ? former : current;
}
