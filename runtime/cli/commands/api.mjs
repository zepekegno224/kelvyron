import { BootstrapError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { intFlag } from './util.mjs';
import { startApiServer, isLoopbackAddress, DEFAULT_PORT, API_BASE } from '../../api/server.mjs';

const AGENT_ENV = ['BOOTSTRAP_SANDBOX', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'BOOTSTRAP_MISSION_ID', 'BOOTSTRAP_AGENT_SESSION', 'CODEX_SANDBOX', 'CODEX_THREAD_ID'];

export const apiCommands = {
  serve: {
    group: 'Reporting', class: 'READ_ONLY', summary: 'Serve the read-only local HTTP API used by the web frontend (127.0.0.1 only by default)',
    usage: 'bootstrap serve [--port N] [--host LOOPBACK_ADDR]',
    details: 'Read-only: GET and HEAD only, approval decisions stay on the CLI. A new random bearer token is written to BOOTSTRAP_HOME/api/token (mode 0600) at each start and is never printed. Only loopback addresses are accepted: there is no remote mode.',
    async run(ctx) {
      const inAgent = AGENT_ENV.find((k) => ctx.env[k]);
      if (inAgent) throw new BootstrapError('UNAUTHORIZED', `"bootstrap serve" is not available inside an agent session (${inAgent} is set).`);
      // Unknown options are refused rather than ignored (audit A49-08: "--allow-remote" used to be
      // accepted silently, which could make an operator believe a remote mode was on).
      const unknown = Object.keys(ctx.flags).filter((k) => !['port', 'host', 'help', 'json'].includes(k));
      if (unknown.length) throw new BootstrapError('USAGE', `Unknown option${unknown.length > 1 ? 's' : ''} for serve: ${unknown.map((k) => `--${k}`).join(', ')}. Usage: bootstrap serve [--port N] [--host LOOPBACK_ADDR]. There is no remote mode.`);
      const port = ctx.flags.port === undefined ? DEFAULT_PORT : intFlag(ctx.flags.port, 'port', { min: 0, max: 65535 });
      const host = typeof ctx.flags.host === 'string' ? ctx.flags.host : '127.0.0.1';
      if (!isLoopbackAddress(host)) throw new BootstrapError('USAGE', `Refusing to bind to non-loopback address ${host}. The API is local only (plain HTTP with a bearer token).`);
      let srv;
      try { srv = await startApiServer({ root: ctx.cwd, env: ctx.env, host, port, log: (m) => ctx.io.err(terminalText(m)) }); }
      catch (e) { throw new BootstrapError(e.code === 'EADDRINUSE' ? 'CONFLICT' : 'ERROR', e.code === 'EADDRINUSE' ? `Port ${port} is already in use` : e.message); }
      const shown = host.includes(':') ? `[${host}]` : host;
      ctx.io.out([
        `Bootstrap read-only API listening on http://${shown}:${srv.port}${API_BASE}`,
        `Bearer token file (0600, regenerated at each start): ${srv.tokenFile}`,
        'Approval decisions are disabled over HTTP. Press Ctrl+C to stop.',
        `Frontend: BOOTSTRAP_API_TARGET=http://${shown}:${srv.port} BOOTSTRAP_API_TOKEN="$(cat ${srv.tokenFile})" npm run dev`,
      ].join('\n'));
      await new Promise((done) => {
        const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); srv.close().then(done); };
        process.on('SIGINT', stop); process.on('SIGTERM', stop);
      });
      return { data: { stopped: true }, text: 'API server stopped.' };
    },
  },
};
