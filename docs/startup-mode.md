# Startup mode

```bash
mkdir my-startup && cd my-startup
bootstrap init --mode startup
bootstrap plan "Launch a SaaS for agricultural producers"
bootstrap run --workflow
```

No repository or source code is needed.

## Workflow `startup-launch`

Idea assessment, problem, decision gate (business idea validation), customer discovery, target market, market research, competitor analysis, gate (target market), value proposition, business model, revenue model, pricing, gate (pricing), product vision, MVP definition, gate (MVP scope), requirements, roadmap, technical feasibility, financial planning sub-workflow (financial model, budget), gate (budget), go-to-market, marketing sub-workflow (positioning, marketing plan, editorial calendar), sales sub-workflow (pipeline, partnerships), gate (go to market), operations and customer success sub-workflows, risk register, launch checklist, gate (launch), execution roadmap, post-launch evaluation. 36 tasks after sub-workflow expansion, 7 human decision gates. `bootstrap workflow show startup-launch` prints the graph.

## Deliverables

Each step writes a versioned deliverable in `.bootstrap/deliverables/<name>/v<N>.json` and `.md`, linked to its task, workflow run, producing agent and model, context package and cited sources. `bootstrap deliverable list` and `bootstrap report startup` summarize them with evidence-level counts.

## Evidence rules

Every finding carries one level: VERIFIED_FACT, SOURCE_SUPPORTED_FINDING, ESTIMATE, ASSUMPTION, HYPOTHESIS, RECOMMENDATION, UNKNOWN.

- Sourced levels must cite a `sourceId` recorded in Bootstrap. Bootstrap fills in title, reference, retrieval date and excerpt from its own store, so a model cannot invent a URL.
- Without recorded sources, sourced levels are rejected, the output is re-asked or escalated, and the step produces a research plan instead.
- Record sources you verified yourself: `bootstrap research add --title "..." --url https://... --excerpt "..." --retrieved 2026-12-01`.
- Web research (optional, EXTERNAL): configure a search provider with `bootstrap config set research.searchProvider searxng` plus `research.searxngUrl`, or `brave` with the `BRAVE_API_KEY` variable. `bootstrap research search "query"` returns leads; `bootstrap research fetch URL --query "terms"` records a page as a source marked as automatically retrieved and not human reviewed.
- Every web request needs an approval for its host (`bootstrap approval request research.web host:example.com`) or `research.web` in the global `security.preAuthorized` list. Private and local addresses are refused unless the global `security.allowPrivateResearchHosts` is true. Redirects to another host, non text content, responses over 2 MB and slow responses are refused.
- Research tasks search and fetch automatically before the AI call, but only from hosts already allowed; hosts that still need approval are listed in the task under `webResearch.needsApproval`.

Deliverable text is AI-generated and labeled as such. Knowledge entries from AI are UNVERIFIED; only a human (`bootstrap knowledge verify ID`) makes them VERIFIED. Gate decisions are stored as VERIFIED entries with human provenance.
