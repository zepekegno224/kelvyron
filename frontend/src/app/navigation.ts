// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import {
  Activity, BookMarked, Bot, Coins, FolderKanban, GitBranch, Home, ListChecks, LogIn, Radar, Scale, ScrollText, Server, Settings, ShieldCheck, Stamp, Target, TerminalSquare,
  type LucideIcon,
} from 'lucide-react';
import { N_ } from '../i18n';

export type NavGroup = 'Pilot' | 'Manage' | 'Govern' | 'System';
/** Labels and descriptions are English (N_), translated with tr() where they are shown. `hidden` pages keep a route and a title but no sidebar entry (reached from links and search). */
export interface NavItem { path: string; label: string; icon: LucideIcon; description: string; group: NavGroup; hidden?: boolean; /** Needs an id in the path: no search entry. */ parameterized?: boolean; /** The page draws its own h1 (inside its header row). */ ownTitle?: boolean; /** `room`: full-bleed focus layout (control room). */ layout?: 'room' }

export const NAV_GROUPS: NavGroup[] = ['Pilot', 'Manage', 'Govern', 'System'];
/** Shown name of each group (English, translated with tr() where it is shown). */
export const NAV_GROUP_LABEL: Record<NavGroup, string> = { Pilot: N_('Pilot'), Manage: N_('Manage'), Govern: N_('Govern'), System: N_('System') };

export const NAV_ITEMS: NavItem[] = [
  { path: '/', label: N_('Home'), icon: Home, description: N_('What needs you now, where things stand and runtime health'), group: 'Pilot' },
  { path: '/objectives', label: N_('Objectives'), icon: Target, description: N_('What you asked for, where it stands and what it needs from you, step by step'), group: 'Pilot' },
  { path: '/control', label: N_('Control center'), icon: Radar, description: N_('One page from plan to result: process, dependencies, execution and deliverables'), group: 'Pilot', ownTitle: true, layout: 'room' },
  { path: '/projects', label: N_('Projects'), icon: FolderKanban, description: N_('Workspaces managed by the runtime'), group: 'Manage' },
  { path: '/workflows', label: N_('Workflows'), icon: GitBranch, description: N_('All workflow runs, searchable, each with its full run page'), group: 'Manage' },
  { path: '/tasks', label: N_('Tasks'), icon: ListChecks, description: N_('Every task as tickets: a detailed list or a Kanban board'), group: 'Manage' },
  { path: '/agents', label: N_('Agents'), icon: Bot, description: N_('Agent directory and workload'), group: 'Manage' },
  { path: '/approvals', label: N_('Approvals'), icon: Stamp, description: N_('Human approvals and history'), group: 'Govern' },
  { path: '/security', label: N_('Security'), icon: ShieldCheck, description: N_('Verified security capabilities'), group: 'Govern' },
  { path: '/activity', label: N_('Activity'), icon: Activity, description: N_('Chronological event timeline'), group: 'Govern' },
  { path: '/audit', label: N_('Audit'), icon: ScrollText, description: N_('The chained audit log, filterable, with its integrity check'), group: 'Govern' },
  { path: '/decisions', label: N_('Decisions'), icon: BookMarked, description: N_('Decisions and operational memory, with who stated and verified them'), group: 'Govern' },
  { path: '/policies', label: N_('Policies'), icon: Scale, description: N_('Risk classes and which operations need a person to approve them'), group: 'Govern' },
  { path: '/providers', label: N_('Providers'), icon: Server, description: N_('AI model and agent execution providers'), group: 'System' },
  { path: '/usage', label: N_('Usage'), icon: Coins, description: N_('Tokens and money per provider, task, mission and day, with budgets and alerts'), group: 'System' },
  { path: '/settings', label: N_('Settings'), icon: Settings, description: N_('Runtime and interface settings'), group: 'System' },
  { path: '/login', label: N_('Sign in'), icon: LogIn, description: N_('Sign in with a passkey to decide approvals and drive missions'), group: 'System', hidden: true },
  { path: '/missions', label: N_('Mission'), icon: TerminalSquare, description: N_('Live output, follow-up messages and cancel for one mission'), group: 'Manage', hidden: true, parameterized: true },
];

/** Entries shown in the sidebar. */
export const SIDEBAR_ITEMS = NAV_ITEMS.filter((n) => !n.hidden);

export function navItemFor(pathname: string): NavItem {
  return NAV_ITEMS.find((n) => n.path !== '/' && (pathname === n.path || pathname.startsWith(`${n.path}/`))) ?? NAV_ITEMS[0];
}
