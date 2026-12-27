import { currentUser } from "@/lib/session";
import { hasGraphDb, readGraph } from "@/lib/neo4j";

export const runtime = "nodejs";

/**
 * 一个实体的「相关实体」：在至少两篇文章里同时出现的那些。
 *
 * 共现边是同步脚本用 Cypher 算好写进图里的（CO_OCCURS，带权重 w），这里
 * 只是取一度邻居。Postgres 里同一件事要 group by 自连接，随实体数量平方
 * 增长；这也是把图搬进 Neo4j 的实际收益之一。
 */
export async function GET(req: Request) {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (!hasGraphDb()) return Response.json({ ok: false, reason: "graph index not configured" }, { status: 501 });

  const url = new URL(req.url);
  const name = url.searchParams.get("name") ?? "";
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  if (!name) return Response.json({ error: "name is required." }, { status: 400 });

  const rows = await readGraph<{ name: string; label: string; w: number; count: number }>(
    `match (e:Entity {user_id: $u, name: $name})-[c:CO_OCCURS]-(o:Entity {user_id: $u})
     return o.name as name, coalesce(o.display, o.name) as label, c.w as w, o.count as count
     order by w desc, count desc
     limit ${limit}`,
    { u: userId, name }
  );
  if (!rows) return Response.json({ ok: false, reason: "graph index unreachable" }, { status: 503 });
  return Response.json({ ok: true, name, related: rows });
}
