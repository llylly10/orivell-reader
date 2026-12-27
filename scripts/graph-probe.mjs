/**
 * Proves the graph index actually answers the three questions the app asks it.
 * Read-only on both sides. Run after `npm run graph:sync`:
 *
 *   npm run graph:probe              busiest reader, 4-hop paths
 *   npm run graph:probe -- --user u_xxx
 *
 * Prints: the exact node/edge counts /api/graph will serve, a hub entity, one
 * shortest path between two of its articles, and that entity's co-occurrence
 * neighbours. If this prints sensible names, the mirror is good.
 */

import postgres from "postgres";
import { driver, auth } from "neo4j-driver";

const argv = process.argv.slice(2);
const ONLY_USER = argv.includes("--user") ? argv[argv.indexOf("--user") + 1] : null;
const DEPTH = Math.min(6, Math.max(1, Number(argv.includes("--depth") ? argv[argv.indexOf("--depth") + 1] : 4) || 4));

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
const neo = driver(process.env.NEO4J_URI, auth.basic(process.env.NEO4J_USER || "neo4j", process.env.NEO4J_PASSWORD || ""));

const run = async (q, p = {}) => {
  const s = neo.session({ database: process.env.NEO4J_DATABASE || "neo4j" });
  try {
    return (await s.run(q, p)).records.map((r) => r.toObject());
  } finally {
    await s.close();
  }
};

const [reader] = ONLY_USER
  ? [{ user_id: ONLY_USER }]
  : await sql`select user_id from articles where deleted = false group by 1 order by count(*) desc limit 1`;
if (!reader) {
  console.error("No reader with articles found.");
  process.exit(1);
}
const U = reader.user_id;

// The two queries app/api/graph/route.ts runs when the mirror is fresh.
const nodes = await run(
  `match (a:Article {user_id: $u}) return 'a' as k, a.id as id, a.title as t, a.topic as s, null as n
   union all
   match (au:Author {user_id: $u}) return 'au' as k, 'au:' + au.name as id, au.name as t, null as s, null as n
   union all
   match (e:Entity {user_id: $u}) return 'e' as k, 'e:' + e.name as id, coalesce(e.display, e.name) as t, null as s, e.count as n`,
  { u: U }
);
const edges = await run(
  `match (a:Article {user_id: $u})-[:QUOTES]->(b:Article {user_id: $u}) return a.id as s, b.id as t, 'quote' as k
   union all
   match (a:Article {user_id: $u})-[:BY]->(au:Author {user_id: $u}) return a.id as s, 'au:' + au.name as t, 'author' as k
   union all
   match (e:Entity {user_id: $u})-[:MENTIONED_IN]->(a:Article {user_id: $u}) return 'e:' + e.name as s, a.id as t, 'entity' as k`,
  { u: U }
);
const tally = (rows) => rows.reduce((m, r) => ((m[r.k] = (m[r.k] ?? 0) + 1), m), {});

console.log(`reader ${U}`);
console.log(`  /api/graph nodes  ${nodes.length}  ${JSON.stringify(tally(nodes))}`);
console.log(`  /api/graph edges  ${edges.length}  ${JSON.stringify(tally(edges))}`);

const [hub] = await run(
  `match (e:Entity {user_id: $u})-[:MENTIONED_IN]->(a:Article {user_id: $u})
   with e, collect(a.id) as arts where size(arts) > 3
   return e.name as name, coalesce(e.display, e.name) as label, arts order by size(arts) desc limit 1`,
  { u: U }
);
if (!hub) {
  console.log("\nNo entity appears in more than three texts yet — extract entities first.");
  await sql.end();
  await neo.close();
  process.exit(0);
}
console.log(`\nhub entity: ${hub.label} — mentioned in ${hub.arts.length} texts`);

const [from, to] = hub.arts;
const path = await run(
  `match (a:Article {user_id: $u, id: $from}), (b:Article {user_id: $u, id: $to})
   match p = shortestPath((a)-[*..${DEPTH}]-(b))
   return length(p) as len,
          [n in nodes(p) | {
             k: case labels(n)[0] when 'Article' then 'a' when 'Author' then 'au' else 'e' end,
             t: coalesce(n.title, n.display, n.name)
           }] as nodes,
          [r in relationships(p) | type(r)] as rels`,
  { u: U, from, to }
);
console.log(`  /api/graph/paths  two of them, max ${DEPTH} hops: ${path.length ? `${path[0].len} hops via ${path[0].rels.join(" → ")}` : "no path"}`);
if (path.length) for (const n of path[0].nodes) console.log(`    ${n.k.padEnd(2)} ${String(n.t).slice(0, 60)}`);

const related = await run(
  `match (e:Entity {user_id: $u, name: $name})-[c:CO_OCCURS]-(o:Entity {user_id: $u})
   return coalesce(o.display, o.name) as label, c.w as w, o.count as count
   order by w desc, count desc limit 8`,
  { u: U, name: hub.name }
);
console.log(`  /api/graph/related  ${hub.label}: ${related.length} co-occurring entities`);
for (const r of related) console.log(`    ${String(r.label).slice(0, 40).padEnd(42)} shared texts ${r.w}  total ${r.count}`);

await sql.end({ timeout: 5 });
await neo.close();
