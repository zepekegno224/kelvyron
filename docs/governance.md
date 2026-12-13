# Governance

## Authority hierarchy

1. Human owner
2. Explicit project policies
3. Bootstrap governance rules
4. Workflow rules
5. Agent contracts
6. AI recommendations

Implemented in `runtime/security/authority.mjs`. Directives on the same subject resolve to the highest authority. AI recommendations cannot set protected fields (approval, status, security, quality gates, locked priority).

## Execution classes

Every operation has a class (`runtime/security/classification.mjs`): READ_ONLY, LOCAL_WRITE, SENSITIVE, DESTRUCTIVE, EXTERNAL. Unknown operations are SENSITIVE. SENSITIVE, DESTRUCTIVE and EXTERNAL require a valid approval. Shell commands issued by agents are mapped to operations (`classifyCommand`), including chained commands.

## Approvals

An approval names an action, a target, an environment, a scope, an approver, an expiry (1 minute to 7 days, default 60 minutes) and a use count (default 1). It matches only that exact action, target and environment. Vague targets ("go ahead", "*", "all") are refused. Expired, revoked, rejected or consumed approvals are never honored.

Only a human on a trusted channel can decide. The trusted channel is an interactive terminal outside any agent session, with a typed confirmation of the approval id suffix. Agents can request approvals; the Claude Code hook blocks them from running grant commands; the CLI refuses grants when agent environment markers are present or input is not a TTY.

What this does not prove: an approval record shows that the decision went through the terminal channel by the local OS user. It is not cryptographic proof of a person's identity.

Global pre-authorization: the human owner may list actions in the global config `security.preAuthorized` (for example `ai.invoke.remote`). Project config cannot do this, and DESTRUCTIVE actions can never be pre-authorized.

## Decision gates

Workflow `gate` steps (for example business idea validation, MVP scope, budget, pricing, go to market, launch) request `decision.approve` on `gate:<run>:<gate>`. Approval completes the gate and records a VERIFIED knowledge entry with human provenance. Rejection fails the gate and, with the STOP failure policy, the workflow.

## Quality gates

Configure in `qualityGates.gates`, for example `[{"id":"tests","method":"command","command":"npm test","mandatory":true}]`. Mandatory gates must PASS before COMPLETED. A human can accept a documented exception with `bootstrap task review ID --exception --note "reason"`; it is recorded in the task and the audit log.

## Audit

`.bootstrap/audit/audit.jsonl` is append-only and hash-chained. `bootstrap audit verify` detects modification of earlier entries. It is tamper-evident, not tamper-proof: someone who can rewrite the whole file can rebuild a valid chain.
