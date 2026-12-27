/**
 * Postgres → Neo4j. One way, always. The graph database holds nothing that
 * Postgres does not: this script wipes a reader's subgraph and rebuilds it
 * from `articles` + `entities`, then derives the entity co-occurrence edges
 * (the one thing the old jsonb materialisation could not answer cheaply).
 *
 *   npm run graph:sync              rebuild every reader
 *   npm run graph:sync -- --user u_xxx
 *   npm run graph:check             compare Postgres and Neo4j, change nothing
 *   npm run graph:sync -- --derive  only recompute CO_OCCURS edges
 *
 * Idempotent: run it as often as you like. If it fails halfway the mirror is
 * marked stale (no GraphMeta), so the app quietly falls back to Postgres.
 */

import postgres from "postgres";
import { driver, auth, int } from "neo4j-driver";

const PG = process.env.DATABASE_URL;
const URI = process.env.NEO4J_URI;
const USER = process.env.NEO4J_USER || "neo4j";
const PASS = process.env.NEO4J_PASSWORD || "";
const DB = process.env.NEO4J_DATABASE || "neo4j";

if (!PG) {
  console.error("DATABASE_URL is not set. Put it in .env.local.");
  process.exit(1);
}
if (!URI) {
  console.error("NEO4J_URI is not set. Put it in .env.local (see .env.example).");
  process.exit(1);
}

const argv = process.argv.slice(2);
const CHECK = argv.includes("--check");
const DERIVE_ONLY = argv.includes("--derive");
const ONLY_USER = argv[argv.indexOf("--user") + 1] && argv.includes("--user") ? argv[argv.indexOf("--user") + 1] : null;

const sql = postgres(PG, { prepare: false, max: 2 });
const neo = driver(URI, auth.basic(USER, PASS), { maxConnectionPoolSize: 4 });

/** The exact string app/api/graph/route.ts computes; a mismatch means "rebuild needed". */
async function fingerprint(userId) {
  const [a] = await sql`select count(*)::int as n, coalesce(max(updated_at)::text, '') as mu from articles where user_id = ${userId} and deleted = false`;
  const [e] = await sql`select count(*)::int as n, coalesce(max(created_at)::text, '') as mu from entities where user_id = ${userId}`;
  return `${userId}:${a.n}:${a.mu}:${e.n}:${e.mu}`;
}

async function run(cypher, params = {}) {
  const session = neo.session({ database: DB });
  try {
    const r = await session.run(cypher, params);
    return r.records.map((x) => x.toObject());
  } finally {
    await session.close();
  }
}

async function ensureSchema() {
  const stmts = [
    "create constraint article_key if not exists for (n:Article) require (n.user_id, n.id) is node unique",
    "create constraint author_key if not exists for (n:Author) require (n.user_id, n.name) is node unique",
    "create constraint entity_key if not exists for (n:Entity) require (n.user_id, n.name) is node unique",
    "create constraint meta_key if not exists for (n:GraphMeta) require (n.user_id) is node unique",
    "create index entity_count if not exists for (n:Entity) on (n.count)",
  ];
  for (const s of stmts) await run(s);
}

/** Everything the app needs, straight out of the two source tables. */
async function readSource(userId) {
  const articles = await sql`
    select a.article_id as id,
           coalesce(a.data->>'title', '') as title,
           coalesce(a.data->>'topic', 'unsorted') as topic,
           coalesce(a.data->>'author', '') as author,
           coalesce(a.data->>'sourceUrl', '') as url,
           coalesce(a.data->>'addedAt', '') as added
    from articles a
    where a.user_id = ${userId} and a.deleted = false`;

  const quotes = await sql`
    select distinct a.article_id as s, t.article_id as t
    from articles a
    cross join lateral jsonb_array_elements(a.doc->'blocks') b
    join articles t on t.user_id = a.user_id and t.deleted = false
      and t.data->>'sourceUrl' = b->>'quoteUrl'
    where a.user_id = ${userId} and a.deleted = false and a.article_id <> t.article_id`;

  const entities = await sql`
    select e.name, max(e.display) as display, count(distinct e.article_id)::int as n,
           (array_agg(e.type order by e.type))[1] as type
    from entities e
    where e.user_id = ${userId}
    group by e.name`;

  const mentions = await sql`
    select distinct e.name, e.article_id as article from entities e where e.user_id = ${userId}`;

  return { articles, quotes, entities, mentions };
}

async function wipe(userId) {
  await run("match (n) where n.user_id = $userId detach delete n", { userId });
}

async function load(userId, src) {
  const u = userId;

  await run(
    `unwind $rows as r
     merge (a:Article {user_id: $u, id: r.id})
     set a.title = r.title, a.topic = r.topic, a.source_url = r.url, a.added_at = r.added`,
    { u, rows: src.articles }
  );

  await run(
    `unwind $rows as r
     with r where r.author <> ''
     merge (au:Author {user_id: $u, name: r.author})
     with au, r
     match (a:Article {user_id: $u, id: r.id})
     merge (a)-[:BY]->(au)`,
    { u, rows: src.articles }
  );

  await run(
    `unwind $rows as r
     merge (e:Entity {user_id: $u, name: r.name})
     set e.display = coalesce(r.display, r.name), e.type = r.type, e.count = r.n`,
    { u, rows: src.entities }
  );

  await run(
    `unwind $rows as r
     match (e:Entity {user_id: $u, name: r.name}), (a:Article {user_id: $u, id: r.article})
     merge (e)-[:MENTIONED_IN]->(a)`,
    { u, rows: src.mentions }
  );

  if (src.quotes.length) {
    await run(
      `unwind $rows as r
       match (a:Article {user_id: $u, id: r.s}), (b:Article {user_id: $u, id: r.t})
       merge (a)-[:QUOTES]->(b)`,
      { u, rows: src.quotes }
    );
  }
}

/**
 * Entities that keep turning up in the same text are related, and that
 * relation is what a reader actually wants to browse. Computed here rather
 * than in the app because it is a self-join over the mention edges.
 */
async function derive(userId) {
  const started = Date.now();
  await run(
    `match (e:Entity {user_id: $u})-[:MENTIONED_IN]->(a:Article {user_id: $u})<-[:MENTIONED_IN]-(e2:Entity {user_id: $u})
     where e.name < e2.name
     with e, e2, count(distinct a) as w
     where w >= 2
     merge (e)-[c:CO_OCCURS]-(e2)
     set c.w = w`,
    { u: userId }
  );
  const [n] = await run("match (:Entity {user_id: $u})-[c:CO_OCCURS]-() return count(distinct c) as n", { u: userId });
  return { pairs: n.n, ms: Date.now() - started };
}

async function markMeta(userId, extracted, total) {
  const fp = await fingerprint(userId);
  await run(
    `merge (m:GraphMeta {user_id: $u})
     set m.fp = $fp, m.extracted = $extracted, m.total = $total, m.synced_at = datetime()`,
    { u: userId, fp, extracted: int(extracted), total: int(total) }
  );
  return fp;
}

/** Postgres side of the comparison, in the same units the mirror uses. */
async function pgCounts(userId) {
  const [a] = await sql`select count(*)::int n from articles where user_id = ${userId} and deleted = false`;
  const [au] = await sql`select count(distinct data->>'author')::int n from articles where user_id = ${userId} and deleted = false and coalesce(data->>'author','') <> ''`;
  const [e] = await sql`select count(distinct name)::int n from entities where user_id = ${userId}`;
  const [m] = await sql`select count(*)::int n from entities where user_id = ${userId}`;
  const [q] = await sql`
    select count(*)::int n from (
      select distinct a.article_id as s, t.article_id as t
      from articles a
      cross join lateral jsonb_array_elements(a.doc->'blocks') b
      join articles t on t.user_id = a.user_id and t.deleted = false and t.data->>'sourceUrl' = b->>'quoteUrl'
      where a.user_id = ${userId} and a.deleted = false and a.article_id <> t.article_id) x`;
  const [ex] = await sql`select count(distinct article_id)::int n from entities where user_id = ${userId}`;
  return { articles: a.n, authors: au.n, entities: e.n, mentions: m.n, quotes: q.n, extracted: ex.n };
}

async function neoCounts(userId) {
  const [r] = await run(
    `call { match (n:Article {user_id: $u}) return count(n) as articles }
     call { match (n:Author {user_id: $u}) return count(n) as authors }
     call { match (n:Entity {user_id: $u}) return count(n) as entities }
     call { match (:Article {user_id: $u})-[r:QUOTES]->() return count(r) as quotes }
     call { match (:Entity {user_id: $u})-[r:MENTIONED_IN]->() return count(r) as mentions }
     call { match (:Entity {user_id: $u})-[r:CO_OCCURS]-() return count(distinct r) as cooccurs }
     return articles, authors, entities, quotes, mentions, cooccurs`,
    { u: userId }
  );
  // Driver integers are objects; the comparison below is by value.
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v?.toNumber === "function" ? v.toNumber() : v]));
}

function table(rows) {
  const head = ["layer", "postgres", "neo4j", "match"];
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(width[i])).join("  ");
  console.log(line(head));
  console.log(width.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) console.log(line(r));
}

/**
 * Structural invariants the app's three graph queries rely on — the checks
 * felidae runs in its acceptance.cypher, trimmed to what this schema can break:
 * every row below must come back 0. Anything else fails the command (exit 1),
 * whether it ran as a rebuild or as `graph:check`.
 */
const INVARIANTS = [
  ["no self-loops", "match (n {user_id: $u})-[r]->(n) return count(r) as n"],
  ["no duplicate rels", "match (a {user_id: $u})-[r]->(b {user_id: $u}) with a, b, type(r) as t, count(r) as c where c > 1 return count(c) as n"],
  ["no cross-reader rels", "match (a)-[r]->(b) where (a.user_id = $u or b.user_id = $u) and (coalesce(a.user_id, '') <> $u or coalesce(b.user_id, '') <> $u) return count(r) as n"],
  ["entity.count = mentions", "match (e:Entity {user_id: $u}) where e.count is null or e.count <> count { (e)-[:MENTIONED_IN]->(:Article {user_id: $u}) } return count(e) as n"],
  ["co-occur weight accurate", "match (e:Entity {user_id: $u})-[c:CO_OCCURS]-(e2:Entity {user_id: $u}) where e.name < e2.name with e, e2, c, count { (e)-[:MENTIONED_IN]->(:Article {user_id: $u})<-[:MENTIONED_IN]-(e2) } as actual where c.w < 2 or c.w <> actual return count(*) as n"],
  ["authors named", "match (a:Author {user_id: $u}) where coalesce(a.name, '') = '' return count(a) as n"],
  ["entities displayed", "match (e:Entity {user_id: $u}) where coalesce(e.display, '') = '' return count(e) as n"],
  ["nodes carry a known label", "match (n) where n.user_id = $u and not (n:Article or n:Author or n:Entity or n:GraphMeta) return count(n) as n"],
];

let failures = 0;
const num = (v) => (typeof v?.toNumber === "function" ? v.toNumber() : Number(v ?? 0));

async function invariants(userId) {
  const rows = [];
  for (const [name, q] of INVARIANTS) {
    const [r] = await run(q, { u: userId });
    const val = num(r.n);
    rows.push([name, val, 0, val === 0 ? "ok" : "FAIL"]);
  }
  return rows;
}

function gate(title, rows) {
  console.log(`\n${title}`);
  table(rows);
  const bad = rows.filter((r) => r[3] !== "ok");
  failures += bad.length;
  return bad.length === 0;
}

const users = ONLY_USER
  ? [{ user_id: ONLY_USER }]
  : await sql`select distinct user_id from articles where deleted = false order by 1`;

await ensureSchema();
console.log(`Postgres → Neo4j (${URI}, db ${DB}) · ${users.length} reader(s)${CHECK ? " · check only" : ""}\n`);

for (const { user_id: userId } of users) {
  if (CHECK) {
    const pg = await pgCounts(userId);
    const neoRow = await neoCounts(userId);
    const want = await fingerprint(userId);
    const [meta] = await run("match (m:GraphMeta {user_id: $u}) return m.fp as fp, m.extracted as extracted, m.total as total, m.synced_at as at", { u: userId });
    const fresh = meta && String(meta.fp) === want;
    const counts = [
      ["articles", pg.articles, neoRow.articles, pg.articles === neoRow.articles ? "ok" : "DIFF"],
      ["authors", pg.authors, neoRow.authors, pg.authors === neoRow.authors ? "ok" : "DIFF"],
      ["entities", pg.entities, neoRow.entities, pg.entities === neoRow.entities ? "ok" : "DIFF"],
      ["mentions", pg.mentions, neoRow.mentions, pg.mentions === neoRow.mentions ? "ok" : "DIFF"],
      ["quotes", pg.quotes, neoRow.quotes, pg.quotes === neoRow.quotes ? "ok" : "DIFF"],
      ["co-occurs", "-", neoRow.cooccurs, "-"],
    ];
    console.log(`reader ${userId}`);
    table(counts);
    if (counts.some((r) => r[3] === "DIFF")) failures++;
    console.log(`mirror fresh: ${fresh ? "yes" : "NO — run npm run graph:sync"}`);
    if (meta?.at) console.log(`synced at: ${meta.at}`);
    const inv = await invariants(userId);
    inv.push(["mirror fresh (fingerprint)", fresh ? 0 : 1, 0, fresh ? "ok" : "FAIL"]);
    const metaOk = meta && num(meta.extracted) === pg.extracted && num(meta.total) === pg.articles;
    inv.push(["meta extracted / total", metaOk ? 0 : 1, 0, metaOk ? "ok" : "FAIL"]);
    gate("invariants (each must be 0)", inv);
    console.log("");
    continue;
  }

  if (DERIVE_ONLY) {
    const d = await derive(userId);
    console.log(`reader ${userId}: ${d.pairs} co-occurrence pairs in ${d.ms} ms (nothing else touched)`);
    const ok = gate("invariants (each must be 0)", await invariants(userId));
    if (!ok) console.log("");
    continue;
  }

  const t0 = Date.now();
  const src = await readSource(userId);
  await wipe(userId);
  await load(userId, src);
  const d = await derive(userId);
  const [extracted] = await sql`select count(distinct article_id)::int n from entities where user_id = ${userId}`;
  const fp = await markMeta(userId, extracted.n, src.articles.length);
  const pg = await pgCounts(userId);
  const neoRow = await neoCounts(userId);

  console.log(`reader ${userId} — rebuilt in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const counts = [
    ["articles", pg.articles, neoRow.articles, pg.articles === neoRow.articles ? "ok" : "DIFF"],
    ["authors", pg.authors, neoRow.authors, pg.authors === neoRow.authors ? "ok" : "DIFF"],
    ["entities", pg.entities, neoRow.entities, pg.entities === neoRow.entities ? "ok" : "DIFF"],
    ["mentions", pg.mentions, neoRow.mentions, pg.mentions === neoRow.mentions ? "ok" : "DIFF"],
    ["quotes", pg.quotes, neoRow.quotes, pg.quotes === neoRow.quotes ? "ok" : "DIFF"],
    ["co-occurs", "-", neoRow.cooccurs, `${d.pairs} pairs`],
  ];
  table(counts);
  if (counts.some((r) => r[3] === "DIFF")) failures++;
  console.log(`fingerprint ${fp.slice(0, 40)}…`);
  const inv = await invariants(userId);
  const metaOk = extracted.n === pg.extracted && src.articles.length === pg.articles;
  inv.push(["meta extracted / total", metaOk ? 0 : 1, 0, metaOk ? "ok" : "FAIL"]);
  gate("invariants (each must be 0)", inv);
  console.log("");
}

if (failures) {
  console.error(`${failures} check(s) failed — the mirror is not in a healthy state.`);
  process.exitCode = 1;
} else {
  console.log("all checks passed.");
}

await sql.end({ timeout: 5 });
await neo.close();
