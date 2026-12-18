// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Environment variable names: every variable of KELVYRON is named KELVYRON_<NAME>.
export const PREFIX = 'KELVYRON_';

/** The full name of a variable: envName('HOME') -> 'KELVYRON_HOME'. */
export const envName = (name) => `${PREFIX}${name}`;

/** A setting: KELVYRON_<name> when set and not empty, else undefined. */
export function envValue(env, name) {
  const v = env?.[envName(name)];
  return v !== undefined && v !== null && v !== '' ? v : undefined;
}

/** A marker equal to `value`. */
export const envFlag = (env, name, value = '1') => env?.[envName(name)] === value;

/** A marker set (non-empty). */
export const envAny = (env, name) => Boolean(env?.[envName(name)]);

/** Sets a variable for a child process. Returns `env`. */
export function setEnv(env, name, value) {
  env[envName(name)] = value;
  return env;
}

/** { KELVYRON_<name>: value } for every entry, to spread into a child env. */
export const envPairs = (entries) => Object.fromEntries(Object.entries(entries).map(([name, v]) => [envName(name), v]));
