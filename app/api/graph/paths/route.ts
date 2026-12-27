import { currentUser } from "@/lib/session";
import { hasGraphDb, readGraph } from "@/lib/neo4j";

export const runtime = "nodejs";

/**
 * 两个节点之间最短的一条关联路径。
 *
 * 这是 Neo4j 唯一真正不可替代的地方：变长遍历。Postgres 里同一条路径要在
 * 应用层反复做邻接 join，而这里是一句 shortestPath。节点 id 与图谱页面一致
 * （文章 = 原始 id，作者 = `au:名字`，实体 = `e:名字`），标签只从白名单里挑，
 * 深度上限写死，不接受任意 Cypher。
 */

const MAX_DEPTH = 6;

type PathNode = { k: "a" | "au" | "e"; id: string; t: string };

const nodeClause = (alias: "a" | "b", id: string, param: "from" | "to") =>
  id.startsWith("e:")
    ? `(${alias}:Entity {user_id: $u, name: $${param}})`
    : id.startsWith("au:")
      ? `(${alias}:Author {user_id: $u, name: $${param}})`
      : `(${alias}:Article {user_id: $u, id: $${param}})`;

const strip = (id: string) => (id.startsWith("e:") || id.startsWith("au:") ? id.slice(id.indexOf(":") + 1) : id);

export async function GET(req: Request) {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (!hasGraphDb()) return Response.json({ ok: false, reason: "graph index not configured" }, { status: 501 });

  const url = new URL(req.url);
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const depth = Math.min(MAX_DEPTH, Math.max(1, Number(url.searchParams.get("depth")) || 4));
  if (!from || !to) return Response.json({ error: "from and to are required." }, { status: 400 });
  if (from === to) return Response.json({ ok: true, length: 0, nodes: [], rels: [] });

  const rows = await readGraph<{ len: number; nodes: PathNode[]; rels: string[] }>(
    `match ${nodeClause("a", from, "from")}, ${nodeClause("b", to, "to")}
     match p = shortestPath((a)-[*..${depth}]-(b))
     return length(p) as len,
            [n in nodes(p) | {
               k: case labels(n)[0] when 'Article' then 'a' when 'Author' then 'au' else 'e' end,
               id: case labels(n)[0] when 'Article' then n.id when 'Author' then 'au:' + n.name else 'e:' + n.name end,
               t: coalesce(n.title, n.display, n.name)
             }] as nodes,
            [r in relationships(p) | type(r)] as rels`,
    { u: userId, from: strip(from), to: strip(to) }
  );
  if (!rows) return Response.json({ ok: false, reason: "graph index unreachable" }, { status: 503 });
  if (!rows.length) return Response.json({ ok: true, length: null, nodes: [], rels: [], hint: `no path within ${depth} hops` });
  return Response.json({ ok: true, ...rows[0] });
}
