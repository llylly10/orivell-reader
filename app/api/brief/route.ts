import { BRIEF_TASK, briefTranslateMessages, systemFor, type DocPayload } from "@/lib/prompts";
import { completeJSON, DEFAULT_MODEL, isModelKey, usingCustomAI } from "@/lib/together";
import { mergeBriefTranslation, normalizeBriefData, type BriefData, type BriefLang } from "@/lib/brief";
import { chargeFree, checkFree, estimateUsd, needKey } from "@/lib/quota";
import { MODELS } from "@/lib/models";

export const runtime = "nodejs";
export const maxDuration = 120;

type Body = {
  apiKey?: string;
  model?: string;
  modelName?: string;
  baseUrl?: string;
  doc?: DocPayload;
  /** Backfill translation for a legacy single-language brief already cached on the shelf. */
  sourceBrief?: BriefData;
  targetLang?: BriefLang;
};

export async function POST(req: Request) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const isTranslate = Boolean(
    body.sourceBrief &&
      typeof body.sourceBrief.gist === "string" &&
      body.sourceBrief.gist.trim().length > 0 &&
      (body.targetLang === "en" || body.targetLang === "zh")
  );

  const doc = body.doc;
  if (!isTranslate && (!doc?.title || !Array.isArray(doc.paras) || doc.paras.length === 0)) {
    return Response.json({ error: "doc is required." }, { status: 400 });
  }

  const apiKey = body.apiKey?.trim() || undefined;
  // A gloss of the whole text spends from the same free allowance.
  let free: Awaited<ReturnType<typeof checkFree>> | null = null;
  if (!apiKey) {
    if (!usingCustomAI() && !body.baseUrl && !process.env.TOGETHER_API_KEY) return needKey(null);
    if (!usingCustomAI() && !body.baseUrl) {
      free = await checkFree(req);
      if (!free.ok) return needKey(free);
    }
  }

  const model = isModelKey(body.model) ? body.model : DEFAULT_MODEL;

  if (isTranslate && body.sourceBrief && (body.targetLang === "en" || body.targetLang === "zh")) {
    const src = body.sourceBrief;
    const targetLang = body.targetLang;
    const result = await completeJSON<unknown>({
      model,
      apiKey,
      modelName: body.modelName,
      baseUrl: body.baseUrl,
      signal: req.signal,
      thinking: false,
      maxTokens: 2400,
      messages: briefTranslateMessages(src, targetLang),
    });
    if (free) {
      const chars = JSON.stringify(src).length;
      await chargeFree(free.subject, result.ok ? result.usage.costUsd : estimateUsd(chars, MODELS[model].inPerM));
    }
    if (!result.ok) return Response.json({ error: result.error }, { status: 502 });
    const brief = mergeBriefTranslation(src, result.data, targetLang);
    return Response.json({ brief, usage: result.usage, model }, { headers: free ? { "X-Free-Left": free.left.toFixed(3) } : undefined });
  }

  const fullDoc = doc!;
  const result = await completeJSON<unknown>({
    model,
    apiKey,
    modelName: body.modelName,
    baseUrl: body.baseUrl,
    signal: req.signal,
    // Thinking first: checking a text's headline figures against its own tables is arithmetic, and without it the
    // model repeats the abstract. About 10 s instead of 3 on a 14k-token paper, and half a cent more. The thinking
    // spends from max_tokens (up to 7k on that paper), so the budget is generous.
    thinking: true,
    maxTokens: 16000,
    messages: [
      { role: "system", content: systemFor(fullDoc) },
      { role: "user", content: BRIEF_TASK },
    ],
  });
  if (free) {
    const chars = fullDoc.paras.reduce((a, p) => a + (p.text?.length ?? 0), 0);
    await chargeFree(free.subject, result.ok ? result.usage.costUsd : estimateUsd(chars, MODELS[model].inPerM));
  }
  if (!result.ok) return Response.json({ error: result.error }, { status: 502 });

  // Keep only well-formed, in-range items so the UI never links to nothing.
  const valid = new Set(fullDoc.paras.map((p) => p.n));
  const brief: BriefData = normalizeBriefData(result.data, valid);
  return Response.json({ brief, usage: result.usage, model }, { headers: free ? { "X-Free-Left": free.left.toFixed(3) } : undefined });
}
