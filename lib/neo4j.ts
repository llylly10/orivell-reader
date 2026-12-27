/**
 * Neo4j, kept strictly as a *derived* index. Postgres remains the source of
 * truth: every node and edge in the graph database is rebuilt from it by
 * `scripts/graph-sync.js`, and nothing is ever written here that did not come
 * from there. That is what makes the whole thing disposable — delete the
 * database, re-run the sync, and you are back.
 *
 * Server-side only. When NEO4J_URI is unset every caller gets `null` and
 * falls back to the Postgres materialisation in `app/api/graph/route.ts`.
 */

import { driver as createDriver, auth, isInt, type Driver } from "neo4j-driver";

let client: Driver | null = null;
/** After a connection failure, stop retrying for a while so a dead index costs one timeout, not one per request. */
let downUntil = 0;
const DOWN_MS = 30_000;

export const hasGraphDb = () => Boolean(process.env.NEO4J_URI);

export function graphDriver(): Driver | null {
  if (!hasGraphDb()) return null;
  if (Date.now() < downUntil) return null;
  if (!client) {
    client = createDriver(String(process.env.NEO4J_URI), auth.basic(String(process.env.NEO4J_USER || "neo4j"), String(process.env.NEO4J_PASSWORD || "")));
  }
  return client;
}

const DATABASE = () => process.env.NEO4J_DATABASE || "neo4j";

/**
 * Driver integers come back as objects ({low, high}) and would serialize as
 * such; counts and weights are small, so flatten them here rather than at
 * every call site.
 */
function plain(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (isInt(value)) return (value as { toNumber: () => number }).toNumber();
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = plain(v);
    return out;
  }
  return value;
}

/** Run one read query. `null` means the index is unavailable — never throw at the caller. */
export async function readGraph<T>(cypher: string, params: Record<string, unknown> = {}): Promise<T[] | null> {
  const driver = graphDriver();
  if (!driver) return null;
  const session = driver.session({ database: DATABASE() });
  try {
    const result = await session.run(cypher, params);
    return result.records.map((r) => plain(r.toObject()) as T);
  } catch {
    downUntil = Date.now() + DOWN_MS;
    return null;
  } finally {
    await session.close().catch(() => {});
  }
}

/** True when the mirror for this reader was synced from the exact Postgres state we are looking at. */
export async function mirrorIsFresh(userId: string, fingerprint: string): Promise<boolean> {
  const rows = await readGraph<{ fp: string }>("match (m:GraphMeta {user_id: $userId}) return m.fp as fp", { userId });
  return Boolean(rows?.length && String(rows[0].fp) === fingerprint);
}

/** What the mirror knows about itself: when it was built, and how much it holds. */
export async function mirrorMeta(userId: string): Promise<{ fp: string; extracted: number; total: number; syncedAt: string } | null> {
  const rows = await readGraph<{ fp: string; extracted: number; total: number; syncedAt: string }>(
    "match (m:GraphMeta {user_id: $userId}) return m.fp as fp, m.extracted as extracted, m.total as total, coalesce(toString(m.synced_at), '') as syncedAt",
    { userId }
  );
  return rows?.length ? rows[0] : null;
}
