// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useRuntime } from '../../app/providers';
import { PROJECT_ID_RE, workspacePath } from '../../app/workspace';

/**
 * The project a record belongs to. The project shown is written as text; another project of the
 * runtime is a plain link to its own pages (/p/<id>/), which loads that project. Without
 * workspaces (demo mode) it is text.
 */
export function ProjectRef({ id, className = 'text-primary hover:underline' }: { id: string; className?: string }) {
  const { workspaces, project } = useRuntime();
  if (!workspaces || id === project || !PROJECT_ID_RE.test(id)) return <span className="font-mono text-xs">{id}</span>;
  return <a href={workspacePath(id)} className={className}>{id}</a>;
}
