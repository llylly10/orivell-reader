import { currentUser } from "@/lib/session";
import { db } from "@/lib/db";
import { mirrorIsFresh, mirrorMeta, readGraph } from "@/lib/neo4j";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * 关系图谱的物化：一次返回全部节点与边。
 *
 * 两个引擎，同一份形状：
 * - Neo4j（首选）：`scripts/graph-sync.mjs` 把 articles/entities 镜像进去后，
 *   这里只是三条 match，不再扫 jsonb。镜像是否跟得上 Postgres，由 GraphMeta
 *   里的指纹判断——指纹不一致就当它不存在，绝不端出旧图。
 * - Postgres（兜底）：没有 NEO4J_URI、镜像没同步、或 Neo4j 连不上时，实时
 *   展开 jsonb 现算。结果完全一致，只是冷启动更贵。
 *
 * 结果按「文章指纹 + 实体指纹」缓存：数据没变的重复访问直接命中。
 * 节点：a = 文章，au = 作者，e = 实体
 * 边：quote = 库内引用，author = 作者写了该篇，entity = 实体出现在文章里
 */

type Node = { id: string; k: "a" | "au" | "e"; t: string; s?: string; n?: number };
type Edge = { s: string; t: string; k: "quote" | "author" | "entity" };
type Payload = { ok: true; engine: "neo4j" | "postgres"; nodes: Node[]; edges: Edge[]; progress: { extracted: number; total: number } };
type Cached = { fp: string; payload: Payload };
const cache = new Map<string, Cached>();

async function fingerprint(userId: string): Promise<string> {
  const a = await db()`select count(*)::int as n, coalesce(max(updated_at)::text, '') as mu from articles where user_id = ${userId} and deleted = false`;
  const e = await db()`select count(*)::int as n, coalesce(max(created_at)::text, '') as mu from entities where user_id = ${userId}`;
  return `${userId}:${a[0].n}:${a[0].mu}:${e[0].n}:${e[0].mu}`;
}

/** The same graph, out of the mirror. Null when the mirror is behind or unreachable. */
async function fromNeo4j(userId: string, fp: string): Promise<Payload | null> {
  if (!(await mirrorIsFresh(userId, fp))) return null;

  const nodes = await readGraph<{ k: Node["k"]; id: string; t: string; s: string | null; n: number | null }>(
    `match (a:Article {user_id: $u}) return 'a' as k, a.id as id, a.title as t, a.topic as s, null as n
     union all
     match (au:Author {user_id: $u}) return 'au' as k, 'au:' + au.name as id, au.name as t, null as s, null as n
     union all
     match (e:Entity {user_id: $u}) return 'e' as k, 'e:' + e.name as id, coalesce(e.display, e.name) as t, null as s, e.count as n`,
    { u: userId }
  );
  const edges = await readGraph<Edge>(
    `match (a:Article {user_id: $u})-[:QUOTES]->(b:Article {user_id: $u}) return a.id as s, b.id as t, 'quote' as k
     union all
     match (a:Article {user_id: $u})-[:BY]->(au:Author {user_id: $u}) return a.id as s, 'au:' + au.name as t, 'author' as k
     union all
     match (e:Entity {user_id: $u})-[:MENTIONED_IN]->(a:Article {user_id: $u}) return 'e:' + e.name as s, a.id as t, 'entity' as k`,
    { u: userId }
  );
  const meta = await mirrorMeta(userId);
  if (!nodes || !edges || !meta) return null;

  return {
    ok: true,
    engine: "neo4j",
    nodes: nodes.map((n) => ({ id: String(n.id), k: n.k, t: String(n.t ?? ""), ...(n.s ? { s: String(n.s) } : {}), ...(n.n != null ? { n: Number(n.n) } : {}) })),
    edges: edges.map((e) => ({ s: String(e.s), t: String(e.t), k: e.k })),
    progress: { extracted: Number(meta.extracted), total: Number(meta.total) },
  };
}

async function fromPostgres(userId: string): Promise<Payload> {
  const articles = await db()`
    select a.article_id as id, a.data->>'title' as t, a.data->>'topic' as topic, a.data->>'author' as au
    from articles a
    where a.user_id = ${userId} and a.deleted = false
    order by a.data->>'addedAt' desc nulls last`;

  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const authorNode = (name: string) => `au:${name}`;

  for (const r of articles) {
    nodes.push({ id: String(r.id), k: "a", t: String(r.t ?? ""), s: String(r.topic ?? "unsorted") });
    const au = String(r.au ?? "").trim();
    if (au) {
      nodes.push({ id: authorNode(au), k: "au", t: au });
      edges.push({ s: String(r.id), t: authorNode(au), k: "author" });
    }
  }

  const quotes = await db()`
    select distinct a.article_id as src, t.article_id as dst
    from articles a
    cross join lateral jsonb_array_elements(a.doc->'blocks') b
    join articles t on t.user_id = a.user_id and t.deleted = false
      and t.data->>'sourceUrl' = b->>'quoteUrl'
    where a.user_id = ${userId} and a.deleted = false`;
  for (const r of quotes) edges.push({ s: String(r.src), t: String(r.dst), k: "quote" });

  const ents = await db()`
    select e.name, coalesce(max(e.display), e.name) as label, count(distinct e.article_id)::int as n,
           array_agg(distinct e.article_id) as arts
    from entities e
    where e.user_id = ${userId}
    group by e.name
    order by n desc`;
  for (const e of ents) {
    const eid = `e:${e.name}`;
    nodes.push({ id: eid, k: "e", t: String(e.label), n: Number(e.n) });
    for (const a of (e.arts as string[] | undefined) ?? []) edges.push({ s: eid, t: String(a), k: "entity" });
  }

  const extracted = await db()`
    select count(distinct article_id)::int n from entities where user_id = ${userId}`;
  const total = await db()`
    select count(*)::int n from articles where user_id = ${userId} and deleted = false`;

  return {
    ok: true,
    engine: "postgres",
    nodes,
    edges,
    progress: { extracted: Number(extracted[0].n), total: Number(total[0].n) },
  };
}

export async function GET() {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });

  const fp = await fingerprint(userId);
  const hit = cache.get(fp);
  if (hit) return Response.json(hit.payload);
  if (cache.size > 8) cache.clear();

  const payload = (await fromNeo4j(userId, fp)) ?? (await fromPostgres(userId));
  cache.set(fp, { fp, payload });
  return Response.json(payload);
}
