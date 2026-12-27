-- Gloss: a signed-in reader's shelf, marks and notes, mirrored from the browser.
-- Every synced table has the same shape so one sync route serves them all:
-- rows are owned by a Clerk user id, carry the client's object as jsonb, and
-- are never hard-deleted by the app (a tombstone tells other devices).
-- Safe to run more than once.

create table if not exists articles (
  user_id text not null,
  id text not null,
  article_id text not null,
  data jsonb not null,          -- the shelf entry: title, author, words, origin
  doc jsonb,                    -- the full text; null for bundled samples and tombstones
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists highlights (
  user_id text not null,
  id text not null,
  article_id text not null,
  data jsonb not null,          -- anchor (with quote), colour, createdAt
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists glosses (
  user_id text not null,
  id text not null,
  article_id text not null,
  data jsonb not null,          -- anchor or position, action, question, turns
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists briefs (
  user_id text not null,
  id text not null,             -- the article id: one per text
  article_id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists progress (
  user_id text not null,
  id text not null,             -- the article id: one per text
  article_id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists articles_user_updated on articles (user_id, updated_at);
create index if not exists highlights_user_updated on highlights (user_id, updated_at);
create index if not exists glosses_user_updated on glosses (user_id, updated_at);
create index if not exists briefs_user_updated on briefs (user_id, updated_at);
create index if not exists progress_user_updated on progress (user_id, updated_at);

-- Free use of the shared Together key: one counter per reader per day.
-- A subject is "answer:user:<clerk id>" or "answer:ip:<hashed address>"; raw addresses are never stored.
create table if not exists free_usage (
  subject text not null,
  day date not null default current_date,
  count integer not null default 0,
  primary key (subject, day)
);

-- What that free use cost, in dollars: the allowance is a budget, not a count.
-- "free:all" is everyone's total, for the daily ceiling.
alter table free_usage add column if not exists usd double precision not null default 0;

-- Covers painted for a signed-in reader's texts (opt-in), so other devices fetch them
-- instead of painting them again. A JPEG, base64.
create table if not exists covers (
  user_id text not null,
  id text not null,             -- the article id
  jpeg text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Tokens that let a reader's agent (Grok Bot, Claude, ...) save to their library through /mcp.
-- Only a hash of each token is kept; the token itself is shown once, when it is made.
create table if not exists agent_tokens (
  id text primary key,
  user_id text not null,
  hash text not null unique,
  label text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked boolean not null default false
);

create index if not exists agent_tokens_user on agent_tokens (user_id);

-- Knowledge-graph entities extracted from one article by the reader's AI
-- provider (name + a coarse type). One row per (article, entity); a name may
-- appear on many articles — the co-occurrence is the graph edge.
create table if not exists entities (
  user_id text not null,
  article_id text not null,
  name text not null,
  type text not null default 'concept',
  created_at timestamptz not null default now(),
  primary key (user_id, article_id, name)
);

create index if not exists entities_user on entities (user_id);
create index if not exists entities_name on entities (user_id, name);

-- Cached duplicate-group verdicts. Keyed on the group's composition hash
-- (sorted member hashes + judge prompt version): an unchanged group never
-- re-judges; any member change or prompt edit invalidates it naturally.
create table if not exists dup_verdicts (
  user_id text not null,
  group_hash text not null,
  verdict text not null,
  reason text not null default '',
  prompt_version text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, group_hash)
);

alter table dup_verdicts add column if not exists keep_ids text;

-- Duplicate candidate groups the reader reviewed and chose to keep ("different
-- angles, keep all", or the surviving kept subset after removing redundant copies).
-- Keyed by sorted article_ids joined with ',', so a newly arriving duplicate forms
-- a new member_key and surfaces naturally.
create table if not exists dup_dismissals (
  user_id text not null,
  member_key text not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  primary key (user_id, member_key)
);

-- Entity canonicalization: `name` stores the normalized key (lowercase latin,
-- CJK kept as-is, punctuation stripped) so the same real thing merges; `display`
-- keeps the first-seen original form for the graph label; `aliases` (JSON array
-- from the extractor) is seed data for a future alias-resolution pass.
alter table entities add column if not exists display text;
alter table entities add column if not exists aliases text;

-- Semantic index: one embedding per article (title + opening text), from the
-- reader's own OpenAI-compatible /embeddings endpoint. 1024 dims — the default
-- of Bailian's text-embedding-v3; other providers need a 1024-dim model
-- (or set AI_EMBED_MODEL). The corpus mean lives in embed_mean: relatedness is
-- measured on mean-centred vectors, or everything looks 0.85-similar.
create extension if not exists vector;

create table if not exists embeddings (
  user_id text not null,
  article_id text not null,
  model text not null default '',
  embedding vector(1024) not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, article_id)
);

create table if not exists embed_mean (
  user_id text primary key,
  mean vector(1024) not null,
  n int not null default 0
);

-- Accounts for Gloss readers. One row per person; the id is what every other
-- table's user_id column points at, replacing Clerk's user ids. Password
-- hashes are scrypt with a per-user salt, never the password itself.
create table if not exists users (
  id text primary key,             -- "usr_" + 16 random bytes, base64url
  email text not null unique,      -- lowercased; the login name
  name text,
  hash text not null,              -- "scrypt$N$r$p$salt$derived", base64url parts
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

-- Sessions: one row per signed-in browser. The cookie carries only the id;
-- the token is stored hashed, so a database leak does not hand over logins.
create table if not exists sessions (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  token_hash text not null unique, -- sha256 of the cookie value
  created_at timestamptz not null default now(),
  expires_at timestamptz not null, -- sliding: renewed on use, max 30 days
  user_agent text
);

create index if not exists sessions_user on sessions (user_id);
create index if not exists sessions_expiry on sessions (expires_at);

-- Password reset: one row per "forgot password" request. The email carries
-- only the raw token; the table keeps its hash, single use, 30 minutes to live.
create table if not exists password_resets (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  token_hash text not null unique, -- sha256 of the emailed token
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create index if not exists password_resets_expiry on password_resets (expires_at);

-- The reader's avatar, stored as a small data URL (128px jpeg the browser
-- resizes before upload) — self-hosted like everything else about accounts.
alter table users add column if not exists avatar text;
