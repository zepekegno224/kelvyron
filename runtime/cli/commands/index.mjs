// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { coreCommands } from './core.mjs';
import { workCommands } from './work.mjs';
import { governanceCommands } from './governance.mjs';
import { providerCommands } from './providers.mjs';
import { installCommands } from './install.mjs';
import { apiCommands } from './api.mjs';
import { webCommands } from './web.mjs';
import { autopilotCommands } from './autopilot.mjs';
import { projectsCommands } from './projects.mjs';

export const COMMANDS = { ...coreCommands, ...workCommands, ...governanceCommands, ...providerCommands, ...installCommands, ...apiCommands, ...webCommands, ...autopilotCommands, ...projectsCommands };
