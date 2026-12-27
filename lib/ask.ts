"use client";

import type { Action } from "./actions";
import type { BriefData } from "./article";
import { briefLangs, type BriefLang } from "./brief";
import { docPayload, type DocIndex } from "./doc";
import { uid, useStore, type Anchor, type Gloss, type Turn } from "./store";
import type { ModelKey, StreamEvent, Usage } from "./models";
import { MODELS, modelOf } from "./models";
import { resolveLang } from "@/lib/i18n";

const KEY_STORAGE = "together:api-key";
const MODEL_STORAGE = "gloss:model-name";

export function readApiKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

/** 浏览器里存的模型名（自定义 AI 服务下用）。设置页的密钥面板写入。 */
export function readModelName(): string {
  try {
    return localStorage.getItem(MODEL_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveModelName(name: string) {
  try {
    const v = name.trim();
    if (v) localStorage.setItem(MODEL_STORAGE, v);
    else localStorage.removeItem(MODEL_STORAGE);
    window.dispatchEvent(new Event("gloss:model"));
  } catch {}
}

const BASE_STORAGE = "gloss:ai-base";
const IMAGE_MODEL_STORAGE = "gloss:image-model";
const IMAGE_BASE_STORAGE = "gloss:image-base";
const IMAGE_KEY_STORAGE = "gloss:image-key";

/** 浏览器里存的请求地址（OpenAI 兼容服务）。设置页的密钥面板写入。 */
export function readAiBase(): string {
  try {
    return localStorage.getItem(BASE_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveAiBase(url: string) {
  try {
    const v = url.trim();
    if (v) localStorage.setItem(BASE_STORAGE, v);
    else localStorage.removeItem(BASE_STORAGE);
    window.dispatchEvent(new Event("gloss:aibase"));
  } catch {}
}

/** 浏览器里存的封面绘制模型（图像服务）。设置页的密钥面板写入。 */
export function readImageModel(): string {
  try {
    return localStorage.getItem(IMAGE_MODEL_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveImageModel(name: string) {
  try {
    const v = name.trim();
    if (v) localStorage.setItem(IMAGE_MODEL_STORAGE, v);
    else localStorage.removeItem(IMAGE_MODEL_STORAGE);
    window.dispatchEvent(new Event("gloss:imagemodel"));
  } catch {}
}

/** 封面绘制的专用地址——留空回落主地址（请求地址）。 */
export function readImageBase(): string {
  try {
    return localStorage.getItem(IMAGE_BASE_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveImageBase(url: string) {
  try {
    const v = url.trim();
    if (v) localStorage.setItem(IMAGE_BASE_STORAGE, v);
    else localStorage.removeItem(IMAGE_BASE_STORAGE);
  } catch {}
}

/** 封面绘制的专用密钥——留空回落主密钥。 */
export function readImageKey(): string {
  try {
    return localStorage.getItem(IMAGE_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveImageKey(key: string) {
  try {
    const v = key.trim();
    if (v) localStorage.setItem(IMAGE_KEY_STORAGE, v);
    else localStorage.removeItem(IMAGE_KEY_STORAGE);
  } catch {}
}

const VISION_ENGINE_STORAGE = "gloss:vision-engine";
const VISION_MODEL_STORAGE = "gloss:vision-model";
const VISION_BASE_STORAGE = "gloss:vision-base";
const VISION_KEY_STORAGE = "gloss:vision-key";

/** 扫描版 PDF 的识别引擎：cloud = 兼容视觉模型（走三件套）；local = 本地 Indra OCR sidecar。 */
export function readVisionEngine(): "cloud" | "local" {
  try {
    return localStorage.getItem(VISION_ENGINE_STORAGE) === "local" ? "local" : "cloud";
  } catch {
    return "cloud";
  }
}

export function saveVisionEngine(e: "cloud" | "local") {
  try {
    localStorage.setItem(VISION_ENGINE_STORAGE, e);
    window.dispatchEvent(new Event("gloss:visionengine"));
  } catch {}
}

/** 云端视觉模型的名称（qwen-vl-ocr / GLM-4.6V 等）。 */
export function readVisionModel(): string {
  try {
    return localStorage.getItem(VISION_MODEL_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveVisionModel(name: string) {
  try {
    const v = name.trim();
    if (v) localStorage.setItem(VISION_MODEL_STORAGE, v);
    else localStorage.removeItem(VISION_MODEL_STORAGE);
    window.dispatchEvent(new Event("gloss:visionmodel"));
  } catch {}
}

/** 扫描识别的专用地址——留空回落主地址（请求地址）。 */
export function readVisionBase(): string {
  try {
    return localStorage.getItem(VISION_BASE_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveVisionBase(url: string) {
  try {
    const v = url.trim();
    if (v) localStorage.setItem(VISION_BASE_STORAGE, v);
    else localStorage.removeItem(VISION_BASE_STORAGE);
  } catch {}
}

/** 扫描识别的专用密钥——留空回落主密钥。 */
export function readVisionKey(): string {
  try {
    return localStorage.getItem(VISION_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function saveVisionKey(key: string) {
  try {
    const v = key.trim();
    if (v) localStorage.setItem(VISION_KEY_STORAGE, v);
    else localStorage.removeItem(VISION_KEY_STORAGE);
  } catch {}
}

const controllers = new Map<string, AbortController>();

export function stopGloss(id: string) {
  controllers.get(id)?.abort();
  controllers.delete(id);
}

function lastAssistant(g: Gloss, fn: (t: Turn) => Turn): Gloss {
  const turns = g.turns.slice();
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "assistant") {
      turns[i] = fn(turns[i]);
      break;
    }
  }
  return { ...g, turns };
}

/** Streams the newest assistant turn of a gloss from /api/ask. */
async function stream(ix: DocIndex, glossId: string, modelKey: ModelKey) {
  const st = useStore.getState();
  const articleId = ix.article.id;
  const g = (st.glosses[articleId] ?? []).find((x) => x.id === glossId);
  if (!g) return;

  // History after the first answer: alternating user/assistant, ending with the new user turn.
  const history = g.turns
    .slice(1, -1)
    .filter((t) => !t.error)
    .map((t) => ({ role: t.role, content: t.content }));

  const from = g.anchor ? ix.numbers.get(g.anchor.start.b) : undefined;
  const to = g.anchor ? ix.numbers.get(g.anchor.end.b) : undefined;
  const at = g.at ? ix.numbers.get(g.at) : undefined;

  const ctrl = new AbortController();
  controllers.set(glossId, ctrl);
  const update = (fn: (t: Turn) => Turn) => useStore.getState().updateGloss(articleId, glossId, (x) => lastAssistant(x, fn));

  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        apiKey: apiKey || undefined, modelName: readModelName() || undefined, baseUrl: readAiBase() || undefined,
        model: modelKey,
        length: g.action === "translate" ? "full" : st.settings.length,
        doc: docPayload(ix, g.anchor?.start.b ?? g.at),
        thread: { action: g.action, quote: g.anchor?.quote, from, to, at, question: g.question, lang: resolveLang() },
        history,
        search: st.settings.search,
      }),
    });
    noteFree(res);
    if (!res.ok || !res.body) {
      const { error, needKey } = await failure(res);
      update((t) => ({ ...t, streaming: false, error, needKey }));
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let pending = "";
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (!pending) return;
      const chunk = pending;
      pending = "";
      update((t) => ({ ...t, content: t.content + chunk }));
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) {
        if (!f.startsWith("data:")) continue;
        let e: StreamEvent;
        try {
          e = JSON.parse(f.slice(5).trim());
        } catch {
          continue;
        }
        if (e.type === "content") {
          // Batch tokens into animation frames so a fast model never janks the page.
          pending += e.text;
          if (!raf) raf = requestAnimationFrame(flush);
        } else if (e.type === "meta") update((t) => ({ ...t, model: e.model }));
        else if (e.type === "reset") {
          // A line written before a web search ("Let me look that up") gives way to the answer.
          pending = "";
          update((t) => ({ ...t, content: "" }));
        } else if (e.type === "searching") update((t) => ({ ...t, searching: true }));
        else if (e.type === "sources") update((t) => ({ ...t, searching: false, sources: e.sources }));
        else if (e.type === "usage") update((t) => ({ ...t, usage: e.usage }));
        else if (e.type === "error") {
          flush();
          update((t) => ({ ...t, streaming: false, error: e.text }));
        }
      }
    }
    if (raf) cancelAnimationFrame(raf);
    flush();
  } catch (err) {
    if (ctrl.signal.aborted) update((t) => ({ ...t, streaming: false, error: t.content ? undefined : "Stopped." }));
    else update((t) => ({ ...t, streaming: false, error: `Connection lost: ${String(err)}` }));
  } finally {
    controllers.delete(glossId);
    update((t) => ({ ...t, streaming: false, searching: false }));
  }
}

export function startGloss(
  ix: DocIndex,
  opts: { anchor?: Anchor; at?: string; action: Action; question?: string; modelKey?: ModelKey }
): string {
  const st = useStore.getState();
  const modelKey = modelOf(opts.modelKey ?? st.settings.model);
  // The answer is written in the margin, which focus mode hides: step out of it.
  if (st.focusMode) st.setUI({ focusMode: false });
  const g: Gloss = {
    id: uid(),
    articleId: ix.article.id,
    anchor: opts.anchor,
    at: opts.at,
    action: opts.action,
    question: opts.question,
    createdAt: Date.now(),
    turns: [{ role: "assistant", content: "", streaming: true, modelKey, model: MODELS[modelKey].label }],
  };
  st.addGloss(g);
  void stream(ix, g.id, modelKey);
  return g.id;
}

export function followUp(ix: DocIndex, glossId: string, question: string, modelKey?: ModelKey) {
  const st = useStore.getState();
  const mk = modelOf(modelKey ?? st.settings.model);
  st.updateGloss(ix.article.id, glossId, (g) => ({
    ...g,
    turns: [
      ...g.turns,
      { role: "user", content: question },
      { role: "assistant", content: "", streaming: true, modelKey: mk, model: MODELS[mk].label },
    ],
  }));
  void stream(ix, glossId, mk);
}

/** Re-runs the latest answer, optionally on a different model. */
export function retry(ix: DocIndex, glossId: string, modelKey?: ModelKey) {
  const st = useStore.getState();
  const mk = modelOf(modelKey ?? st.settings.model);
  st.updateGloss(ix.article.id, glossId, (g) =>
    lastAssistant(g, () => ({ role: "assistant", content: "", streaming: true, modelKey: mk, model: MODELS[mk].label }))
  );
  void stream(ix, glossId, mk);
}

export async function fetchBrief(ix: DocIndex) {
  const st = useStore.getState();
  const id = ix.article.id;
  const modelKey = modelOf(st.settings.model);
  st.setBrief(id, { status: "loading" });
  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: apiKey || undefined, modelName: readModelName() || undefined, baseUrl: readAiBase() || undefined, model: modelKey, doc: docPayload(ix) }),
    });
    noteFree(res);
    const j = (await res.json()) as { brief?: BriefData; usage?: Usage; error?: string; code?: string };
    if (j.brief) useStore.getState().setBrief(id, { status: "ready", data: j.brief, usage: j.usage, modelKey, at: Date.now() });
    else useStore.getState().setBrief(id, { status: "error", error: j.error ?? "Could not write the gloss.", needKey: j.code === "need_key" });
  } catch (e) {
    useStore.getState().setBrief(id, { status: "error", error: `Connection lost: ${String(e)}` });
  }
}

const briefTranslations = new Map<string, Promise<{ ok: boolean; error?: string; needKey?: boolean }>>();

/** Backfill a missing language on a legacy single-language brief without re-reading the whole article. */
export function ensureBriefLang(
  articleId: string,
  targetLang: BriefLang
): Promise<{ ok: boolean; error?: string; needKey?: boolean }> {
  const st = useStore.getState();
  const cur = st.briefs[articleId];
  if (!cur || cur.status !== "ready") return Promise.resolve({ ok: false });
  if (briefLangs(cur.data)[targetLang]) return Promise.resolve({ ok: true });

  const inflightKey = `${articleId}:${targetLang}`;
  const existing = briefTranslations.get(inflightKey);
  if (existing) return existing;

  const modelKey = modelOf(st.settings.model);
  const job = (async () => {
    try {
      const apiKey = readApiKey();
      const res = await fetch("/api/brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: apiKey || undefined,
          modelName: readModelName() || undefined,
          baseUrl: readAiBase() || undefined,
          model: modelKey,
          sourceBrief: cur.data,
          targetLang,
        }),
      });
      noteFree(res);
      const j = (await res.json()) as { brief?: BriefData; usage?: Usage; error?: string; code?: string };
      if (!res.ok || !j.brief) {
        return { ok: false, error: j.error ?? "Could not translate the brief.", needKey: j.code === "need_key" };
      }
      const latest = useStore.getState().briefs[articleId];
      if (latest?.status === "ready") {
        const prevUsage = latest.usage;
        const addUsage = j.usage;
        const usage: Usage | undefined =
          prevUsage && addUsage
            ? {
                promptTokens: prevUsage.promptTokens + addUsage.promptTokens,
                cachedTokens: prevUsage.cachedTokens + addUsage.cachedTokens,
                completionTokens: prevUsage.completionTokens + addUsage.completionTokens,
                costUsd: prevUsage.costUsd + addUsage.costUsd,
              }
            : addUsage ?? prevUsage;
        useStore.getState().setBrief(articleId, { ...latest, data: j.brief, usage, at: Date.now() });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `Connection lost: ${String(e)}` };
    } finally {
      briefTranslations.delete(inflightKey);
    }
  })();

  briefTranslations.set(inflightKey, job);
  return job;
}

/** Tell the key menu how many free answers are left today, when the server says. */
function noteFree(res: Response) {
  const left = res.headers.get("X-Free-Left");
  if (left !== null) window.dispatchEvent(new CustomEvent("gloss:free", { detail: Number(left) }));
}

/** A failed request's message, and whether the fix is the reader's own key. */
async function failure(res: Response): Promise<{ error: string; needKey: boolean }> {
  try {
    const j = (await res.json()) as { error?: string; code?: string };
    return { error: j.error ?? `Request failed (${res.status}).`, needKey: j.code === "need_key" };
  } catch {
    return { error: `Request failed (${res.status}).`, needKey: false };
  }
}

/** Open the key menu in the top bar, from anywhere. */
export function openKeyMenu() {
  window.dispatchEvent(new Event("gloss:key"));
}

export async function validateKey(key: string, baseUrl?: string): Promise<boolean> {
  try {
    const res = await fetch("/api/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ apiKey: key, baseUrl: baseUrl?.trim() || undefined }) });
    return ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/**
 * A one-off streamed answer outside the reader (the landing page's try-it).
 * Calls back with the growing text; resolves when the stream ends.
 */
export async function streamAsk(
  body: Record<string, unknown>,
  on: { text: (full: string) => void; error?: (msg: string) => void },
  signal?: AbortSignal
) {
  let full = "";
  try {
    const apiKey = readApiKey();
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ ...body, apiKey: apiKey || undefined, modelName: readModelName() || undefined, baseUrl: readAiBase() || undefined, model: modelOf(useStore.getState().settings.model) }),
    });
    noteFree(res);
    if (!res.ok || !res.body) {
      on.error?.((await failure(res)).error);
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) {
        if (!f.startsWith("data:")) continue;
        const e = JSON.parse(f.slice(5).trim()) as StreamEvent;
        if (e.type === "content") {
          full += e.text;
          on.text(full);
        } else if (e.type === "error") on.error?.(e.text);
      }
    }
  } catch (e) {
    if (!signal?.aborted) on.error?.(`Connection lost: ${String(e)}`);
  }
}

/* ---------------- whole-article translation ---------------- */

const TRANS_PREFIX = "gloss:trans:";

export type ArticleTranslation = { lang: string; paras: Record<number, string>; at: number };

export function loadTranslation(articleId: string): ArticleTranslation | null {
  try {
    const raw = localStorage.getItem(TRANS_PREFIX + articleId);
    if (!raw) return null;
    const j = JSON.parse(raw) as ArticleTranslation;
    if (j && j.paras && typeof j.paras === "object") return j;
  } catch {}
  return null;
}

/** Translates every paragraph of the article, in chunks, and caches the result locally. */
export async function translateArticle(ix: DocIndex): Promise<ArticleTranslation> {
  const lang = resolveLang();
  const paras = ix.article.blocks
    .filter((b) => ix.numbers.has(b.id))
    .map((b) => ({ n: ix.numbers.get(b.id)!, text: (b.type === "table" ? "" : ix.texts.get(b.id) ?? "").trim() }))
    .filter((p) => p.text.length > 0);

  const CHUNK = 2800;
  const chunks: { n: number; text: string }[][] = [];
  let cur: { n: number; text: string }[] = [];
  let size = 0;
  for (const p of paras) {
    if (cur.length && size + p.text.length > CHUNK) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += p.text.length;
  }
  if (cur.length) chunks.push(cur);

  const st = useStore.getState();
  const apiKey = readApiKey();
  const out: Record<number, string> = {};
  for (const chunk of chunks) {
    const res = await fetch("/api/translate-article", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apiKey: apiKey || undefined,
        modelName: readModelName() || undefined,
        baseUrl: readAiBase() || undefined,
        model: modelOf(st.settings.model),
        lang,
        doc: { title: ix.article.title, author: ix.article.author, published: ix.article.published, paras: chunk },
      }),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error ?? "Could not translate the article.");
    }
    const j = (await res.json()) as { translations?: Record<string, string> };
    for (const [k, v] of Object.entries(j.translations ?? {})) out[Number(k)] = v;
  }

  const data: ArticleTranslation = { lang, paras: out, at: Date.now() };
  try {
    localStorage.setItem(TRANS_PREFIX + ix.article.id, JSON.stringify(data));
  } catch {}
  return data;
}
