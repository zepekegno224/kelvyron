// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Environment variable names. The variables are named KELVYRON_<NAME>; BOOTSTRAP_<NAME>, their former
// name, is still read. Three rules, so that the rename never weakens a protection:
//   - a setting (envValue): KELVYRON_<NAME> wins when it is set and not empty, else BOOTSTRAP_<NAME>;
//   - a restriction marker (envFlag, envAny): restricted when EITHER name says so, never less strict
//     than before the rename;
//   - a value the runtime sets for a child (setEnv): set under both names, so a value inherited under
//     the other name can never take precedence over it.
export const PREFIX = 'KELVYRON_';
export const LEGACY_PREFIX = 'BOOTSTRAP_';

/** Both names of a variable, current first: envNames('HOME') -> ['KELVYRON_HOME', 'BOOTSTRAP_HOME']. */
export const envNames = (name) => [`${PREFIX}${name}`, `${LEGACY_PREFIX}${name}`];

/** A setting: KELVYRON_<name> when set and not empty, else BOOTSTRAP_<name> (undefined when neither). */
export function envValue(env, name) {
  const [current, legacy] = envNames(name);
  const v = env?.[current];
  return v !== undefined && v !== null && v !== '' ? v : env?.[legacy];
}

/** A restriction marker equal to `value` under either name. */
export const envFlag = (env, name, value = '1') => envNames(name).some((k) => env?.[k] === value);

/** A restriction marker set (non-empty) under either name. */
export const envAny = (env, name) => envNames(name).some((k) => Boolean(env?.[k]));

/** Sets a variable for a child process under both names. Returns `env`. */
export function setEnv(env, name, value) {
  for (const k of envNames(name)) env[k] = value;
  return env;
}

/** { KELVYRON_<name>: value, BOOTSTRAP_<name>: value } for every entry, to spread into a child env. */
export const envPairs = (entries) => Object.fromEntries(Object.entries(entries).flatMap(([name, v]) => envNames(name).map((k) => [k, v])));

/** Both names of every listed variable, for lists of markers checked one by one. */
export const bothNames = (names) => names.flatMap((n) => envNames(n));
