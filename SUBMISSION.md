# AfterMath — Hackathon submission (MLH HackDays LPU 2026 · Best Use of the Google Gemini API)

**Tagline:** Change once. Update everywhere.

## Inspiration
Every AI agent we built had the same blind spot. It could *write* a spec, a pitch deck or a financial model, but the moment an underlying fact changed it had no idea what it had made obsolete. It would either re-read and regenerate everything, burning tokens and risking new mistakes, or miss the dependency entirely. We wanted agents to have something like a build system for knowledge.

## What it does
AfterMath maintains a living, typed dependency graph of a workspace: facts, values, decisions and requirements, each with its exact source quote, section, version and origin. When a document changes:

1. **Detects** the precise fact change deterministically (section hashes and numeric diffs).
2. **Traces** the blast radius through the reverse-dependency graph (BFS, cycle detection with Tarjan SCC, topological execution levels). Unrelated documents are provably untouched.
3. **Recalculates** derived numbers from formulas, for example annual revenue ₹5,988,000 → ₹8,388,000.
4. **Patches** only affected sections. Literal values are rewritten deterministically; Gemini Flash rewrites semantic claims ("under ₹500"), escalating to Gemini Pro if verification fails.
5. **Verifies** each patch with deterministic checks, then Gemini, and asks a human to approve.
6. **Commits atomically** with optimistic concurrency, and can **roll back** at any time.

It also exposes an **Agent Context API**, so other agents can retrieve minimal, current context with provenance. It records episodic and procedural memory and marks memories and cached results stale when their facts change.

## How we used Gemini
- **Structured output** (`responseJsonSchema` from Zod) for extraction, relationship discovery, change classification, patching and verification. Every response is validated again on our side.
- **Function calling**: a bounded tool loop resolves uncertain dependencies (`get_fact`, `get_document_section`, `record_candidate_decision`) and powers an agent console with read-only graph tools such as `calculate_blast_radius`.
- **Adaptive model routing**: no model, then Flash, then Pro only after a verification failure. Every call logs why it was routed.
- **Gemini embeddings**, only for new or changed sections, power semantic retrieval.
- **Measured usage**: input, output, thinking and provider-cached tokens come from `usageMetadata`. App-level cache hits are tracked separately.

## How we built it
Next.js 16 (App Router) and TypeScript, Tailwind v4, React Flow with dagre, Motion, Recharts, and the official `@google/genai` SDK. Storage is SQLite via Node's built-in `node:sqlite` (no native modules, no external DB), with Zod everywhere and vitest for testing. Everything runs locally with `npm run dev`.

## Challenges
- Keeping AI out of the places where determinism is better: value diffs, graph traversal, arithmetic and formatting (Indian lakh/crore grouping).
- Making model patches safe: exact-substring edits, an "unsupported numbers" guard and an unrelated-content budget. A Flash patch that invents "under ₹750" is caught and escalated to Pro.
- A cache that can never serve stale answers: every entry records the content hashes of its dependencies.

## Accomplishments
- An end-to-end pricing-change demo that matches ground truth across all 12 documents, including derived financials. It leaves same-number distractors (a ₹499 stipend, a 499 ms latency budget) alone.
- 32 automated tests, including four end-to-end integration scenarios, plus a clean typecheck, lint and production build.
- An honest UI: fixture data is labelled, metrics come only from measurements, and N/A is shown when nothing has been measured.

## What's next
An MCP server on top of the existing tool registry, GitHub and Google Drive connectors, multi-workspace collaboration, and code artifacts as graph nodes (so an API change can reach the docs that describe it).
