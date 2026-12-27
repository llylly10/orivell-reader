import { currentUser } from "@/lib/session";
import { db } from "@/lib/db";
import { undash } from "@/lib/article";
import { completeJSON } from "@/lib/together";
import { computeDupGroupHash, DUP_PROMPT_VERSION } from "@/lib/duplicates";

export const runtime = "nodejs";
export const maxDuration = 120;

type GroupItemIn = {
  id: string;
  title: string;
  opening: string;
  author?: string;
  words?: number;
  imageCount?: number;
  role?: string;
};

type GroupIn = {
  kind?: string;
  overlap?: string;
  items: GroupItemIn[];
};

const TASK = `你是个人书架的去重与多视角鉴别助手。判断一组收藏内容属于「纯重复」还是「不同角度」，并给出保留建议。

分类标准：
- "duplicate"：内容实质重复（逐字搬运、微调表情或标题、多语种翻译同一份清单、或没有独立信息增量的水转发）。此时 keep 只填最完整、最值得保留的 1 篇序号（优先保留原推、信息更全或中文更易读的那篇）。
- "variant"：同一话题/项目/原推的「不同角度」（例如一篇是原发布帖，另一篇补充了深度测评、实操经验或反面观点，各有独立价值）。此时 keep 填入所有具有独立价值、值得同时保留的序号（例如 [1, 2]；若第 3 篇只是纯水转发，则排除 3）。
- "unrelated"：只是局部标题或外链巧合，实际讨论的是不同内容。此时 keep 填入全部序号。

返回严格 JSON（不要任何额外文字）：
{"verdict":"duplicate|variant|unrelated","keep":[1],"reason":"一句话中文说明：哪部分重合、各自差异在哪、为何建议保留这些"}`;

let colReady = false;
async function ensureVerdictCol() {
  if (colReady) return;
  await db().query(`alter table dup_verdicts add column if not exists keep_ids text`);
  colReady = true;
}

/**
 * 重复候选的 LLM 判定：每组一次调用，用读者浏览器里的三件套（地址/密钥/模型名）。
 * 判定按组组合哈希缓存 - 成员没变的组直接复用，不重复花模型额度。
 * 判定只作为勾选建议，保留或删除始终由读者自己确认。
 */
export async function POST(req: Request) {
  const me = await currentUser();
  const userId = me?.id ?? null;
  if (!userId) return Response.json({ error: "Sign in first." }, { status: 401 });

  await ensureVerdictCol();

  let body: { groups?: GroupIn[]; baseUrl?: string; apiKey?: string; modelName?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const groups = (body.groups ?? []).filter((g) => g.items?.length > 1).slice(0, 30);
  if (!groups.length) return Response.json({ error: "No candidate groups sent." }, { status: 400 });

  const verdicts: { groupHash: string; verdict: string; reason: string; keepIds?: string[]; cached?: boolean }[] = [];
  for (const g of groups) {
    const gh = computeDupGroupHash(
      g.items.map((it) => ({ id: it.id, title: it.title, opening: it.opening.slice(0, 160) }))
    );
    const cached = await db()`
      select verdict, reason, keep_ids from dup_verdicts
      where user_id = ${userId} and group_hash = ${gh} and prompt_version = ${DUP_PROMPT_VERSION}`;
    if (cached[0]) {
      let keepIds: string[] | undefined;
      if (cached[0].keep_ids) {
        try {
          const parsed = JSON.parse(String(cached[0].keep_ids));
          if (Array.isArray(parsed)) keepIds = parsed.map(String);
        } catch {}
      }
      verdicts.push({
        groupHash: gh,
        verdict: String(cached[0].verdict),
        reason: undash(String(cached[0].reason ?? "")),
        ...(keepIds ? { keepIds } : {}),
        cached: true,
      });
      continue;
    }

    const shown = g.items.slice(0, 8);
    const header = [
      g.kind ? `聚类信号: ${g.kind}` : "",
      g.overlap ? `重合线索: ${g.overlap}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    const listing = shown
      .map((it, i) => {
        const meta = [
          it.author || "",
          it.role === "original" ? "原推" : it.role === "quoter" ? "引用转发" : "",
          it.words ? `${it.words}字` : "",
          it.imageCount ? `${it.imageCount}图` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return `[${i + 1}] ${it.title}${meta ? ` (${meta})` : ""}\n${it.opening || "(无正文)"}`;
      })
      .join("\n\n");

    const r = await completeJSON<{ verdict?: unknown; keep?: unknown; reason?: unknown }>({
      model: "flash",
      apiKey: body.apiKey,
      modelName: body.modelName,
      baseUrl: body.baseUrl,
      maxTokens: 260,
      messages: [{ role: "user", content: `${TASK}\n\n---\n${header ? `${header}\n\n` : ""}${listing}` }],
    });

    const v = r.ok ? String((r.data.verdict as string) ?? "") : "";
    let keepIds: string[] | undefined;
    if (r.ok && Array.isArray(r.data.keep)) {
      const picked = r.data.keep
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= shown.length)
        .map((n) => shown[n - 1].id);
      if (picked.length) keepIds = [...new Set(picked)];
    }

    const verdict =
      r.ok && (v === "duplicate" || v === "variant" || v === "unrelated")
        ? {
            verdict: v,
            reason: undash(String((r.data.reason as string) ?? "").slice(0, 180)),
            ...(keepIds ? { keepIds } : {}),
          }
        : {
            verdict: "unknown",
            reason: undash(r.ok ? "模型未给出明确判定。" : r.error),
          };

    if (verdict.verdict !== "unknown") {
      await db()`
        insert into dup_verdicts (user_id, group_hash, verdict, reason, keep_ids, prompt_version)
        values (${userId}, ${gh}, ${verdict.verdict}, ${verdict.reason}, ${keepIds ? JSON.stringify(keepIds) : null}, ${DUP_PROMPT_VERSION})
        on conflict (user_id, group_hash) do update set
          verdict = excluded.verdict,
          reason = excluded.reason,
          keep_ids = excluded.keep_ids,
          prompt_version = excluded.prompt_version,
          created_at = now()`;
    }
    verdicts.push({ groupHash: gh, ...verdict });
  }

  const hits = verdicts.filter((v) => v.cached).length;
  return Response.json({ ok: true, verdicts, cached: hits });
}
