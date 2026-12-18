// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Names of the separate approver identity (scripts/install-approver-identity.sh): the system
// account kelvyron-approver, its group kelvyron-approval and the service kelvyron-approverd.
// Every path is under a root-owned directory (/etc, /opt, /var/lib); the pinning checks of
// approver-client.mjs apply to them.
import { join } from 'node:path';

const names = (base) => Object.freeze({ base, user: `${base}-approver`, group: `${base}-approval`, daemon: `${base}-approverd`, unit: `${base}-approverd.service`, dir: `${base}-approver` });
export const APPROVER_NAMES = names('kelvyron');

// Paths of one installation. The socket lives in the systemd runtime directory, never under a prefix.
export function approverLayout(n, root = '/') {
  const installDir = join(root, 'opt', n.dir);
  const home = join(root, 'var', 'lib', n.dir);
  const node = join(installDir, 'bin', 'node');
  const cli = join(installDir, 'runtime', 'cli', 'approverd.mjs');
  return Object.freeze({
    ...n, installDir, home, node, cli,
    etcDir: join(root, 'etc', n.dir), publicKeyFile: join(root, 'etc', n.dir, 'approver.pub'),
    unitFile: join(root, 'etc', 'systemd', 'system', n.unit), socket: `/run/${n.dir}/approverd.sock`,
    setPassphrase: `sudo -u ${n.user} ${node} ${cli} set-passphrase --home ${home}`,
  });
}

/** The installation of this host (its names do not depend on what is installed). */
export function approverInstallation({ root = '/' } = {}) {
  return approverLayout(APPROVER_NAMES, root);
}
