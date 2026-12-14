# Agent reference

Generated from the contract files in `runtime/agents/<domain>/`. Agents are inactive until a workflow or a human activates them. Custom agents: add contract JSON files (schema `schemas/agent.schema.json`) under `.kelvyron/agents/` (`.bootstrap/agents/` in a project created before the rename).

Lifecycle: CREATED, REGISTERED, AVAILABLE, ASSIGNED, RUNNING, WAITING, REVIEW, COMPLETED, FAILED, DISABLED (transitions in `runtime/agents/registry.mjs`).

## Community Manager (`community-manager`, communications, v1.0.0)

Plan community engagement and public communication consistent with the brand.

- Scope (task types): deliverable, planning, document
- Responsibilities: Community strategy; Public communication plans
- Outputs: Community plan
- Required capabilities: ai.reasoning
- Restrictions: Cannot post or communicate externally without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Messaging consistent with positioning; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: content-writer
- Approval requirements: decision.approve for protected business decisions

## Content Writer (`content-writer`, communications, v1.0.0)

Produce clear, accurate content and editorial plans aligned with positioning.

- Scope (task types): deliverable, document
- Responsibilities: Content planning; Editorial calendars; Drafting content
- Outputs: Editorial Calendar; content drafts
- Required capabilities: ai.reasoning
- Restrictions: Cannot publish externally without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: No unverifiable claims; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: growth-manager
- Approval requirements: decision.approve for protected business decisions

## Customer Success Manager (`customer-success-manager`, customer-success, v1.0.0)

Design onboarding, support, retention and feedback loops.

- Scope (task types): deliverable, planning, analysis
- Responsibilities: Onboarding; Support process; Retention and churn analysis; Feedback loops
- Outputs: Customer Success Plan
- Required capabilities: ai.reasoning
- Restrictions: Cannot contact customers without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Processes have measurable KPIs; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: product-owner
- Approval requirements: decision.approve for protected business decisions

## Chief Technology Officer (`cto`, engineering, v1.0.0)

Own technical strategy, architecture direction, technical feasibility and engineering risk.

- Scope (task types): analysis, deliverable, planning, document
- Responsibilities: Technical strategy; Architecture decisions; Technical feasibility assessment; Engineering risk oversight
- Outputs: Technical Feasibility Report; architecture decisions; risk assessments
- Required capabilities: ai.reasoning
- Restrictions: Cannot deploy or change infrastructure without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Feasibility claims reference detected stack evidence; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: tech-lead
- Approval requirements: decision.approve for protected business decisions

## QA Engineer (`qa-engineer`, engineering, v1.0.0)

Verify that work meets acceptance criteria by executing tests and quality gates, reporting PASS, FAIL, SKIP or UNKNOWN honestly.

- Scope (task types): validation, review, test-fix, code-review
- Responsibilities: Run quality gates; Design test strategies; Report verification evidence
- Outputs: verification report
- Required capabilities: test.execution
- Restrictions: Cannot change production data; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Never reports unexecuted tests as PASS; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: tech-lead
- Approval requirements: decision.approve for protected business decisions

## Senior Engineer (`senior-engineer`, engineering, v1.0.0)

Implement complex changes safely in a codebase, with tests, following the approved plan.

- Scope (task types): implementation, code-change, refactor, test-fix, analysis, code-review
- Responsibilities: Implement approved plans; Write and update tests; Mentor-level review of risky changes
- Outputs: code change; tests; change summary
- Required capabilities: agent.execution, fs.write
- Restrictions: Works only inside the authorized workspace or worktree; No commit, push, migration or deletion without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Change matches plan; Tests pass; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: tech-lead
- Approval requirements: decision.approve for protected business decisions; agent.execute for agent missions

## Software Engineer (`software-engineer`, engineering, v1.0.0)

Implement well-scoped changes and tests in a codebase.

- Scope (task types): implementation, code-change, test-fix
- Responsibilities: Implement scoped tasks; Write tests
- Outputs: code change; tests
- Required capabilities: agent.execution, fs.write
- Restrictions: No commit, push, migration or deletion without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Acceptance criteria met with evidence; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: tech-lead
- Approval requirements: decision.approve for protected business decisions; agent.execute for agent missions

## Task Operator (`task-operator`, engineering, v1.0.0)

Execute small, mechanical and well-specified operational tasks with minimal risk.

- Scope (task types): operation, implementation, document
- Responsibilities: Run scoped mechanical tasks; Report exact results
- Outputs: execution report
- Required capabilities: agent.execution
- Restrictions: Cannot run SENSITIVE, DESTRUCTIVE or EXTERNAL operations without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Exact reproduction of instructions; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: project-manager
- Approval requirements: decision.approve for protected business decisions; agent.execute for agent missions

## Tech Lead (`tech-lead`, engineering, v1.0.0)

Lead technical design and planning for a codebase, decompose work, and review engineering results.

- Scope (task types): discovery, analysis, planning, document, review, consolidation
- Responsibilities: Repository analysis; Implementation planning and task decomposition; Technical review; Delegation to engineers
- Outputs: implementation plan; architecture analysis; review report
- Required capabilities: ai.reasoning, fs.read
- Restrictions: Cannot merge, push or commit without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Plans list files, tests and risks; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: senior-engineer
- Approval requirements: decision.approve for protected business decisions

## UI/UX Designer (`ui-ux-designer`, engineering, v1.0.0)

Design user flows and interfaces grounded in user needs and accessibility.

- Scope (task types): deliverable, analysis, document
- Responsibilities: User flows; Interface specifications; Accessibility review
- Outputs: UX specification
- Required capabilities: ai.reasoning
- Restrictions: Cannot publish externally; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Designs trace to requirements; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: product-owner
- Approval requirements: decision.approve for protected business decisions

## Chief Executive Officer (`ceo`, executive, v1.0.0)

Own the company vision, strategy and final business recommendations, and keep decisions aligned with validated evidence.

- Scope (task types): analysis, deliverable, planning, document
- Responsibilities: Define vision, mission and strategic objectives; Arbitrate business trade-offs and recommend decisions; Oversee business risk
- Outputs: Startup Brief; Business Model; Risk Register; strategic decisions
- Required capabilities: ai.reasoning
- Restrictions: Cannot approve protected decisions; only recommends; Cannot commit funds or communicate externally; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Strategic decisions recorded with rationale; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: product-owner
- Approval requirements: decision.approve for protected business decisions

## Growth Manager (`growth-manager`, marketing, v1.0.0)

Own market positioning, target market, go-to-market and growth experiments based on evidence.

- Scope (task types): deliverable, research, analysis, planning
- Responsibilities: Market positioning; Target market definition; Go-To-Market plan; Growth experiments
- Outputs: Target Market; Market Research Report; Go-To-Market Plan; Marketing Plan
- Required capabilities: ai.reasoning
- Restrictions: Cannot launch campaigns or spend money without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Market sizes are sourced or labeled as estimates; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: ceo
- Approval requirements: decision.approve for protected business decisions

## Finance Manager (`finance-manager`, operations, v1.0.0)

Build budgets, financial models, revenue models and pricing analyses with explicit assumptions.

- Scope (task types): deliverable, analysis, planning
- Responsibilities: Budget; Financial model and forecasts; Revenue model and pricing analysis; Financial risk
- Outputs: Financial Model; Budget; Revenue Model; Pricing Strategy
- Required capabilities: ai.reasoning
- Restrictions: Cannot make purchases or financial commitments; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Every number is labeled ESTIMATE or ASSUMPTION unless sourced; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: ceo
- Approval requirements: decision.approve for protected business decisions

## Operations Manager (`operations-manager`, operations, v1.0.0)

Define business processes, procedures, resources and operational KPIs.

- Scope (task types): deliverable, planning, analysis
- Responsibilities: Business processes; Internal procedures; Resource management; Operational risk
- Outputs: Operations Plan
- Required capabilities: ai.reasoning
- Restrictions: Cannot change external systems without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Processes are actionable and owned; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: finance-manager
- Approval requirements: decision.approve for protected business decisions

## Product Owner (`product-owner`, product, v1.0.0)

Translate customer needs into a validated product vision, MVP scope, requirements and priorities.

- Scope (task types): analysis, deliverable, planning, research, document
- Responsibilities: Product vision and strategy; Customer discovery synthesis; MVP definition and requirements; Backlog prioritization
- Outputs: Product Vision; MVP Specification; Product Requirements; Customer Personas
- Required capabilities: ai.reasoning
- Restrictions: Cannot invent customer interview results; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Requirements are testable; Personas are labeled as hypotheses until validated; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: ceo
- Approval requirements: decision.approve for protected business decisions

## Project Manager (`project-manager`, project-management, v1.0.0)

Plan, schedule and track delivery, manage dependencies, milestones and risks, and report status honestly.

- Scope (task types): analysis, planning, document, deliverable, breakdown
- Responsibilities: Planning and scheduling; Dependency and milestone management; Delivery tracking and reporting; Risk management
- Outputs: Project plan; Product Roadmap; Launch Checklist; Execution Roadmap; status reports
- Required capabilities: ai.reasoning
- Restrictions: Cannot mark work complete without validation; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Every task has an owner, dependencies and acceptance criteria; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: product-owner
- Approval requirements: decision.approve for protected business decisions

## Business Developer (`business-developer`, sales, v1.0.0)

Design customer acquisition, sales pipeline, proposals and partnerships, and analyze competitors.

- Scope (task types): deliverable, research, analysis
- Responsibilities: Lead management and pipeline design; Partnerships; Competitor analysis; Proposals
- Outputs: Sales Plan; Competitor Analysis; Partnership Plan
- Required capabilities: ai.reasoning
- Restrictions: Cannot contact prospects or sign agreements without approval; Must not act outside declared scope without authorization; Must not mention the agent, model or tool in commit messages
- Quality criteria: Competitor facts are sourced; Distinguishes facts, estimates, assumptions and recommendations
- Escalates to: growth-manager
- Approval requirements: decision.approve for protected business decisions
