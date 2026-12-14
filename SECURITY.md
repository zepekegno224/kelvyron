# Security policy

KELVYRON runs AI agents on your machine and holds approvals and provider keys: security reports are welcome and handled first.

## Reporting a vulnerability

Please do not open a public issue, discussion or pull request for a vulnerability.

Report it privately through GitHub: on the repository page, **Security**, then **Report a vulnerability** (private vulnerability reporting). Include:

- the version or commit, your operating system and how KELVYRON is run (CLI, web UI service, approval daemon);
- the steps to reproduce, with synthetic data only (never a real key or personal data);
- the impact you observed and, if you have one, a suggested fix.

We aim to acknowledge a report within 5 working days and to agree on a disclosure date with you. Credit is given in the advisory unless you prefer otherwise.

## Scope

In scope, for example:

- escaping the agent sandbox (bubblewrap) or the controlled egress proxy;
- a protected action (git push, merge, deletion, remote AI call, spending) running without the approval the Execution Guard requires;
- forging or replaying an approval, a passkey assertion or a web session; CSRF on the web API;
- a provider key, token or secret reaching a log, an audit record, a prompt, an agent or the browser;
- path traversal or symlink attacks on the workspace, the state store or the secret store.

Out of scope: findings that need an already compromised user account or root on the host, denial of service by the local user against their own instance, and behavior of third-party AI providers or agent CLIs themselves.

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | yes |
| older | no |

The threat model, the controls and their verification are described in [docs/security.md](docs/security.md).
