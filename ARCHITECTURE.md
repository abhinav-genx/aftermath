# AfterMath — Architecture

## Layers

```
src/lib/
  config.ts            env-driven model IDs, price table, limits
  db/                  node:sqlite wrapper (WAL, FKs, nested tx via savepoints) + migrations
  core/                hashing, section splitting, value extraction/formatting (₹, lakh, crore, %)
  graph/               types, store (nodes/edges/reverse adjacency), traversal (BFS, Tarjan, Kahn,
                       propagation), formulas + safe formula parser
  gemini/              provider (SDK, retries, usage capture, structured output), prompts + Zod schemas
  ingest/              documents/versions/sections, parsing (md/txt/pdf/docx), extraction + relations
  changes/             incremental change detection → change events
  agent/               governor, orchestrator, patcher/verifier, commit/rollback, tools, tool agent,
                       analyze (read-only impact preview), events (SSE source)
  cache/               content-addressable execution cache with dependency hashes
  memory/              embeddings + retrieval, four memory layers, Agent Context API
  benchmark/           baseline vs AfterMath runner, analytics
  demo/                NovaPay fixture workspace + ground truth
```

The graph engine, the orchestrator and the optimization layer (cache, governor, routing) are separate modules with narrow interfaces. Any of them can be reused on its own. The pure graph algorithms in `graph/traversal.ts` have no I/O at all.

## Data model

```mermaid
erDiagram
  workspaces ||--o{ documents : has
  documents ||--o{ document_versions : "history"
  documents ||--o{ document_sections : "per version"
  workspaces ||--o{ knowledge_nodes : has
  knowledge_nodes ||--o{ knowledge_edges : "from (dependent)"
  knowledge_nodes ||--o{ knowledge_edges : "to (prerequisite)"
  knowledge_nodes ||--o| embeddings : has
  change_events ||--o{ impact_analyses : analysed
  impact_analyses ||--o{ execution_plans : planned
  agent_runs ||--o{ agent_steps : emits
  agent_runs ||--o{ document_patches : proposes
  agent_runs ||--o{ token_usage : measures
  execution_cache ||--o{ cache_deps : "depends on node@hash"
  memory_entries ||--o{ memory_deps : "depends on node@hash"
```

Tables: `workspaces, documents, document_versions, document_sections, knowledge_nodes, knowledge_edges, embeddings, change_events, impact_analyses, execution_plans, agent_runs, agent_steps, document_patches, execution_cache, cache_deps, token_usage, memory_entries, memory_deps, benchmarks, audit_logs, settings`.

Indexes cover the hot paths:

- traversal: `idx_edges_to` (reverse adjacency), `idx_edges_from`
- lookup: `idx_nodes_section`, `idx_nodes_key`, `idx_sections_doc_ver`
- content hashes: `idx_sections_hash`, `idx_nodes_hash`, `idx_embeddings_hash`
- cache invalidation: `idx_cache_deps_node`, `idx_memory_deps_node`

**Section identity.** A section's knowledge node id is stable across versions. When a document is edited, new sections are matched to old ones first by content hash (unchanged), then by heading, then by Jaccard similarity. Unchanged sections keep their node and all of its facts.

## Change detection

1. Normalise the text and split it into sections. The sections always rejoin to the exact original document.
2. Match sections to the previous version (hash → heading → similarity).
3. For each modified section:
   - formatting-insensitive comparison detects `formatting` edits;
   - a numeric-literal diff (`diffArrays` over parsed values) yields `old → new` pairs;
   - pairs are mapped to fact nodes whose evidence quote contains the old literal.
4. Write a structured **change event**: document, section, previous and updated value, classification, affected fact ids, confidence, evidence, method and timestamp.
5. Update the source fact's value, invalidate cache entries and mark memories that depended on the changed nodes as stale. All of this happens in one transaction.

Gemini is consulted only for non-numeric (semantic) edits, to classify the change and re-extract the changed section.

## Blast radius engine

```mermaid
flowchart TD
  A[changed fact ids] --> B[BFS over reverse adjacency<br/>best-confidence path per node]
  B --> C[Tarjan SCC on impacted subgraph<br/>cycles → requires review]
  B --> D[CONTRADICTS touching impact<br/>→ blocked by conflict]
  B --> E[candidate / weak / low-confidence paths<br/>→ possibly affected]
  F[propagateValues: topological order<br/>copy · formula · semantic] --> G[already synchronized?]
  C & D & E & G --> H[classify leaf nodes]
  H --> I[roll up to sections/documents<br/>+ affected % of workspace]
  H --> J[Kahn levels → execution order]
```

- Impact direction is derived from the edge type. `DEPENDS_ON`, `DERIVED_FROM`, `REFERENCES`, `CONTAINS` and `GENERATED_BY` point dependent→prerequisite. `USED_BY` is reversed. `RELATES_TO` is weak (confidence × 0.75). `SUPERSEDES` and `CONTRADICTS` do not propagate.
- Duplicate-work elimination: each node keeps a single best path.
- Classes: `requires_update`, `possibly_affected`, `requires_review`, `unaffected`, `already_synchronized`, `blocked_conflict`.
- Already synchronized: committed facts store `syncedTo: {rootId: rootHash}`, so a replay against the same source state exits early.

## Agent execution loop

```mermaid
sequenceDiagram
  participant U as User
  participant O as Orchestrator
  participant G as Governor
  participant Gm as Gemini
  participant DB as SQLite
  U->>O: edit → change event → execute
  O->>DB: OBSERVE (load events)
  O->>Gm: UNDERSTAND (only for semantic edits)
  O->>DB: TRACE: loadGraph, blastRadius, propagateValues, persist impact
  alt candidates reached
    O->>Gm: function calling (get_fact, get_document_section, record_candidate_decision)
  end
  O->>DB: PLAN: per-section routing + cost estimate
  loop level by level (bounded concurrency)
    O->>O: deterministic literal patch
    O->>G: admit(call)
    O->>Gm: Flash patch (semantic refs only, cached)
    O->>O: deterministic validation
    O->>Gm: Flash verification
    opt verification failed
      O->>Gm: Pro patch with verifier feedback
    end
  end
  O-->>U: awaiting approval (SSE events throughout)
  U->>O: approve safe / edit / reject → commit
  O->>DB: one transaction: version checks, new versions, fact sync, cache + memory invalidation, audit
  U->>O: rollback (restores as new versions)
```

Roles are functions, not separate chat sessions. Only the steps that need language understanding call Gemini, and related work is merged into one structured call (for example, batched extraction).

### Validation (deterministic first)

- `document_version`: the document is still at the version the patch was built on.
- `section_unchanged_since_plan`: the section text still matches the patch's base text.
- `edits_apply_cleanly`: model edits are exact, unique substrings and do not overlap.
- `values_match_authority`: every recomputed value is present in the authoritative format.
- `no_unsupported_numbers`: the patch introduces no number that is absent from the section and from the change set.
- `stale_references_removed`: the edited statements no longer carry the old value.
- `unrelated_content_preserved`: changed characters stay within 35% of the section (minimum 120).
- `structure_preserved`: the heading and markdown structure are intact.

Gemini verification runs only after these pass, and only for model-written patches. A patch is **safe** when it is verified and its confidence is at or above the threshold.

### Commit and rollback

`commitRun` runs in one SQLite transaction:

1. optimistic version check for every document;
2. section-base check;
3. write new versions and sections;
4. synchronise the facts each patch covered (`syncedTo`);
5. rebase still-open patches whose section was untouched;
6. invalidate cache and memory entries;
7. write the audit log.

Snapshots of the earliest pre-commit state are kept per document and node. Runs can be committed in several steps (`partially_committed`). Rollback writes the snapshot content back as **new** versions, so history is never destroyed. It can optionally also revert the triggering source edit, which returns the workspace to its previous consistent state.

## Tool system (function calling)

`search_knowledge, get_document, get_document_section, get_fact, get_dependencies, get_dependents, calculate_blast_radius, retrieve_relevant_context, estimate_execution_cost, propose_document_patch, validate_patch, get_cached_result, request_human_approval, record_candidate_decision`

- Arguments are validated with Zod. Ids must match `^[A-Za-z0-9_-]+$` and belong to the active workspace.
- Tools never expose raw SQL or the filesystem.
- `propose_document_patch` creates a **proposal** with status `review`. Documents change only through the commit service.
- The tool loop is bounded by the Governor (iterations, calls, tokens, cost, duration). Tool errors are returned to the model, not thrown.

## Security and reliability

- The API key is server-side only. The browser talks only to `/api/*`.
- Uploaded content is untrusted. It is wrapped in `<untrusted_*>` tags, the system prompts forbid following embedded instructions, wrapper-closing tags are neutralised, and every model output is validated structurally and semantically (quotes must be substrings, ids must come from the provided set, formulas use a whitelist parser).
- Uploads are capped by size and type and parsed locally. Control characters are stripped.
- Retries use exponential backoff with jitter on 429/5xx. If a model rejects the thinking config, the call is retried once without it. Schema failures get one corrective retry.
- If Gemini is unavailable, the API returns 503 with a clear message and existing data is preserved. A failed run is marked `failed` and leaves documents untouched.
- `token_usage` stores counts, model, routing reason and errors, never document contents. The audit log records actions and ids.

## Memory layers and the Agent Context API

| Layer | Storage | Staleness |
|---|---|---|
| Semantic | `knowledge_nodes`, `knowledge_edges`, `embeddings` | node hash/version |
| Episodic | `memory_entries(layer=episodic)`: task, nodes consumed, artifacts, models, tokens, duration, dependencies, output hash, validation | `memory_deps` → marked stale on change |
| Artifact | `documents`, `document_versions`, `document_sections` | versions |
| Procedural | `memory_entries(layer=procedural)`: verified workflow templates with success counts | — |

`POST /api/memory/retrieve {task}` returns the top-k relevant nodes with their one-hop dependency neighbourhood, provenance, synchronisation status and any stale memories. External agents get current, minimal context without reconstructing the workspace.
