// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { KelvyronError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { intFlag } from './util.mjs';
import { startApiServer, isLoopbackAddress, isLocalhostName, DEFAULT_PORT, API_BASE } from '../../api/server.mjs';

const AGENT_ENV = ['KELVYRON_SANDBOX', 'BOOTSTRAP_SANDBOX', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'];

export const apiCommands = {
  serve: {
    group: 'Reporting', class: 'READ_ONLY', summary: 'Serve the local HTTP API and the built web UI (127.0.0.1 only by default)',
    usage: 'kelvyron serve [--no-project] [--port N] [--host LOOPBACK_ADDR] [--origin URL[,URL]] [--no-autopilot]',
    details: 'Reads use a bearer token (written to KELVYRON_HOME/api/token, mode 0600, new at each start, never printed) or a signed-in web session. Writes (approval decisions, missions and task runs, objectives and the autopilot of a run, answers to agent questions, provider keys and settings, project settings and agent roles, the export and the approval of a deliverable version, running the isolation self-test) need a human web session signed in with a passkey (or the opt-in TOTP fallback) plus a CSRF token; the bearer token never writes. Each approval decision, each provider or settings change and each deliverable approval (in-process approver mode only; with the separate approver identity a deliverable is approved in a terminal) is confirmed with a passkey, except that in the in-process approver mode a SENSITIVE decision made within the decision window (security.web.decisionWindowMinutes after a passkey sign-in or decision) needs no new prompt. Allowed browser origins default to http://localhost:PORT and http://localhost:5173 (security.web.origins or --origin to change; loopback addresses or names under .localhost, such as http://kelvyron.localhost:7878 with security.web.rpId "kelvyron.localhost", which keeps the cookies of other local apps apart). Only loopback addresses are accepted: there is no remote mode. The web UI shows every project registered on this machine ("kelvyron init" registers one), each at its own address (/p/PROJECT_ID/). Started in a project folder, the server also serves that project by default; with --no-project it has no project of its own (start it from any folder, for example as the user service), and every project is equal. The autopilot of every project runs while the server runs (unless --no-autopilot).',
    async run(ctx) {
      const inAgent = AGENT_ENV.find((k) => ctx.env[k]);
      if (inAgent) throw new KelvyronError('UNAUTHORIZED', `"kelvyron serve" is not available inside an agent session (${inAgent} is set).`);
      // Unknown options are refused rather than ignored (audit A49-08: "--allow-remote" used to be
      // accepted silently, which could make an operator believe a remote mode was on).
      const unknown = Object.keys(ctx.flags).filter((k) => !['port', 'host', 'origin', 'help', 'json', 'no-autopilot', 'no-project'].includes(k));
      if (unknown.length) throw new KelvyronError('USAGE', `Unknown option${unknown.length > 1 ? 's' : ''} for serve: ${unknown.map((k) => `--${k}`).join(', ')}. Usage: ${this.usage}. There is no remote mode.`);
      let origins;
      if (ctx.flags.origin !== undefined) {
        origins = String(ctx.flags.origin).split(',').map((o) => o.trim()).filter(Boolean);
        for (const o of origins) {
          let u = null; try { u = new URL(o); } catch { /* invalid */ }
          if (!u || u.origin !== o || !['http:', 'https:'].includes(u.protocol) || !(isLoopbackAddress(u.hostname.replace(/^\[|\]$/g, '')) || isLocalhostName(u.hostname))) throw new KelvyronError('USAGE', `--origin must be loopback origins such as http://localhost:5173 or http://kelvyron.localhost:7878 (got ${terminalText(o)})`);
        }
      }
      const port = ctx.flags.port === undefined ? DEFAULT_PORT : intFlag(ctx.flags.port, 'port', { min: 0, max: 65535 });
      const host = typeof ctx.flags.host === 'string' ? ctx.flags.host : '127.0.0.1';
      if (!isLoopbackAddress(host)) throw new KelvyronError('USAGE', `Refusing to bind to non-loopback address ${host}. The API is local only (plain HTTP with a bearer token).`);
      let srv;
      const noProject = Boolean(ctx.flags['no-project']);
      try { srv = await startApiServer({ root: noProject ? null : ctx.cwd, env: ctx.env, host, port, web: { ...(origins ? { origins } : {}), autopilot: !ctx.flags['no-autopilot'] }, log: (m) => ctx.io.err(terminalText(m)) }); }
      catch (e) { throw new KelvyronError(e.code === 'EADDRINUSE' ? 'CONFLICT' : 'ERROR', e.code === 'EADDRINUSE' ? `Port ${port} is already in use` : e.message); }
      const shown = host.includes(':') ? `[${host}]` : host;
      // The address to open: a .localhost origin on this port when one is allowed (its own cookies), else localhost.
      let webOrigins = []; try { webOrigins = srv.server.bootstrapWeb?.authority?.origins ?? []; } catch { /* daemon unreachable */ }
      const named = webOrigins.map((o) => { try { return new URL(String(o)); } catch { return null; } })
        .find((u) => u && isLocalhostName(u.hostname) && Number(u.port || (u.protocol === 'https:' ? 443 : 80)) === srv.port);
      const webUrl = named ? `${named.origin}/` : `http://localhost:${srv.port}/`;
      // A passkey works only where its rpId is the origin's host or a parent of it, and browsers refuse
      // "localhost" as the parent of a .localhost name: say so now rather than at sign-in.
      let rpId = null; try { rpId = srv.server.bootstrapWeb?.authority?.rpId ?? null; } catch { /* daemon unreachable */ }
      const rpFits = (u) => u && (u.hostname === rpId || (rpId !== 'localhost' && u.hostname.endsWith(`.${rpId}`)));
      if (rpId && named && !rpFits(named)) ctx.io.err(terminalText(`Warning: passkeys cannot sign in at ${named.origin}: security.web.rpId is "${rpId}"; set it to "${named.hostname}" (and enroll a passkey there).`));
      ctx.io.out([
        `KELVYRON API listening on http://${shown}:${srv.port}${API_BASE}`,
        noProject ? 'No project of its own (--no-project): the web UI lists every registered project ("kelvyron init" in a folder adds one).' : `Serving this folder's project, and every other registered project.`,
        `Read-only bearer token file (0600, regenerated at each start): ${srv.tokenFile}`,
        srv.uiDir ? `Web UI: ${webUrl} (sign in with a passkey; first time: "kelvyron web enroll")` : 'Web UI not built (npm --prefix frontend run build); API only.',
        'Approval decisions need a passkey-confirmed web session or the CLI. Press Ctrl+C to stop.',
        ctx.flags['no-autopilot'] ? 'Autopilot supervisor off (--no-autopilot): runs advance only when started by hand.' : 'Autopilot supervisor on: runs whose autopilot is on advance by themselves (kelvyron autopilot status).',
        `Frontend dev server: KELVYRON_API_TARGET=http://${shown}:${srv.port} KELVYRON_API_TOKEN="$(cat ${srv.tokenFile})" npm run dev`,
      ].join('\n'));
      await new Promise((done) => {
        const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); srv.close().then(done); };
        process.on('SIGINT', stop); process.on('SIGTERM', stop);
      });
      return { data: { stopped: true }, text: 'API server stopped.' };
    },
  },
};
