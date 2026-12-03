# AfterMath

[![Watch the AfterMath demo — 4:38, captioned](docs/demo-poster.jpg)](https://github.com/abhinav-genx/aftermath/releases/download/v1.0-demo/aftermath-demo.mp4)

▶ **[Watch the demo](https://github.com/abhinav-genx/aftermath/releases/download/v1.0-demo/aftermath-demo.mp4)** (4:38, captioned: the problem at scale, then a live walkthrough from 12 uploaded files to 4 AI assets, one edit, 23 verified updates and a teammate notified) · [Step-by-step walkthrough](https://github.com/abhinav-genx/aftermath/releases/download/v1.0-demo/aftermath-walkthrough.mp4) (from sign-up) · 🌐 **Live app: [aftermath-production.up.railway.app](https://aftermath-production.up.railway.app)**

Companies run on thousands of documents, and AI now generates thousands more: web pages, ads, help articles, decks, images. When one fact changes (a price, a policy, who the product is for), dozens of them silently become wrong. AfterMath connects every fact to everything built from it, so when a fact changes it finds exactly what is affected, recalculates numbers exactly, has Gemini rewrite the words and repaint the pictures, and asks a person to approve. *(The scale scenes in the demo are an illustration; the product footage is a real recording.)*

**Change once. Update everywhere.** · *Every piece of knowledge has a consequence.*


AfterMath is a graph-native memory and change-propagation engine for humans and AI agents, powered by Google Gemini. It keeps a living, typed dependency graph of what a workspace knows (facts, values, decisions, requirements), where each item came from (document, section, version, exact quote) and what was derived from it. When a source fact changes, AfterMath works out the blast radius through the graph, recalculates derived values deterministically, patches only the affected sections, verifies every patch, and commits atomically after human approval. Every commit can be rolled back.

Built for **MLH HackDays LPU 2026 — Best Use of the Google Gemini API**.

---

## The problem

Agents and teams produce a lot of derived artifacts: specs, FAQs, landing pages, proposals, financial models, pitch decks. When an underlying fact changes, say the subscription price, the derived artifacts silently go stale. Typical agents then either:

- re-read the whole workspace and regenerate everything (expensive, slow, and they still miss or invent changes), or
- rely on semantic search, which finds text that *looks* related, misses text that *is* related, and cannot recalculate a derived number.

### Why RAG alone is not enough

| Need | RAG | AfterMath |
|---|---|---|
| Which documents are *actually* affected? | Similarity guess. A "₹499 wellness stipend" in the Hiring Policy looks like the price. | Typed dependency edges with evidence. The stipend is not linked, so it is untouched. |
| What is the new annual revenue? | The LLM re-derives it, sometimes wrongly. | Formula nodes are re-evaluated exactly: ₹5,988,000 → ₹8,388,000. |
| What must not change? | Unknown. | Unaffected documents are proven unreachable in the graph. |
| Can I trust a cached answer? | No notion of staleness. | Cache entries record their dependency hashes and are invalidated when any dependency changes. |
| Can I undo it? | No. | Versioned documents, atomic commits, rollback. |

## How AfterMath maintains dependencies

- **Nodes:** documents, sections, facts, values, decisions, requirements, entities and references. Each node stores its source document, source section, version, content hash, confidence, verification status, origin (`fixture`, `gemini` or `heuristic`), the generating agent and the **exact evidence quote**.
- **Typed edges:** `DEPENDS_ON`, `DERIVED_FROM`, `REFERENCES`, `CONTAINS`, `GENERATED_BY`, `USED_BY`, `SUPERSEDES`, `CONTRADICTS`, `RELATES_TO`. Each edge points from the **dependent to its prerequisite**. A reverse-adjacency index (`idx_edges_to`) makes downstream traversal cheap.
- **Gemini sets the relationships.** Candidates come from shared canonical keys, embedding-nearest sections and equal numeric values. Gemini then confirms each relationship with an evidence sentence. Similarity alone never creates a confirmed edge, and low-confidence edges are stored as `candidate`.
- **Derived values carry formulas.** For example, `annual = MRR × 12` and `MRR = price × subscribers`. They are recomputed in topological order.

## Where Gemini is used

All application-level AI uses the official Google Gen AI SDK (`@google/genai`), server-side only.

| Capability | Model | Notes |
|---|---|---|
| Fact / decision / requirement extraction | Flash | Structured output (`responseJsonSchema`) built from Zod schemas, batched several sections per call, cached by section hash |
| Relationship discovery with evidence | Flash | Only over the candidate neighbourhood, never the whole workspace. Can return formulas (parsed by a safe arithmetic parser, no `eval`) |
| Semantic change classification | Flash | Only when an edit is not a pure value change |
| Semantic patches ("under ₹500" → …) | Flash → **Pro** on failure | Minimal find/replace edits, each validated as an exact unique substring |
| Patch verification | Flash | Runs after deterministic validation passes |
| Candidate-dependency resolution | Flash + **function calling** → Pro if undecided | Bounded tool loop over validated, workspace-scoped tools; evidence inline, stops as soon as every candidate is decided |
| Agent console | Flash + function calling | Read-only tools such as `calculate_blast_radius`, `get_dependents` and `retrieve_relevant_context` |
| Embeddings | `gemini-embedding-001` (768-d) | Only for new or changed sections. Identical content reuses its vector |
| Image planning (chart / AI image) | Flash (or Pro) | Chart data or the visual concept + text layer, numbers as `{{f:ID}}` placeholders |
| Image backgrounds | `gemini-3.1-flash-image` → `gemini-3-pro-image` | Native image output (`responseModalities: ["IMAGE"]`, `imageConfig.aspectRatio`); the prompt forbids any text in the pixels |
| Baseline benchmark | Flash (or Pro) | The whole workspace in one request, for comparison only |

Model IDs are configured with environment variables. The defaults were checked against the Gemini models page and a live key (Dec 2026): Flash tier `gemini-3.8-flash`, Pro tier `gemini-4-carbon` (Google's most capable reasoning model, paid tier), embeddings `gemini-embedding-001`.

**Model failover.** When a model is overloaded (503), out of quota (429) or unavailable to the key (404), calls fail over along `GEMINI_FLASH_FALLBACKS` / `GEMINI_PRO_FALLBACKS`. The model that actually served each call is recorded, together with the fallback reason.

## How agent execution is optimized

1. **Incremental processing.** Sections are content-hashed. Unchanged sections keep their node ids and facts and are never re-extracted or re-embedded.
2. **Deterministic first.** Change detection, value diffing, graph traversal, formula recalculation and literal patches (₹499 → ₹699, ₹1,49,700 → ₹2,09,700 in Indian grouping, ₹59.88 lakh → ₹83.88 lakh) use **no model**.
3. **Dependency-aware context.** A Gemini patch call sees one section, the change summary and the dependent statements. That is roughly 1k tokens instead of the whole workspace.
4. **Adaptive routing.** No model, then Flash, then Pro only after a verification failure. Every call records its routing reason.
5. **Content-addressable cache.** The key is `sha256(task, input hash, dependency hashes, model, prompt version, settings)`. A hit is served only if every recorded dependency still has the same hash.
6. **Delta patches.** Minimal edits. Unrelated content is preserved and checked.
7. **Controlled parallelism.** Sections are patched by topological level with a configurable concurrency limit.
8. **Batching.** Several sections share one extraction call.
9. **Budgets.** The Governor enforces tokens, calls, estimated cost, duration, iterations and retries, and pauses safely when a limit is hit.
10. **Early exit.** No dependents, or everything already synchronized, means zero model calls.
11. **Provider caching.** Gemini implicit-cache counts (`cachedContentTokenCount`) are recorded separately from app-level cache hits. Explicit context caching is not used, because per-call contexts are far below the minimum cacheable size. Correctness never depends on provider caching.

## Architecture

```mermaid
flowchart LR
  subgraph UI["Next.js UI (App Router)"]
    O[Overview] --- G[Knowledge Graph<br/>React Flow]
    D[Documents] --- C[Changes] --- R[Run review<br/>diff + approve]
    M[Memory] --- P[Optimization]
  end
  subgraph API["Route handlers (/api/*)"]
    ING[ingest] --> CH[changes]
    CH --> AG[agents/execute]
    AG --> SSE[runs/:id/events SSE]
    AP[patches/approve] --> CM[commit / rollback]
  end
  subgraph Core["Engine (src/lib)"]
    DET[Change detection<br/>hash + value diff]
    BR[Blast radius<br/>BFS · Tarjan · Kahn]
    PR[Propagation<br/>formulas]
    PA[Patch agent<br/>deterministic / Gemini]
    VE[Verifier<br/>checks + Gemini]
    GOV[Governor budgets]
    CA[(Execution cache)]
    MEM[(Memory layers)]
  end
  DB[(SQLite · node:sqlite)]
  GEM[[Google Gemini<br/>Flash · Pro · Embeddings]]
  UI --> API --> Core --> DB
  PA --> GEM
  VE --> GEM
  ING --> GEM
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, agent loop, algorithms and security model.

## Setup

Requirements: **Node.js ≥ 22.13**, for the built-in `node:sqlite`. No native modules, no external DB and no paid infrastructure.

```bash
npm install
cp .env.example .env.local      # then add GEMINI_API_KEY
npm run db:seed                  # optional: the dev server seeds NovaPay on first use
npm run dev                      # http://localhost:3000
```

Without `GEMINI_API_KEY` the app still runs the full deterministic engine. Semantic rewrites are routed to **human review** and every such state is labelled; nothing is simulated.

### Your files in AfterMath (per-user cloud storage)

Each account gets its own **private, completely empty workspace**. Users upload their own files, and AfterMath turns them into a dependency graph.

- **File browser.** It follows familiar cloud-storage conventions:
  - **New** button (folder, file upload, blank document);
  - My Files, Recent, Starred and Trash;
  - search across file names and contents;
  - grid and list layouts with file previews;
  - right-click and ⋮ menus (open, download, rename, move, star, trash);
  - a details pane and breadcrumb folders.
- **Uploads.** Drag files anywhere onto the file browser or use **New → File upload**. An upload tray shows byte progress and then *Indexing with Gemini…*. The file is stored immediately (the original bytes are kept for download) and indexed in the background. Supported formats: PDF (text-based), DOCX, Markdown and TXT, up to 10 MB each, within a 100 MB quota per user (`AFTERMATH_DRIVE_QUOTA_BYTES`).
- **Trash.** Trashed files and folders (recursively) are excluded from the knowledge graph, search and impact analysis until they are restored. *Delete forever* and *Empty trash* remove the files together with their knowledge and history.
- **Isolation.** Every API route resolves the signed-in user's workspace from the session, and every query is scoped to it. The execution cache, budgets, benchmarks and audit log are per workspace as well. Another account's file ids return 404.
- **Sample files.** `samples/novapay/` contains 12 synthetic NovaPay documents. Drag them in to try AfterMath; they are indexed live by Gemini like any other upload.

### AI-generated documents that stay in sync

**New → Create with AI…** (or right-click a file → *Create report from this file*) asks Gemini to write a report from the files you select, such as an executive summary, investor update or sales one-pager. The report is saved to the drive as a normal file and **keeps itself in sync with its sources**.

- **Bound values.** Gemini must write every sourced number as a `{{f:FACT_ID}}` placeholder. AfterMath renders the live value and links it to the source fact with a `DERIVED_FROM` edge. When the source changes, the number is recalculated and replaced deterministically, with no model call. Formula chains also flow through: a price change updates the pitch figure from ₹59.88 lakh to ₹83.88 lakh.
- **Dependent paragraphs.** Prose that relies on a fact without restating it gets a `DEPENDS_ON` link. Only those paragraphs are sent to Gemini, which either confirms they are still accurate (*no change needed*) or proposes the smallest truthful edit. Edits that remove a claim that has become false (for example "priced below ₹500") are never marked safe, so a human approves them.
- **Validation and repair.** Unknown fact ids are rejected. A raw number equal to a cited fact's value is automatically converted into a binding. Claim-type facts ("below ₹500") cannot be bound. Every block keeps its citations.
- **Automatic trigger.** Saving a file that an AI-generated report depends on starts an update run immediately.
- **Update policy per report.** *Review changes* (default) proposes updates for approval; *Auto-update* commits verified, safe updates on its own; *Freeze* never edits the report and marks it **Outdated**, for documents that have already been sent. *Create updated version* writes a fresh copy from the same brief.
- **Provenance panel.** Each report shows its sources, brief and model, the last sync time, every bound value with its source fact, and every dependent paragraph with the facts it relies on.
- **Measured run (3 Dec 2026, `gemini-3.8-flash`).** Changing the price to ₹699 updated two investor reports. All numbers in four sections were patched deterministically. Gemini confirmed two summaries needed no change and proposed reviewed fixes for the two "below ₹500" rationales. Re-running the same change afterwards made 0 Gemini calls.

### AI-generated slide decks (.pptx) that stay in sync

**Create with AI → Slide deck** builds a presentation from your files: investor pitch, board update, sales deck or custom. Available layouts are title, bullets, metrics, chart, quote and closing, and every slide has speaker notes.

- **Storage format.** A deck is stored as structured Markdown with one section per slide. Its charts are small JSON blocks whose values are bound facts, so the same sync pipeline applies: when a source fact changes, metric tiles, bullets **and chart data** are patched deterministically, and the chart re-draws with the new numbers. Every patch to a deck must leave its chart JSON valid (`deck_structure_valid` check).
- **In the app.** A slide viewer with thumbnails, keyboard navigation, speaker notes and full-screen **Present** mode. File cards show the deck's first slide as a thumbnail.
- **Download .pptx.** The file is built on demand with pptxgenjs from the *current* version, so a download always includes the latest synced numbers. It uses native, editable PowerPoint charts and speaker notes, in a monochrome design matching the app. *Source* downloads the underlying Markdown.
- **Claim paraphrases.** When a slide paraphrases a claim in words ("below five hundred rupees"), it is still linked to that claim, by citation or by word overlap, so Gemini revisits it when the claim's underlying fact changes.
- **Measured run (3 Dec 2026).** A board deck was generated with 13 bound values. Changing the price moved the downloaded `.pptx` from ₹499 to ₹699 and the native chart from 5,988,000 to 8,388,000. Under the *Auto-update* policy, 4 verified slide updates were committed automatically, and the slide whose "below ₹500" claim had become false waited for approval.

### AI images (.png) that stay in sync

**Create with AI → Chart image** or **AI image**, in four sizes: landscape 16:9, square 1:1, portrait 4:5 and story 9:16.

- **Chart image.** A bar, line, pie or doughnut chart, or KPI cards, drawn as SVG from bound values and rasterised with resvg. When a source value changes the chart is patched deterministically and redrawn exactly; there is no model call and no new picture.
- **AI image.** Built in two layers:
  - **The picture.** Gemini Flash writes a visual prompt, and the Gemini image model paints a background with **no text in it**.
  - **The text layer.** AfterMath draws the headline, price and footer on top. These are bound facts, so a price change updates the image instantly without repainting.
  - **When the concept changes.** If a change affects the visual concept (the prompt cites the changed fact), Gemini proposes a new prompt. That patch is **never marked safe**, even under *Auto-update*, because approving it pays for a new picture. Once it is approved, the background is regenerated and tagged people get an *image regenerated* notification.
- **Live link.** An admin can publish a live link (`/api/embed/<token>`) to use the image on a website or in an email. It always serves the current version, with a 60 s cache, and can be revoked at any time. Downloads are available as PNG or SVG, and *Source* gives the structured Markdown.
- **Measured (3 Dec 2026).** `gemini-3.1-flash-image` returned a 16:9 background in about 14 s. Composing the image with the ₹699/month price layer produced a valid PNG.

### Teams, tags and notifications

- **One workspace, many users.** The account that signs up is the workspace **admin**. On the **Team** page, admins add users (with a temporary password they must change at first sign-in), change roles and remove users. Admins always keep at least one admin, and files uploaded by a removed user stay in the workspace. Members can upload, edit and create files.
- **Tags.** Admins tag people on a file, for example the marketing lead on the launch ad.
- **Notifications.** Tagged people are notified in the **bell** (top right) when:
  - the file is edited or gets a new version;
  - an update is proposed for it;
  - it is updated (with the cause, e.g. *Pricing Policy changed (₹499 → ₹699)*);
  - it is marked outdated (freeze policy);
  - its AI picture is regenerated.
- **Read state.** Notifications stay unread until the person marks them read, one by one or with *Mark all as read*.

### Accounts and access

Every page and API endpoint requires a signed-in user. On first visit you land on **/login**; use **Create an account** to register (name, email, password of 8+ characters with letters and numbers).

- Passwords are hashed with scrypt and a per-user random salt; plaintext is never stored or logged.
- Sessions are 32-byte random tokens in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production), valid for 7 days. Only a SHA-256 of the token is stored, so a database copy cannot be used to hijack sessions.
- Authorization is enforced inside every route handler, including the SSE stream. The Next.js proxy only redirects anonymous visitors to the sign-in page.
- Failed sign-ins are throttled (10 attempts per 15 minutes per email and per IP). Post-login redirects only accept same-origin paths.
- Sign-up, sign-in, sign-out, failed sign-ins, edits, approvals, commits and rollbacks are written to the audit log with the user's email.


### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | — | Server-side Gemini key |
| `GEMINI_FLASH_MODEL` | `gemini-3.8-flash` | Routine extraction, patches, verification |
| `GEMINI_PRO_MODEL` | `gemini-4-carbon` | Escalation after verification failure / undecided candidates |
| `GEMINI_FLASH_FALLBACKS` / `GEMINI_PRO_FALLBACKS` | `gemini-3.7-flash,gemini-3.5-flash-lite` / `gemini-4-hydrogen,gemini-3.8-flash` | Failover chains |
| `GEMINI_IMAGE_MODEL` / `GEMINI_IMAGE_FALLBACKS` | `gemini-3.1-flash-image` / `gemini-3-pro-image` | AI image backgrounds |
| `GEMINI_EMBEDDING_MODEL` / `_DIMS` | `gemini-embedding-001` / `768` | Semantic retrieval |
| `GEMINI_FLASH_THINKING` | `low` | Thinking level for Flash (empty = model default) |
| `GEMINI_PRICING_JSON` | built-in table | Price overrides for **estimated** cost |
| `AFTERMATH_DB_PATH` | `data/aftermath.db` | SQLite file |
| `AFTERMATH_MAX_UPLOAD_BYTES` | 10 MB | Upload limit |
| `AFTERMATH_CONCURRENCY` / `AFTERMATH_MAX_RETRIES` | 3 / 3 | Parallelism and API retry/backoff |

### Scripts

`npm run dev` · `npm run build` · `npm test` · `npm run typecheck` · `npm run lint` · `npm run db:init` · `npm run db:seed` · `npm run check` (all of the above)

## REST API (use AfterMath as an external memory and dependency service)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/documents/ingest` | Upload (multipart: .md/.txt/.pdf/.docx) or JSON `{title, content, authoritative}` |
| GET | `/api/documents` · `/api/documents/:id` | List / detail (sections, facts, edges, versions) |
| PATCH | `/api/documents/:id` | Edit `{content, expectedVersion}` → change events |
| GET | `/api/graph` · `/api/graph/blast?nodeId=` | Graph / what-if blast radius |
| POST | `/api/changes/analyze` · `/api/agents/plan` | Impact + plan preview (no model calls) |
| POST | `/api/agents/execute` | Start a run `{changeEventIds, budget?}` |
| GET | `/api/runs/:id` · `/api/runs/:id/events` | Run detail / **SSE** live events |
| POST | `/api/patches/approve` · PATCH `/api/patches/:id` | Approve/reject (incl. `safeOnly`) / human edit |
| POST | `/api/runs/:id/commit` · `/rollback` · `/rerun` | Atomic commit / rollback / replay |
| POST | `/api/memory/retrieve` | **Agent Context API**: minimal current context for a task |
| POST | `/api/agents/ask` | Gemini function-calling console (read-only tools) |
| POST/GET | `/api/benchmark` | Baseline vs AfterMath measurement |
| GET | `/api/analytics` · `/api/overview` · `/api/audit` | Metrics, health, audit log |

## Benchmark methodology

`POST /api/benchmark` seeds **two identical NovaPay snapshots** and applies the same edit to both:

- **Baseline:** one Gemini request containing all 12 documents and the edit. The model returns full updated documents, which are applied as-is.
- **AfterMath:** deterministic detection, traversal, routed patching and verification, then commit of verified patches. Cache reads are **disabled**, so the run is measured cold.

Both are scored against the same ground truth (`src/lib/demo/novapay.ts → GROUND_TRUTH`): affected documents identified, missed dependencies, unnecessary modifications (for example, touching the "499 ms" latency budget or the "₹499" stipend), and stale or missing values. Token counts come from Gemini `usageMetadata` and latency from wall-clock time. Cost is **estimated** from the configurable price table and is not actual billing. Indexing cost is reported separately; it is zero here because both snapshots use the fixture graph. When no benchmark has run, the UI shows N/A. No numbers are pre-filled.

### Measured results (3 Dec 2026, NovaPay ₹499 → ₹699, cold, cache reads disabled)

| | Gemini calls | Tokens in / out / thinking | Est. cost | Latency | Docs correct | Missed | Value failures |
|---|---|---|---|---|---|---|---|
| Baseline, `gemini-3.8-flash`, all 12 docs | 1 | 2,008 / 630 / 0 | $0.0039 | 38.5 s | 3 / 8 | 5 | 27 |
| AfterMath (same run) | 8 | 4,713 / 569 / 3,519 | $0.0189 | 50.9 s | **8 / 8** | 0 | **0** |
| Baseline, `gemini-4-carbon`, all 12 docs | 1 | 2,287 / 1,435 / 2,153 | $0.0809 | 51.8 s | 7 / 8 | 1 | 6 |
| AfterMath (same run) | 7 | 3,954 / 539 / 227 | $0.0058 | 35.7 s | **8 / 8** | 0 | **0** |

Both modes made 0 unnecessary modifications. AfterMath is the only mode that met the full ground truth, and it was 14× cheaper and faster than the best-model baseline. Against the cheap Flash baseline it cost more, because the whole NovaPay workspace is only about 2k tokens. Token savings grow with workspace size, but larger workspaces have not been benchmarked yet. Latency is dominated by Gemini response times, which varied a lot between runs. Costs are estimates from the price table.

## Testing

```bash
npm test         # 57 tests (vitest)
```

The tests cover ingestion (heuristic and grounded Gemini output), schema validation, direct, transitive and cyclic traversal, conflict blocking, changed-section detection, unchanged-section reuse, formatting-only edits, cache hits and invalidation, financial recalculation, Indian/Western number formatting, patch validation, exact-substring enforcement, optimistic version conflicts, budget enforcement, and transaction rollback. Four end-to-end integration tests cover the pricing demo: the deterministic path, the model-routed path with cache reuse, Flash→Pro escalation, and partial commits with rollback. Further tests cover slide decks and `.pptx` export, teams and notifications, and images: a chart redrawn without any image call, an AI image whose price layer updates while its visual-prompt patch waits for approval, regeneration with an *image regenerated* notification, and live-link revocation. Tests that exercise model-routed code use a scripted stand-in provider defined in `tests/helpers.ts`, which is never used by the app.

## Current limitations

- **Images are not generated yet.** Data images and AI-generated images are planned as phase 3.
- **No sharing between accounts.** Every workspace is private; sharing, teams and roles are not implemented.
- **Single workspace in the UI.** The engine and schema are workspace-scoped, and the benchmark uses throwaway workspaces.
- **Benchmark fixture.** The benchmark and the tests use a hand-written NovaPay graph (labelled `fixture`) so that results are reproducible. Files you upload are always indexed live by Gemini.
- **Heuristic fallback without a key.** User-uploaded documents are indexed by a heuristic extractor (numeric values only, `candidate` edges). Full extraction and relationship discovery need Gemini.
- **Scanned PDFs are not supported.** Only text-based PDFs.
- **Semantic rewrites need Gemini or a human.** "Under ₹500"-style claims are never auto-patched without one of them.
- **Explicit Gemini context caching is not used** (see Optimizations above). The MCP server stretch goal is not implemented; the REST API is the integration surface.

See [DEMO.md](DEMO.md) for the 3-minute demo script and [SUBMISSION.md](SUBMISSION.md) for the hackathon write-up.
