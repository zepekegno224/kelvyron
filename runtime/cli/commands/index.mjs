import { coreCommands } from './core.mjs';
import { workCommands } from './work.mjs';
import { governanceCommands } from './governance.mjs';
import { providerCommands } from './providers.mjs';
import { installCommands } from './install.mjs';
import { apiCommands } from './api.mjs';
import { webCommands } from './web.mjs';
import { autopilotCommands } from './autopilot.mjs';

export const COMMANDS = { ...coreCommands, ...workCommands, ...governanceCommands, ...providerCommands, ...installCommands, ...apiCommands, ...webCommands, ...autopilotCommands };
