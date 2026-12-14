// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useRuntime } from '../app/providers';
import { selectors, useResource } from './useResource';

/** The projects of the runtime, kept live: refetched at the shown project's events and when another project changes. */
export function useProjects() {
  const { projectsRevision } = useRuntime();
  return useResource(selectors.projects, projectsRevision);
}
