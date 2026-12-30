# Governance

## Authority hierarchy

1. Human owner
2. Explicit project policies
3. KELVYRON governance rules
4. Workflow rules
5. Agent contracts
6. AI recommendations

Implemented in `runtime/security/authority.mjs`. Directives on the same subject resolve to the highest authority. AI recommendations cannot set protected fields (approval, status, security, quality gates, locked priority).

## Execution classes

Every operation has a class (`runtime/security/classification.mjs`): READ_ONLY, LOCAL_WRITE, SENSITIVE, DESTRUCTIVE, EXTERNAL. Unknown operations are SENSITIVE. SENSITIVE, DESTRUCTIVE and EXTERNAL require a valid approval. Shell commands issued by agents are mapped to operations (`classifyCommand`), including chained commands.

## Approvals

An approval names an action, a target, an environment, a scope, an approver, an expiry (1 minute to 7 days, default 60 minutes) and a use count (default 1). It matches only that exact action, target and environment. Vague targets ("go ahead", "*", "all") are refused. Expired, revoked, rejected or consumed approvals are never honored.

Only a human on a trusted channel can decide. There are two trusted channels:

- an interactive terminal outside any agent session, where every decision asks for the approver passphrase (with the separate approver identity, `security.approver.mode = "daemon"`, the passphrase that the approval daemon verifies);
- a signed-in web session (`kelvyron serve`) that confirms each decision with a passkey (docs/security.md, "Web authentication and decisions").

Agents can request approvals; the Claude Code hook blocks them from running grant commands; the CLI refuses grants when agent environment markers are present or input is not a TTY. Under a mandate that a person granted for one run, the agents may decide some of that run's gates themselves (docs/objective-delivery.md, "The agents decide between themselves"). How to combine a mandate, budgets and pre-authorization so that the agents work without a person watching: docs/autopilot.md, "Working without watching the screen".

What this does not prove: an approval record shows which trusted channel the decision went through (terminal passphrase, web passkey, or the approval daemon in daemon mode). It proves possession of the passphrase or of an enrolled passkey, not the identity of the person who used it.

Global pre-authorization: the human owner may list actions in the global config `security.preAuthorized` (for example `ai.invoke.remote`). Project config cannot do this, and DESTRUCTIVE actions can never be pre-authorized.

## Decision gates

Workflow `gate` steps (for example business idea validation, MVP scope, budget, pricing, go to market, launch) request `decision.approve` on `gate:<run>:<gate>`. Approval completes the gate and records a VERIFIED knowledge entry with human provenance. Rejection fails the gate and, with the STOP failure policy, the workflow.

## Quality gates

Without configured gates, a validation task runs the test command detected in the project (`npm test`) and, with it, the `typecheck` or `type-check` script of the root `package.json` (`npm run typecheck`). Type errors that were there before the work then block it too: fix them, or configure your own gates, which replace the detected commands. A type check never stands in for tests: with no test command detected, the task is left to a person.

Configure in `qualityGates.gates`, for example `[{"id":"tests","method":"command","command":"npm test","mandatory":true}]`. Mandatory gates must PASS before COMPLETED. A human can accept a documented exception with `kelvyron task review ID --exception --note "reason"`; it is recorded in the task and the audit log.

## Audit

The audit log, `<KELVYRON_HOME>/projects/<projectId>/audit/audit.jsonl`, is append-only and hash-chained. Each entry also carries an HMAC under the audit key, the head record is signed, and an anchor outside the audit directory (`<KELVYRON_HOME>/audit-anchors/<projectId>.json`) holds the authoritative state, so a changed entry, a truncated or deleted log, or an older copy put back is detected. `kelvyron audit verify` checks all of it. It is tamper-evident, not tamper-proof: sandboxed agents cannot see `KELVYRON_HOME`, but a process that can read the audit key (an unconfined process running as your user) can rebuild a valid log, head and anchor (docs/security.md, "Agent trust boundary").
