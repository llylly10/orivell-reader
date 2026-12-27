import { currentUser } from "@/lib/session";
import { db } from "@/lib/db";
import { undash } from "@/lib/article";
import {
  buildDuplicateReport,
  DUP_PROMPT_VERSION,
  type RawDupInput,
} from "@/lib/duplicates";

export const runtime = "nodejs";
export const maxDuration = 120;

let schemaReady = false;
async function ensureDupSchema() {
  if (schemaReady) return;
  await db().query(`
    create table if not exists dup_dismissals (
      user_id text not null,
      member_key text not null,
      note text not null default '',
      created_at timestamptz not null default now(),
      primary key (user_id, member_key)
    )
  `);
  await db().query(`alter table dup_verdicts add column if not exists keep_ids text`);
  schemaReady = true;
}

export type CachedVerdict = {
  verdict: string;
  reason: string;
  keepIds?: string[];
};

export type RemovedItem = {
  id: string;
  title: string;
  author: string;
  url: string;
  removedAt: string;
};

/**
 * 扫描书架重复与同题多视角候选组：
 * - content：同链接 / 剥离推文元数据后正文一致 / 同标题 / 正文高相似
 * - media_quote：引用同一原推（原推+转评或多人转评） / 共享同一配图或视频
 * - resource：提到同一 GitHub 仓库或同一外部链接（最常包含不同角度）
 * - shortItems：无正文或极短帖
 * - dismissedGroups：用户标记为「不同角度，全部保留」的已审组
 * - recentlyRemoved：最近下架且保留正文的条目，支持随时一键恢复
 */
export async function GET() {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in to scan." }, { status: 401 });

  await ensureDupSchema();

  const [rows, hlRows, glRows, progRows, disRows, verRows, remRows] = await Promise.all([
    db()`
      select a.article_id as id,
             a.data->>'sourceUrl' as url,
             a.data->>'title' as title,
             a.data->>'author' as author,
             a.data->>'source' as source,
             a.data->>'topic' as topic,
             (a.data->>'addedAt')::bigint as added,
             (a.data->>'words')::int as words,
             coalesce(txt.body, '') as raw_text,
             coalesce(med.srcs, '{}') as media_srcs,
             coalesce(med.quotes, '{}') as quote_urls,
             coalesce(lnk.hrefs, '{}') as hrefs
      from articles a
      left join lateral (
        select left(string_agg(bt.line, E'\n\n' order by bt.ord), 3200) as body
        from (
          select bb.ord,
                 string_agg(coalesce(r.val->>'text', ''), '' order by r.rord) as line
          from jsonb_array_elements(coalesce(a.doc->'blocks', '[]'::jsonb)) with ordinality as bb(val, ord)
          cross join lateral jsonb_array_elements(coalesce(bb.val->'runs', '[]'::jsonb)) with ordinality as r(val, rord)
          where coalesce(bb.val->>'type', '') <> 'figure'
          group by bb.ord
        ) bt
      ) txt on true
      left join lateral (
        select array_agg(bb->>'src') filter (where bb->>'src' is not null) as srcs,
               array_agg(bb->>'quoteUrl') filter (where bb->>'quoteUrl' is not null) as quotes
        from jsonb_array_elements(coalesce(a.doc->'blocks', '[]'::jsonb)) bb
      ) med on true
      left join lateral (
        select array_agg(distinct r->>'href') filter (where r->>'href' is not null) as hrefs
        from jsonb_array_elements(coalesce(a.doc->'blocks', '[]'::jsonb)) bb,
             jsonb_array_elements(coalesce(bb->'runs', '[]'::jsonb)) r
      ) lnk on true
      where a.user_id = ${userId} and a.deleted = false
      order by added desc nulls last`,
    db()`
      select article_id as id, count(*)::int as n
      from highlights
      where user_id = ${userId} and not deleted
      group by article_id`,
    db()`
      select article_id as id, count(*)::int as n
      from glosses
      where user_id = ${userId} and not deleted
      group by article_id`,
    db()`
      select id, (data->>'pct')::float as pct
      from progress
      where user_id = ${userId} and not deleted`,
    db()`
      select member_key
      from dup_dismissals
      where user_id = ${userId}`,
    db()`
      select group_hash, verdict, reason, keep_ids
      from dup_verdicts
      where user_id = ${userId} and prompt_version = ${DUP_PROMPT_VERSION}`,
    db()`
      select article_id as id,
             data->>'title' as title,
             data->>'author' as author,
             data->>'sourceUrl' as url,
             updated_at
      from articles
      where user_id = ${userId} and deleted = true and doc is not null
      order by updated_at desc
      limit 80`,
  ]);

  const hlMap = new Map<string, number>(hlRows.map((r) => [String(r.id), Number(r.n ?? 0)]));
  const glMap = new Map<string, number>(glRows.map((r) => [String(r.id), Number(r.n ?? 0)]));
  const progMap = new Map<string, number>(progRows.map((r) => [String(r.id), Number(r.pct ?? 0)]));
  const dismissedKeys = new Set<string>(disRows.map((r) => String(r.member_key)));

  const inputs: RawDupInput[] = rows.map((r) => {
    const id = String(r.id);
    return {
      id,
      url: String(r.url ?? ""),
      title: String(r.title ?? ""),
      author: String(r.author ?? ""),
      source: String(r.source ?? ""),
      topic: String(r.topic ?? ""),
      addedAt: Number(r.added ?? 0),
      words: Number(r.words ?? 0),
      rawText: String(r.raw_text ?? ""),
      mediaSrcs: Array.isArray(r.media_srcs) ? (r.media_srcs as string[]) : [],
      quoteUrls: Array.isArray(r.quote_urls) ? (r.quote_urls as string[]) : [],
      hrefs: Array.isArray(r.hrefs) ? (r.hrefs as string[]) : [],
      highlights: hlMap.get(id) ?? 0,
      glosses: glMap.get(id) ?? 0,
      pct: progMap.get(id) ?? 0,
    };
  });

  const report = buildDuplicateReport(inputs, dismissedKeys);

  const cachedVerdicts: Record<string, CachedVerdict> = {};
  for (const r of verRows) {
    let keepIds: string[] | undefined;
    if (r.keep_ids) {
      try {
        const parsed = JSON.parse(String(r.keep_ids));
        if (Array.isArray(parsed)) keepIds = parsed.map(String);
      } catch {}
    }
    cachedVerdicts[String(r.group_hash)] = {
      verdict: String(r.verdict ?? ""),
      reason: undash(String(r.reason ?? "")),
      ...(keepIds ? { keepIds } : {}),
    };
  }

  const recentlyRemoved: RemovedItem[] = remRows.map((r) => ({
    id: String(r.id),
    title: undash(String(r.title || "（无标题）")),
    author: undash(String(r.author || "")),
    url: String(r.url || ""),
    removedAt: new Date(r.updated_at as string | Date).toISOString(),
  }));

  return Response.json({
    ok: true,
    ...report,
    cachedVerdicts,
    recentlyRemoved,
  });
}

/**
 * 执行用户的去重决策：
 * - resolve（默认）：保留 keep（支持多篇！），下架 drop（软删除墓碑，保留 doc 以供撤销恢复）；
 *   若保留了 ≥2 篇（同题不同角度），同时把保留集写入 dup_dismissals 避免下次重复弹出。
 * - dismiss：「不同角度，全部保留」——整组记入 dup_dismissals，下次扫描不再打扰。
 * - undismiss：把已保留组移回待审列表。
 * - restore：把误删/最近下架的文章一键恢复上架。
 */
export async function POST(req: Request) {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });

  await ensureDupSchema();

  let body: {
    action?: "resolve" | "dismiss" | "undismiss" | "restore";
    keep?: string | string[];
    drop?: string[];
    ids?: string[];
    memberKey?: string;
    note?: string;
    allowDropAll?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const action = body.action ?? "resolve";

  if (action === "dismiss") {
    const key =
      body.memberKey?.trim() ||
      [...new Set((body.ids ?? []).map(String).filter(Boolean))].sort().join(",");
    if (!key || !key.includes(",")) {
      return Response.json({ error: "At least two items are required to dismiss a group." }, { status: 400 });
    }
    const note = undash(String(body.note ?? "")).slice(0, 200);
    await db()`
      insert into dup_dismissals (user_id, member_key, note)
      values (${userId}, ${key}, ${note})
      on conflict (user_id, member_key) do update set note = excluded.note, created_at = now()`;
    return Response.json({ ok: true, memberKey: key });
  }

  if (action === "undismiss") {
    const key = String(body.memberKey ?? "").trim();
    if (!key) return Response.json({ error: "memberKey is required." }, { status: 400 });
    await db()`
      delete from dup_dismissals
      where user_id = ${userId} and member_key = ${key}`;
    return Response.json({ ok: true, memberKey: key });
  }

  if (action === "restore") {
    const ids = [...new Set((body.ids ?? []).map(String).filter(Boolean))];
    if (!ids.length) return Response.json({ error: "ids are required." }, { status: 400 });
    const r = await db()`
      update articles set deleted = false, updated_at = now()
      where user_id = ${userId} and article_id = any(${ids}) and deleted = true
      returning article_id`;
    return Response.json({ ok: true, restored: r.map((x) => String(x.article_id)) });
  }

  // action === "resolve" (supports single keep string for legacy callers OR string[] for multi-keep)
  const rawKeep = Array.isArray(body.keep) ? body.keep : body.keep ? [body.keep] : [];
  const keepIds = [...new Set(rawKeep.map(String).filter(Boolean))];
  const keepSet = new Set(keepIds);
  const dropIds = [...new Set((body.drop ?? []).map(String).filter((d) => d && !keepSet.has(d)))];

  if (!body.allowDropAll && !keepIds.length) {
    return Response.json({ error: "Select at least one item to keep." }, { status: 400 });
  }
  if (!dropIds.length && keepIds.length < 2) {
    return Response.json({ error: "Nothing to remove or dismiss." }, { status: 400 });
  }

  if (keepIds.length > 0) {
    const owned = await db()`
      select count(*)::int as n from articles
      where user_id = ${userId} and article_id = any(${keepIds}) and deleted = false`;
    if (!owned[0]?.n) {
      return Response.json({ error: "Keep target not found." }, { status: 404 });
    }
  }

  let dropped: string[] = [];
  if (dropIds.length > 0) {
    const r = await db()`
      update articles set deleted = true, updated_at = now()
      where user_id = ${userId} and article_id = any(${dropIds}) and deleted = false
      returning article_id`;
    dropped = r.map((x) => String(x.article_id));
  }

  // When the reader chose to keep 2+ items from the group ("different angles"),
  // remember the surviving subset so it does not immediately re-appear on the next scan.
  let dismissedKey: string | null = null;
  if (keepIds.length >= 2) {
    dismissedKey = [...keepIds].sort().join(",");
    await db()`
      insert into dup_dismissals (user_id, member_key, note)
      values (${userId}, ${dismissedKey}, 'kept-multiple')
      on conflict (user_id, member_key) do update set created_at = now()`;
  }

  return Response.json({ ok: true, dropped: dropped.length, droppedIds: dropped, dismissedKey });
}
