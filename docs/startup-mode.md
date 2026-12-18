# Startup mode

```bash
mkdir my-startup && cd my-startup
kelvyron init --mode startup
kelvyron plan "Launch a SaaS for agricultural producers"
kelvyron run --workflow
```

No repository or source code is needed.

## Workflow `startup-launch`

Idea assessment, problem, decision gate (business idea validation), customer discovery, target market, market research, competitor analysis, gate (target market), value proposition, business model, revenue model, pricing, gate (pricing), product vision, MVP definition, gate (MVP scope), requirements, roadmap, technical feasibility, financial planning sub-workflow (financial model, budget), gate (budget), go-to-market, marketing sub-workflow (positioning, marketing plan, editorial calendar), sales sub-workflow (pipeline, partnerships), gate (go to market), operations and customer success sub-workflows, risk register, launch checklist, gate (launch), execution roadmap, post-launch evaluation. 36 tasks after sub-workflow expansion, 7 human decision gates. `kelvyron workflow show startup-launch` prints the graph.

## Deliverables

Each step writes a versioned deliverable in `.kelvyron/deliverables/<name>/v<N>.json` and `.md`, linked to its task, workflow run, producing agent and model, context package and cited sources. `kelvyron deliverable list` and `kelvyron report startup` summarize them with evidence-level counts.

## Language

`"language": "fr"` (or `"en"`) in the project or global config asks every AI call and every agent mission to write in that language; JSON field names, evidence levels, identifiers, code and file names stay as specified. Not set: an objective sent from the web UI records the interface language of the person on its run, and every AI call and agent mission of that run, its business workflow tasks and its deliverables use it; otherwise no language rule, the models answer in the language of the request. A value other than `en` or `fr` fails the call or the mission before it runs.

With `"language": "fr"`, the business workflows (`startup-launch`, `marketing-strategy`, `sales-strategy`, `financial-planning`, `operations-setup`, `customer-success-setup`) also create their tasks in French: each step has a translation (`"translations": {"fr": {"title", "deliverable", "acceptanceCriteria"}}` in `company/workflows/*.json`, checked by `schemas/workflow.schema.json`), so the task titles, the criteria and the deliverable names, which are the titles of the exported documents, are French ("Énoncé de positionnement", not "Positioning Statement"). The step keys, types, agents and dependencies do not change. A step without a translation keeps its English text. The Markdown view of a deliverable (`.kelvyron/deliverables/<slug>/vN.md`) uses the project language too (headings, the findings table, the evidence levels, the confidence and the status). Slugs fold accents (`enonce-de-positionnement`); a deliverable first saved under the former slug, which dropped accented letters, keeps it for its next versions.

## Exporting a deliverable

A deliverable's Markdown copy is a working record: it names the task, the run and the agent that produced it, and says the text is generated. To publish one, approve the version, then export it:

```bash
kelvyron deliverable list                         # SLUG, version and status (DRAFT or APPROVED)
kelvyron deliverable approve marketing-plan       # you, in your own terminal (approver passphrase)
kelvyron deliverable export marketing-plan        # .kelvyron/exports/marketing-plan-v1.pdf
kelvyron deliverable export marketing-plan --format html
kelvyron deliverable export marketing-plan --draft  # before approval: marked as a working draft
```

- `deliverable approve SLUG [--version N] [--note "..."]` approves the latest version, or version N. Only a person can (interactive terminal, approver passphrase, never from inside an agent session). The content is first checked against the hash recorded when it was saved: a workspace copy changed since then is refused. A new version of the deliverable starts as DRAFT again.
- `deliverable export SLUG [--version N] [--format pdf|html] [--draft]` writes `.kelvyron/exports/SLUG-vN.pdf` (or `.html`; `-draft` is added to the name of a working copy). The document has a title page (organization, logo, title, version, date) and the content in the export language; it has no task, run or mission id, no agent or provider name, no status line and no generated-content note. The content must still match its recorded hash.
- Evidence levels: in an annex by default (findings with level, confidence and limitations, then assumptions, open questions and research still to do), and the labels written inside the text are taken out (`**RECOMMENDATION: Goal:**` keeps `**Goal:**`, a bare `**UNKNOWN**` becomes the word "unknown" or "inconnu"). `inline` keeps the labels in the text without an annex; `none` leaves both out.
- The PDF is printed by Chrome or Chromium in headless mode, with a temporary profile and HOME (never your own profile): `KELVYRON_CHROME` (an absolute path), else `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` or `chrome` on PATH. Without one, the HTML is written instead and the command says so; it prints to PDF from any browser. The page loads nothing (its Content Security Policy allows only inline styles and the embedded logo).
- Em dashes in the text are written as commas in the export.
- The web interface generates the same document: under each deliverable text (task panel, objective, control center), a signed-in person chooses Generate PDF or Generate HTML, and the browser saves the file. A version that is not approved is generated as a working draft there. A signed-in person approves the version from the same place (Approve version N, with an optional note, confirmed with a passkey), then generates the final document; with the separate approver identity, approval stays in the terminal (`kelvyron deliverable approve`). The web interface also lists the exports of each version with a Download button. It serves only a file recorded by this command or by the web interface, and only while the file still matches the sha256 recorded when it was written; a file changed or removed since is refused (generate it again).

Settings, in the project config `.kelvyron/config.json` or the global one:

```json
{
  "language": "fr",
  "deliverables": { "export": {
    "organization": "Acme",
    "logo": "assets/logo.png",
    "accentColor": "#1F3A8A",
    "language": null,
    "evidence": "annex",
    "requireApproval": true
  } }
}
```

| Key | Default | Meaning |
|---|---|---|
| `organization` | none | Name on the title page (at most 120 characters). |
| `logo` | none | PNG or JPEG file inside the project, at most 2 MiB, not reached through a symbolic link; embedded in the document. |
| `accentColor` | `#1F3A8A` | Color of titles, table headers and the title page rule (`#RRGGBB`). |
| `language` | the project `language`, else `en` | Labels of the document (`en` or `fr`). The content is in the language it was written in. |
| `evidence` | `annex` | `annex`, `inline` or `none`. |
| `requireApproval` | `true` | Only an APPROVED version is exported without `--draft`. Taken only from the global config or a project file you trusted, never from an untrusted project file. |

A wrong value fails the export and names the key.

## Evidence rules

Every finding carries one level: VERIFIED_FACT, SOURCE_SUPPORTED_FINDING, ESTIMATE, ASSUMPTION, HYPOTHESIS, RECOMMENDATION, UNKNOWN.

- Sourced levels must cite a `sourceId` recorded in KELVYRON. KELVYRON fills in title, reference, retrieval date and excerpt from its own store, so a model cannot invent a URL.
- Without recorded sources, sourced levels are rejected, the output is re-asked or escalated, and the step produces a research plan instead.
- Record sources you verified yourself: `kelvyron research add --title "..." --url https://... --excerpt "..." --retrieved 2026-12-01`.
- Web research (optional, EXTERNAL): choose a search provider in the global config `~/.kelvyron/config.json`, `"research": { "searchProvider": "searxng", "searxngUrl": "https://..." }` or `"searchProvider": "brave"`. These keys choose a network destination, so a project file cannot set them and `kelvyron config set` refuses them. Brave needs an API key: the `BRAVE_API_KEY` environment variable, or a key stored from the web UI settings (kept out of every project and config file, docs/security.md "Provider keys and settings from the web UI"); the variable wins when both are set. `kelvyron research search "query"` returns leads; `kelvyron research fetch URL --query "terms"` records a page as a source marked as automatically retrieved and not human reviewed.
- Every web request needs an approval for its host (`kelvyron approval request research.web host:example.com`), the autonomy mandate of the run (one grant per host and use, bound to the task) or `research.web` in the global `security.preAuthorized` list. Private and local addresses are refused unless the global `security.allowPrivateResearchHosts` is true. Redirects to another host, non text content, responses over 2 MB and slow responses are refused.
- Research tasks search and fetch automatically before the AI call, but only from hosts already allowed. They first read the pages the approved task list gives the task (`research.urls`) and the addresses the task cites (objective, description, criteria), then search with the query the task list gives (`research.query`) or else a short query built from the task's technical terms (commands with their flags, terms in backticks, dotted names such as Node.js), restricted with `site:` when the task names exactly one site, or its title when it has no such term; at most `research.maxFetchPerTask` pages in all (`webResearch.cited`, `webResearch.query`). The excerpt kept from each page is up to `research.excerptPassages` passages (default 3, at most 5) of `research.excerptChars` characters (default 1200, 200 to 4000) that do not overlap, chosen with the query and the objective and joined by `[...]` in page order, so a long reference page keeps the several sections a task needs and an English page read for a French project keeps its relevant passages. The same page with the same excerpt is recorded once, whichever task reads it; hosts that still need approval are listed in the task under `webResearch.needsApproval`.

Deliverable text is AI-generated and labeled as such. Knowledge entries are UNVERIFIED when they are added, from AI or with `kelvyron knowledge add` (nothing proves a person typed it), and again whenever their text changes; only a human (`kelvyron knowledge verify ID`, approver passphrase) makes them VERIFIED. Gate decisions are stored as VERIFIED entries with human provenance.
