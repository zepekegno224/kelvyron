// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import {
  Activity, BookMarked, Bot, Coins, FolderKanban, GitBranch, Home, ListChecks, LogIn, Radar, Scale, ScrollText, Server, Settings, ShieldCheck, Stamp, Target, TerminalSquare,
  type LucideIcon,
} from 'lucide-react';

export type NavGroup = 'Pilot' | 'Manage' | 'Govern' | 'System';
/** `hidden` pages keep a route and a title but no sidebar entry (reached from links and search). */
export interface NavItem { path: string; label: string; icon: LucideIcon; description: string; group: NavGroup; hidden?: boolean; /** Needs an id in the path: no search entry. */ parameterized?: boolean; /** The page draws its own h1 (inside its header row). */ ownTitle?: boolean; /** `room`: full-bleed focus layout (control room). */ layout?: 'room' }

export const NAV_GROUPS: NavGroup[] = ['Pilot', 'Manage', 'Govern', 'System'];

export const NAV_ITEMS: NavItem[] = [
  { path: '/', label: 'Home', icon: Home, description: 'What needs you now, where things stand and runtime health', group: 'Pilot' },
  { path: '/objectives', label: 'Objectives', icon: Target, description: 'What you asked for, where it stands and what it needs from you, step by step', group: 'Pilot' },
  { path: '/control', label: 'Control center', icon: Radar, description: 'One page from plan to result: process, dependencies, execution and deliverables', group: 'Pilot', ownTitle: true, layout: 'room' },
  { path: '/projects', label: 'Projects', icon: FolderKanban, description: 'Workspaces managed by the runtime', group: 'Manage' },
  { path: '/workflows', label: 'Workflows', icon: GitBranch, description: 'All workflow runs, searchable, each with its full run page', group: 'Manage' },
  { path: '/tasks', label: 'Tasks', icon: ListChecks, description: 'Every task as tickets: a detailed list or a Kanban board', group: 'Manage' },
  { path: '/agents', label: 'Agents', icon: Bot, description: 'Agent directory and workload', group: 'Manage' },
  { path: '/approvals', label: 'Approvals', icon: Stamp, description: 'Human approvals and history', group: 'Govern' },
  { path: '/security', label: 'Security', icon: ShieldCheck, description: 'Verified security capabilities', group: 'Govern' },
  { path: '/activity', label: 'Activity', icon: Activity, description: 'Chronological event timeline', group: 'Govern' },
  { path: '/audit', label: 'Audit', icon: ScrollText, description: 'The chained audit log, filterable, with its integrity check', group: 'Govern' },
  { path: '/decisions', label: 'Decisions', icon: BookMarked, description: 'Decisions and operational memory, with who stated and verified them', group: 'Govern' },
  { path: '/policies', label: 'Policies', icon: Scale, description: 'Risk classes and which operations need a person to approve them', group: 'Govern' },
  { path: '/providers', label: 'Providers', icon: Server, description: 'AI model and agent execution providers', group: 'System' },
  { path: '/usage', label: 'Usage', icon: Coins, description: 'Tokens and money per provider, task, mission and day, with budgets and alerts', group: 'System' },
  { path: '/settings', label: 'Settings', icon: Settings, description: 'Runtime and interface settings', group: 'System' },
  { path: '/login', label: 'Sign in', icon: LogIn, description: 'Sign in with a passkey to decide approvals and drive missions', group: 'System', hidden: true },
  { path: '/missions', label: 'Mission', icon: TerminalSquare, description: 'Live output, follow-up messages and cancel for one mission', group: 'Manage', hidden: true, parameterized: true },
];

/** Entries shown in the sidebar. */
export const SIDEBAR_ITEMS = NAV_ITEMS.filter((n) => !n.hidden);

export function navItemFor(pathname: string): NavItem {
  return NAV_ITEMS.find((n) => n.path !== '/' && (pathname === n.path || pathname.startsWith(`${n.path}/`))) ?? NAV_ITEMS[0];
}
