/**
 * SQLite schema migrations. Applied in order; PRAGMA user_version tracks the current one.
 * Uses Node's built-in `node:sqlite` driver — no native compilation, no external DB server.
 */
export const MIGRATIONS: string[] = [
  /* 1 — core schema */ `
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'user',          -- user | demo | benchmark
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    doc_type TEXT NOT NULL DEFAULT 'document',
    authoritative INTEGER NOT NULL DEFAULT 0,
    origin TEXT NOT NULL DEFAULT 'user',         -- user | fixture | generated
    current_version INTEGER NOT NULL DEFAULT 1,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    index_method TEXT NOT NULL DEFAULT 'none',   -- fixture | gemini | heuristic | none
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(workspace_id, slug)
  );
  CREATE INDEX IF NOT EXISTS idx_documents_ws ON documents(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(content_hash);

  CREATE TABLE IF NOT EXISTS document_versions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_by TEXT NOT NULL,                    -- user | agent:<run> | rollback:<run> | seed
    reason TEXT,
    run_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(document_id, version)
  );

  CREATE TABLE IF NOT EXISTS document_sections (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    node_id TEXT NOT NULL,                       -- stable section identity (knowledge node)
    position INTEGER NOT NULL,
    heading TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sections_doc_ver ON document_sections(document_id, version);
  CREATE INDEX IF NOT EXISTS idx_sections_node ON document_sections(node_id);
  CREATE INDEX IF NOT EXISTS idx_sections_hash ON document_sections(content_hash);

  CREATE TABLE IF NOT EXISTS knowledge_nodes (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    type TEXT NOT NULL,       -- document | section | fact | entity | decision | requirement | value | artifact | task | cached_output | reference | version
    key TEXT,                 -- canonical key, e.g. pricing.monthly_price
    label TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    value_json TEXT,          -- normalized value / formula
    source_document_id TEXT,
    source_section_id TEXT,   -- section node id
    version INTEGER NOT NULL DEFAULT 1,
    content_hash TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'current',     -- current | stale | synchronized | conflict | review
    verification TEXT NOT NULL DEFAULT 'unverified', -- verified | candidate | unverified
    evidence TEXT,            -- exact supporting quote from the source text
    origin TEXT NOT NULL,     -- fixture | gemini | heuristic | deterministic | system
    generated_by TEXT,        -- agent / model that produced it
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_nodes_ws_type ON knowledge_nodes(workspace_id, type);
  CREATE INDEX IF NOT EXISTS idx_nodes_doc ON knowledge_nodes(source_document_id);
  CREATE INDEX IF NOT EXISTS idx_nodes_section ON knowledge_nodes(source_section_id);
  CREATE INDEX IF NOT EXISTS idx_nodes_key ON knowledge_nodes(workspace_id, key);
  CREATE INDEX IF NOT EXISTS idx_nodes_hash ON knowledge_nodes(content_hash);

  -- Direction: from_id (dependent) -> to_id (prerequisite)
  CREATE TABLE IF NOT EXISTS knowledge_edges (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    from_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
    type TEXT NOT NULL,       -- DEPENDS_ON | DERIVED_FROM | REFERENCES | CONTAINS | GENERATED_BY | USED_BY | SUPERSEDES | CONTRADICTS | RELATES_TO
    confidence REAL NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'confirmed',   -- confirmed | candidate
    evidence TEXT,
    origin TEXT NOT NULL,     -- fixture | gemini | heuristic | system
    created_at TEXT NOT NULL,
    UNIQUE(from_id, to_id, type)
  );
  CREATE INDEX IF NOT EXISTS idx_edges_from ON knowledge_edges(from_id);
  CREATE INDEX IF NOT EXISTS idx_edges_to ON knowledge_edges(to_id);       -- reverse adjacency
  CREATE INDEX IF NOT EXISTS idx_edges_ws ON knowledge_edges(workspace_id);

  CREATE TABLE IF NOT EXISTS embeddings (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(node_id, model)
  );
  CREATE INDEX IF NOT EXISTS idx_embeddings_ws ON embeddings(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_embeddings_hash ON embeddings(content_hash, model);

  CREATE TABLE IF NOT EXISTS change_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL,
    section_id TEXT,
    from_version INTEGER NOT NULL,
    to_version INTEGER NOT NULL,
    classification TEXT NOT NULL,   -- value_change | formatting | semantic | added | removed
    previous_value TEXT,
    updated_value TEXT,
    affected_fact_ids TEXT NOT NULL DEFAULT '[]',
    value_changes_json TEXT NOT NULL DEFAULT '[]',
    confidence REAL NOT NULL DEFAULT 1,
    evidence TEXT,
    method TEXT NOT NULL,           -- deterministic | gemini | heuristic
    details_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_changes_ws ON change_events(workspace_id, created_at);

  CREATE TABLE IF NOT EXISTS impact_analyses (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    change_event_id TEXT NOT NULL,
    root_node_ids TEXT NOT NULL,
    result_json TEXT NOT NULL,
    affected_pct REAL NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_impact_change ON impact_analyses(change_event_id);

  CREATE TABLE IF NOT EXISTS execution_plans (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    change_event_id TEXT NOT NULL,
    impact_analysis_id TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    estimate_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    change_event_id TEXT,
    plan_id TEXT,
    mode TEXT NOT NULL,             -- aftermath | replay | baseline | benchmark
    status TEXT NOT NULL,           -- queued | running | awaiting_approval | committed | completed | failed | paused_budget | rolled_back | conflict
    phase TEXT NOT NULL DEFAULT 'OBSERVE',
    budget_json TEXT NOT NULL,
    totals_json TEXT NOT NULL DEFAULT '{}',
    snapshot_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    committed_at TEXT,
    rolled_back_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_runs_ws ON agent_runs(workspace_id, created_at);

  CREATE TABLE IF NOT EXISTS agent_steps (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    phase TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    detail_json TEXT,
    model TEXT,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_steps_run ON agent_steps(run_id, seq);

  CREATE TABLE IF NOT EXISTS document_patches (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    expected_version INTEGER NOT NULL,
    section_id TEXT NOT NULL,       -- section node id
    original_text TEXT NOT NULL,
    replacement_text TEXT NOT NULL,
    hunks_json TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL,
    evidence TEXT,
    confidence REAL NOT NULL,
    dependencies_json TEXT NOT NULL DEFAULT '[]',
    method TEXT NOT NULL,           -- deterministic | gemini-flash | gemini-pro | human
    routing_reason TEXT,
    status TEXT NOT NULL,           -- proposed | verified | failed | review | approved | rejected | applied | rolled_back | superseded
    safe INTEGER NOT NULL DEFAULT 0,
    validation_json TEXT,
    applied_version INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_patches_run ON document_patches(run_id);
  CREATE INDEX IF NOT EXISTS idx_patches_doc ON document_patches(document_id);

  CREATE TABLE IF NOT EXISTS execution_cache (
    key TEXT PRIMARY KEY,
    workspace_id TEXT,
    task_type TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    output_json TEXT NOT NULL,
    output_hash TEXT NOT NULL,
    valid INTEGER NOT NULL DEFAULT 1,
    invalidated_reason TEXT,
    hits INTEGER NOT NULL DEFAULT 0,
    tokens_saved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_hit_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cache_task ON execution_cache(task_type);

  CREATE TABLE IF NOT EXISTS cache_deps (
    cache_key TEXT NOT NULL REFERENCES execution_cache(key) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    node_hash TEXT NOT NULL,
    PRIMARY KEY (cache_key, node_id)
  );
  CREATE INDEX IF NOT EXISTS idx_cache_deps_node ON cache_deps(node_id);   -- invalidation lookup

  CREATE TABLE IF NOT EXISTS token_usage (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,
    run_id TEXT,
    benchmark_id TEXT,
    mode TEXT NOT NULL,             -- aftermath | baseline | indexing | console
    task_type TEXT NOT NULL,
    model TEXT NOT NULL,
    tier TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    thinking_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    est_cost_usd REAL NOT NULL DEFAULT 0,
    routing_reason TEXT,
    cache_hit INTEGER NOT NULL DEFAULT 0,
    success INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_run ON token_usage(run_id);
  CREATE INDEX IF NOT EXISTS idx_usage_ws ON token_usage(workspace_id, created_at);

  CREATE TABLE IF NOT EXISTS memory_entries (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    layer TEXT NOT NULL,            -- episodic | procedural
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    content_json TEXT NOT NULL,
    output_hash TEXT,
    stale INTEGER NOT NULL DEFAULT 0,
    stale_reason TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memory_ws ON memory_entries(workspace_id, layer);

  CREATE TABLE IF NOT EXISTS memory_deps (
    memory_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    node_hash TEXT NOT NULL,
    PRIMARY KEY (memory_id, node_id)
  );
  CREATE INDEX IF NOT EXISTS idx_memory_deps_node ON memory_deps(node_id);

  CREATE TABLE IF NOT EXISTS benchmarks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,
    status TEXT NOT NULL,
    scenario TEXT NOT NULL,
    result_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    details_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_ws ON audit_logs(workspace_id, created_at);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  /* 2 — user accounts and sessions */ `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,        -- scrypt$N$r$p$salt$hash
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  -- only a SHA-256 of the session token is stored; the raw token lives in an httpOnly cookie
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  `,
  /* 3 — per-user drives: folders, trash, stars, original files */ `
  ALTER TABLE users ADD COLUMN workspace_id TEXT;
  ALTER TABLE workspaces ADD COLUMN owner_id TEXT;

  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    starred INTEGER NOT NULL DEFAULT 0,
    trashed_at TEXT,
    origin TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_folders_ws_parent ON folders(workspace_id, parent_id);

  ALTER TABLE documents ADD COLUMN folder_id TEXT;
  ALTER TABLE documents ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE documents ADD COLUMN trashed_at TEXT;
  ALTER TABLE documents ADD COLUMN file_name TEXT;
  ALTER TABLE documents ADD COLUMN file_format TEXT NOT NULL DEFAULT 'md';
  ALTER TABLE documents ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE documents ADD COLUMN owner_id TEXT;
  ALTER TABLE documents ADD COLUMN last_opened_at TEXT;
  ALTER TABLE documents ADD COLUMN index_status TEXT NOT NULL DEFAULT 'ready';  -- queued | indexing | ready | failed
  ALTER TABLE documents ADD COLUMN index_error TEXT;
  CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(workspace_id, folder_id);

  -- the original uploaded bytes (PDF/DOCX/MD/TXT), available for download
  CREATE TABLE IF NOT EXISTS file_blobs (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  /* 4 — AI-generated artifacts that stay in sync with their sources */ `
  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'report',
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    source_document_ids TEXT NOT NULL,      -- JSON array
    folder_id TEXT,
    tier TEXT NOT NULL DEFAULT 'flash',
    policy TEXT NOT NULL DEFAULT 'review',  -- review | auto | freeze
    status TEXT NOT NULL,                   -- generating | ready | outdated | failed
    status_reason TEXT,
    error TEXT,
    model TEXT,
    recipe_json TEXT,                       -- validated block templates, bindings, warnings
    derived_from_artifact_id TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    generated_at TEXT,
    last_synced_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_artifacts_ws ON artifacts(workspace_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_artifacts_doc ON artifacts(document_id);
  `,
  /* 5 — teams (roles), file tags, notifications, image renders */ `
  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';          -- admin | member
  ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN created_by TEXT;

  CREATE TABLE IF NOT EXISTS file_tags (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tagged_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (document_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_file_tags_user ON file_tags(user_id);

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,          -- tagged | edited | new_version | update_proposed | updated | outdated | image_regenerated
    title TEXT NOT NULL,
    body TEXT,
    document_id TEXT,
    run_id TEXT,
    actor TEXT,
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);

  -- rendered / generated image layers (AI image backgrounds keyed by prompt hash)
  CREATE TABLE IF NOT EXISTS image_renders (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    prompt_hash TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    model TEXT,
    status TEXT NOT NULL DEFAULT 'ready',   -- generating | ready | failed
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_image_renders_doc ON image_renders(document_id, prompt_hash);
  `,
  /* 6 — artifact options (image aspect ratio etc.) */ `
  ALTER TABLE artifacts ADD COLUMN options_json TEXT;
  `,
];
