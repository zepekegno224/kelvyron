# Browser end-to-end check (not part of `npm test`)

`web-e2e.mjs` drives a real headless Google Chrome through the Chrome DevTools Protocol against a
real `kelvyron serve` that serves the built frontend. It needs no extra packages: it uses Node's
built-in `WebSocket` and the CDP `WebAuthn` domain (a CTAP2 virtual authenticator with user
verification) instead of Playwright or a hardware key.

## Requirements

- Node 24 or later, Google Chrome at `/usr/bin/google-chrome` (or `--chrome PATH`), `bwrap`
  (missions run in the real sandbox), `git`.
- A built frontend: `npm --prefix frontend run build`.
- A short temp directory: the approval daemon socket must fit the 107-byte Unix limit, so run with
  `TMPDIR=/tmp` when your default temp path is long.

## Run

```sh
npm --prefix frontend run build
TMPDIR=/tmp node tests/e2e/web-e2e.mjs --out /tmp/kelvyron-e2e-out
```

Options: `--out DIR` (screenshots and `result.json`; default: a new temp directory), `--keep` (keep
the temp tree for inspection), `--chrome PATH`. Exit code 0 when every step passed.

## What it does

Everything runs under one new temp directory: `KELVYRON_HOME`, a temp git project, a second
registered project (`e2e-second`, for the project switcher), the approval daemon home, the Chrome
profile and a fake keyring (`tests/fixtures/fake-bin/secret-tool`). It never
reads or writes `~/.kelvyron` or the desktop keyring. The browser is started with
`--host-resolver-rules` that resolve only `localhost` and `127.0.0.1`, so no request leaves the
machine. The agent is the scripted fake Claude Code CLI (`tests/fixtures/fake-agent-cli.mjs`,
`FAKE_MODE=slow`): no paid provider is called. The provider key it stores is a random FAKE value.

Terminal-only steps use the documented test hooks instead of a TTY: `initApproverHome` and
`setDaemonPassphrase` (for `kelvyron-approverd init` and `set-passphrase`), and
`createEnrollmentCode` (for `kelvyron web enroll`). The daemon runs as the same user with
`insecureAllowSameUid: true`, the test setting; in production it runs as its own system user.

Steps (one screenshot each, plus the two confirmation dialogs and the open project menu):

1. `auth-status-daemon`: the server reports daemon mode with web decisions available, and the
   security report does not flag the approver passphrase (the daemon holds it).
2. `enroll-passkey`: one-time code plus approver passphrase, the virtual authenticator creates a
   resident passkey.
3. `sign-out-and-sign-in`: sign out, then sign in with the passkey.
4. `view-approvals`: the pending `deploy` approval is shown with enabled decision controls.
5. `decide-approval-with-step-up`: approve it; the browser checks the challenge digest, the passkey
   signs the exact fields, the daemon grants it.
6. `mission-start-needs-approval`: "Start mission" on the task asks for an `agent.execute` approval.
7. `approve-agent-execute`: approve it with a step-up.
8. `mission-start-and-open-console`: start again, open the mission console (live output connected).
9. `mission-cancel`: cancel the running mission (status `CANCELLED`).
10. `view-usage`: the Usage page loads.
11. `set-fake-provider-key`: store a FAKE OpenAI key with a passkey-confirmed change; the page
    shows only "held by the approval daemon, ending in XXXX".
12. `fake-key-never-exposed`: the key is in none of: the DOM and input values, web storage and
    cookies, every captured API response body, the serve, daemon and Chrome logs, any file under
    `KELVYRON_HOME` or the project, the fake keyring. It is only in the daemon store
    (`state/provider-secrets.json`, mode 0600).
13. `restart-serve-session-survives`: stop and start `kelvyron serve`; the browser session is still
    signed in and the decision controls stay enabled (`web/sessions.json`, mode 0600).
14. `key-still-hidden-after-restart`: the Providers page still shows only the key state, and the key
    is in neither the page nor the logs.
15. `two-projects-switcher`: `/` lists both projects; in the first one (`/p/<id>/tasks`) the header
    project switcher opens a menu of the projects (screenshot `project-switcher-open`), choosing the
    second one moves to `/p/<second id>/`, and reads follow the project named by
    `x-bootstrap-project` (the fixture task is listed in the first project, none in the second).
16. `usage-all-projects`: `/usage` outside any project adds up every project the server knows (2).
17. `expired-session-goes-to-sign-in`: with the session cookie cleared (as when the session expires),
    opening the approvals page leads to the sign-in page (`/p/<id>/login?next=...`) and shows no
    approval data; signing in with the passkey brings the person back to the approvals.

`result.json` lists each step with its timing, details and screenshot path, the leak scan, the
number of captured responses and any browser console errors. The serve, daemon and Chrome logs are
copied next to it.

## Starting an analysis task from the web (`web-task-run-e2e.mjs`)

Same harness, other scenario: a project with no AI provider API key and an `analysis` task, started
from the task page.

```sh
npm --prefix frontend run build
TMPDIR=/tmp node tests/e2e/web-task-run-e2e.mjs --out /tmp/kelvyron-e2e-run
```

Steps: enroll a passkey; the task page shows the plan ("read-only Claude Code mission", not the local
model); Start asks for the `agent.execute` approval; approve it with a passkey step-up; Start again:
the execution panel is live (headline, Cancel run); the run finishes with its outcome; the mission is
read-only and changed no project file; the Usage page loads.

By default the agent is the scripted fake CLI. `--live` uses the real Claude Code CLI with the
existing login and the local Ollama as configured on the host, with a per-mission cap
(`--budget USD`, default 1): it spends real money, run it only when authorized.
