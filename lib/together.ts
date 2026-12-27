/**
 * Together AI client. Server-side only. Raw fetch, OpenAI-compatible SSE.
 *
 * Things learned the hard way, kept on purpose:
 * 1. A named User-Agent. Together's WAF has 403'd the default undici agent.
 * 2. stream_options.include_usage, so the cost receipt is real, not a guess.
 * 3. Errors come back as JSON: surface error.message, not the raw body.
 * 4. enable_thinking:false keeps reasoners from spending the budget thinking.
 *    Verified per model on 2026-10-08 with the full sample article (11k tokens).
 */

export const TOGETHER_URL = "https://api.together.xyz/v1/chat/completions";
export const APP_UA = "Orivell/0.1";

/**
 * 自定义 OpenAI 兼容通道：设了 AI_BASE_URL 就把全部请求路由到自己的模型服务，
 * 不再走 Together。各家都兼容这个协议：
 *   GLM      https://open.bigmodel.cn/api/paas/v4        （配 AI_API_KEY + AI_MODEL=glm-4.7-flash 等）
 *   DeepSeek https://api.deepseek.com/v1
 *   Qwen     https://dashscope.aliyuncs.com/compatible-mode/v1
 *   本地     http://127.0.0.1:11434/v1（ollama）等
 * 访客自贴的 key 是 Together 的 key，仍走 Together。
 */
const serverBase = () => process.env.AI_BASE_URL?.trim().replace(/\/+$/, "") ?? "";
const serverKey = () => process.env.AI_API_KEY?.trim() ?? "";
const serverModel = () => process.env.AI_MODEL?.trim() ?? "";

/** 自定义 AI 服务是否已配置（AI_BASE_URL）。路由用它决定 key/额度逻辑。 */
export function usingCustomAI(): boolean {
  return Boolean(serverBase());
}

/** 服务端当前默认 AI 通道信息（不含任何密钥），供密钥状态栏展示。 */
export function serverAiInfo(): { custom: boolean; serverModel: string | null; freeChannel: boolean } {
  const b = serverBase();
  const m = serverModel();
  return {
    custom: Boolean(b),
    serverModel: b ? m || "custom" : null,
    freeChannel: isFreeLlmBase(b),
  };
}

/** 免 Key 免费通道（apisfreellm）：32k 上下文上限 + 并发易触发 429/503/524，需串行节流与退避重试。 */
const isFreeLlmBase = (base: string) => /(^|\.)apisfreellm\.com(\/|$)/i.test(base.replace(/^https?:\/\//, "").split("/")[0]);
const isKeylessBase = (base: string) =>
  isFreeLlmBase(base) || /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(base.replace(/^https?:\/\//, "").split("/")[0]);

const FREE_MIN_INTERVAL_MS = 1350;
const FREE_MAX_RETRIES = 3;
const FREE_MAX_OUT_TOKENS = 3600;
const FREE_MAX_INPUT_CHARS = 42_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);

let freeQueue: Promise<void> = Promise.resolve();
let lastFreeAt = 0;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 串行节流槽：保证发往 apisfreellm 的请求间隔 ≥ 1.35s，避免并发撞限流或 503/524。 */
async function acquireFreeSlot(signal?: AbortSignal): Promise<void> {
  let release!: () => void;
  const prev = freeQueue;
  freeQueue = new Promise<void>((r) => {
    release = r;
  });
  await prev;
  try {
    const waitMs = Math.max(0, lastFreeAt + FREE_MIN_INTERVAL_MS - Date.now());
    if (waitMs > 0) await sleepWithAbort(waitMs, signal);
    lastFreeAt = Date.now();
  } finally {
    release();
  }
}

/** 针对 32k 上下文免费模型的输入裁剪与输出上限保护，防止长文触发 HTTP 413 或 vLLM 上下文溢出。 */
function fitForFreeLlm(messages: ChatMessage[], maxTokens: number): { messages: ChatMessage[]; maxTokens: number } {
  const safeMaxTokens = Math.min(Math.max(64, maxTokens), FREE_MAX_OUT_TOKENS);
  const totalChars = messages.reduce((sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0), 0);
  if (totalChars <= FREE_MAX_INPUT_CHARS) return { messages, maxTokens: safeMaxTokens };

  let excess = totalChars - FREE_MAX_INPUT_CHARS;
  const trimmed = messages.map((m) => {
    if (excess <= 0 || typeof m.content !== "string" || m.content.length < 4000) return m;
    const keep = Math.max(3000, m.content.length - excess);
    const headLen = Math.floor(keep * 0.78);
    const tailLen = Math.max(600, keep - headLen);
    const cutHead = m.content.lastIndexOf("\n", headLen);
    const head = m.content.slice(0, cutHead > headLen * 0.6 ? cutHead : headLen);
    const tail = m.content.slice(-tailLen);
    const nextContent = `${head}\n\n[...长文已按免费模型 32k 上下文上限自动节选...]\n\n${tail}`;
    excess -= Math.max(0, m.content.length - nextContent.length);
    return { ...m, content: nextContent };
  });
  return { messages: trimmed, maxTokens: safeMaxTokens };
}

/** 带节流与指数退避重试的请求封装（仅对 apisfreellm 启用串行节流，瞬时 429/503/524 自动重试）。 */
async function fetchWithFreeGuard(
  base: string,
  doFetch: () => Promise<Response>,
  signal?: AbortSignal
): Promise<Response> {
  const free = isFreeLlmBase(base);
  const maxRetries = free ? FREE_MAX_RETRIES : 0;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const backoff = Math.round(1800 * Math.pow(1.85, attempt - 1) + Math.random() * 400);
      await sleepWithAbort(backoff, signal);
    }
    if (free) await acquireFreeSlot(signal);
    try {
      const res = await doFetch();
      if (free && RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
        // Drain body before retrying so connection pool stays clean
        await res.text().catch(() => "");
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (signal?.aborted || attempt >= maxRetries) throw e;
    }
  }
  throw lastErr ?? new Error("Request failed after retries.");
}

/** 解析最终生效的 (base, apiKey, modelId, custom)：避免浏览器残留的空 key 请求地址覆盖服务端配置。 */
function resolveChannel(
  req: { apiKey?: string; baseUrl?: string; modelName?: string },
  fallbackModelId: string
): { custom: boolean; provider: string; base: string; endpoint: string; apiKey: string; modelId: string } {
  const rawBrowserBase = req.baseUrl?.trim().replace(/\/+$/, "") ?? "";
  const rawBrowserKey = req.apiKey?.trim() ?? "";
  const sBase = serverBase();
  const sKey = serverKey();
  const sModel = serverModel();

  // Only honor browserBase without a browser key when browserBase is keyless (apisfreellm / localhost) or matches serverBase
  const useBrowserBase =
    Boolean(rawBrowserBase) && (Boolean(rawBrowserKey) || isKeylessBase(rawBrowserBase) || rawBrowserBase === sBase);
  const base = useBrowserBase ? rawBrowserBase : sBase;
  const custom = Boolean(base);
  const provider = isFreeLlmBase(base) ? "apisfreellm (free-ai)" : custom ? "your AI provider" : "Together";
  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

  let apiKey = "";
  if (useBrowserBase) {
    apiKey = rawBrowserKey || (rawBrowserBase === sBase ? sKey : "") || (isFreeLlmBase(rawBrowserBase) ? "local-steering" : "");
  } else if (custom) {
    apiKey = rawBrowserKey || sKey || (isFreeLlmBase(base) ? "local-steering" : "");
  } else {
    apiKey = rawBrowserKey || process.env.TOGETHER_API_KEY || "";
  }

  const browserModel = useBrowserBase || !rawBrowserBase ? req.modelName?.trim() || "" : "";
  const modelId = custom
    ? browserModel || (isFreeLlmBase(base) && (!useBrowserBase || rawBrowserBase === sBase) ? sModel || "free-ai" : isFreeLlmBase(base) ? "free-ai" : sModel) || fallbackModelId
    : fallbackModelId;

  return { custom, provider, base, endpoint, apiKey, modelId };
}

/**
 * 思考开关的字段位置因厂商而异，没有统一标准：
 * - Together 用私有扩展 chat_template_kwargs.enable_thinking
 * - 阿里百炼（DashScope）用顶层 enable_thinking
 * 其余 OpenAI 兼容服务多半没有这个开关，发过去可能被拒收未知字段。
 *
 * 开着的代价（实测 qwen3.8-flash，2026-11-02）：首字节 4.71s、17 段推理；
 * 关掉后同一问题首字节 0.50s、正文完全一致。所以自定义通道能关就关。
 */
const isDashScope = (base: string) => /(^|\.)aliyuncs\.com(\/|$)/.test(base.replace(/^https?:\/\//, "").split("/")[0]);

/** 自定义通道下该不该发思考开关、发在哪一层。发不出开关时返回 null。 */
function thinkingField(base: string, on: boolean): Record<string, unknown> | null {
  if (isDashScope(base)) return { enable_thinking: on };
  return null;
}

/* ==================== Anthropic（Claude）原生协议适配 ====================
 * Claude 的 Messages API 不是 OpenAI 协议：鉴权用 x-api-key 头、system 是顶层
 * 字段、工具调用是 content block（input 是对象不是字符串）、SSE 事件结构也不同。
 * 请求地址填 https://api.anthropic.com 时自动走这条分支，其余照旧。
 * ========================================================================== */

function isAnthropicBase(base: string): boolean {
  return /anthropic\.com/.test(base);
}

function anthropicEndpoint(base: string): string {
  const b = base.replace(/\/+$/, "");
  if (b.endsWith("/v1/messages")) return b;
  if (b.endsWith("/v1")) return `${b}/messages`;
  return `${b}/v1/messages`;
}

type AnthropicBlock = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: string };
type AnthropicMessage = { role: "user" | "assistant"; content: string | AnthropicBlock[] };

function toAnthropicMessages(messages: ChatMessage[]): { system?: string; messages: AnthropicMessage[] } {
  let system = "";
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      system = system ? `${system}\n\n${m.content}` : m.content;
    } else if (m.role === "tool") {
      out.push({ role: "user", content: [{ type: "tool_result", tool_use_id: m.tool_call_id, content: m.content }] });
    } else if (m.role === "assistant" && m.tool_calls?.length) {
      const arr: AnthropicBlock[] = [];
      if (m.content) arr.push({ type: "text", text: m.content });
      for (const tc of m.tool_calls) {
        let input: unknown = {};
        try {
          input = JSON.parse(tc.function.arguments || "{}");
        } catch {}
        arr.push({ type: "tool_use", id: tc.id || "call_0", name: tc.function.name, input });
      }
      out.push({ role: "assistant", content: arr });
    } else {
      out.push({ role: m.role as "user" | "assistant", content: m.content ?? "" });
    }
  }
  return { system: system || undefined, messages: out };
}

function toAnthropicTools(tools?: readonly unknown[]) {
  return tools?.map((t) => {
    const fn = (t as { function?: { name?: string; description?: string; parameters?: unknown } }).function ?? (t as { name?: string; description?: string });
    return {
      name: fn.name ?? "",
      description: fn.description ?? "",
      input_schema: (fn as { parameters?: unknown }).parameters ?? { type: "object", properties: {} },
    };
  });
}

import { MODELS, costFor, type ModelEntry, type ModelKey, type StreamEvent, type Usage } from "./models";

export { MODELS, DEFAULT_MODEL, isModelKey, costFor } from "./models";
export type { ModelKey, StreamEvent, Usage } from "./models";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

type Chunk = {
  choices?: { delta?: { content?: string; reasoning_content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
};

function errorMessage(status: number, body: string, provider = "Together"): string {
  let msg = body.slice(0, 280);
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (typeof j.error === "string") msg = j.error;
    else if (j.error?.message) msg = j.error.message;
    else if (j.message) msg = j.message;
  } catch {
    /* not JSON */
  }
  if (status === 401) return `${provider} rejected that API key. Check it and try again.`;
  if (status === 429) return `${provider} is rate limiting this key. Wait a moment, or use your own key.`;
  return `${provider} API ${status}: ${msg}`;
}

export async function* streamChat(req: {
  messages: ChatMessage[];
  model: ModelKey;
  apiKey?: string;
  /** 浏览器「添加密钥」里存的请求地址（OpenAI 兼容服务）——优先于 AI_BASE_URL 环境变量 */
  baseUrl?: string;
  /** 浏览器「添加密钥」里存的模型名——自定义通道下优先于 AI_MODEL 环境变量 */
  modelName?: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Tools the model may call; a call ends the stream with a "tool" event instead of an answer. */
  tools?: readonly unknown[];
  /** "none" sends the tools (a conversation that already used one needs them) but asks for an answer. */
  toolChoice?: "auto" | "none";
}): AsyncGenerator<StreamEvent> {
  const model: ModelEntry = MODELS[req.model];
  const { custom, provider, base, endpoint, apiKey, modelId } = resolveChannel(req, model.id);
  if (!apiKey && !custom) {
    yield {
      type: "error",
      text: "No Together API key. Set TOGETHER_API_KEY, or add your own key.",
    };
    return;
  }

  const fitted = isFreeLlmBase(base)
    ? fitForFreeLlm(req.messages, req.maxTokens ?? 900)
    : { messages: req.messages, maxTokens: req.maxTokens ?? 900 };
  const activeMessages = fitted.messages;
  const activeMaxTokens = fitted.maxTokens;

  yield { type: "meta", model: custom ? modelId : model.label };

  // Anthropic（Claude）原生协议分支：消息结构、鉴权头、SSE 事件都与 OpenAI 不同
  // 判定：地址指向 Anthropic，或模型名以 claude 开头（用代理/自定义域名时模型名仍是信号）
  if (custom && (isAnthropicBase(base) || modelId.toLowerCase().startsWith("claude"))) {
    const { system, messages: aMessages } = toAnthropicMessages(req.messages);
    let ares: Response;
    try {
      ares = await fetch(anthropicEndpoint(base), {
        method: "POST",
        signal: req.signal,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "User-Agent": APP_UA,
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: req.maxTokens ?? 900,
          temperature: req.temperature ?? 0.4,
          ...(system ? { system } : {}),
          messages: aMessages,
          // Anthropic 的 tool_choice 没有 none——不要工具时整个 tools 字段都不发
          ...(req.tools && req.toolChoice !== "none" ? { tools: toAnthropicTools(req.tools), tool_choice: { type: "auto" } } : {}),
          stream: true,
        }),
      });
    } catch (e) {
      if (req.signal?.aborted) return;
      yield { type: "error", text: `Could not reach ${provider}: ${String(e)}` };
      return;
    }
    if (!ares.ok || !ares.body) {
      yield { type: "error", text: errorMessage(ares.status, await ares.text().catch(() => ""), provider) };
      return;
    }
    const reader = ares.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sawContent = false;
    let call: { id: string; name: string; args: string } | null = null;
    let inTokens = 0;
    let outTokens = 0;
    const finish = (): StreamEvent => {
      if (call?.name) return { type: "tool", id: call.id || "call_0", name: call.name, args: call.args };
      return { type: "done" };
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          let d: {
            type?: string;
            message?: { usage?: { input_tokens?: number } };
            content_block?: { type?: string; id?: string; name?: string };
            delta?: { type?: string; text?: string; partial_json?: string };
            usage?: { output_tokens?: number };
          };
          try {
            d = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (d.type === "message_start") inTokens = d.message?.usage?.input_tokens ?? inTokens;
          if (d.type === "content_block_start" && d.content_block?.type === "tool_use") {
            call = { id: d.content_block.id || "", name: d.content_block.name || "", args: "" };
          }
          if (d.type === "content_block_delta") {
            if (d.delta?.type === "text_delta" && d.delta.text) {
              sawContent = true;
              yield { type: "content", text: d.delta.text };
            }
            if (d.delta?.type === "input_json_delta" && call) call.args += d.delta.partial_json ?? "";
          }
          if (d.type === "message_delta") outTokens = d.usage?.output_tokens ?? outTokens;
          if (d.type === "message_stop") {
            yield { type: "usage", usage: { promptTokens: inTokens, cachedTokens: 0, completionTokens: outTokens, costUsd: 0 } };
            yield finish();
            return;
          }
        }
      }
    }
    if (sawContent || call?.name) {
      yield { type: "usage", usage: { promptTokens: inTokens, cachedTokens: 0, completionTokens: outTokens, costUsd: 0 } };
      yield finish();
    } else {
      yield { type: "error", text: `${modelId} answered nothing. Try again.` };
    }
    return;
  }

  let res: Response;
  try {
    // apisfreellm 等免费通道未必支持 tools 字段，仅在非 apisfreellm 时附带 tools
    const includeTools = Boolean(req.tools) && !isFreeLlmBase(base);
    res = await fetchWithFreeGuard(
      base,
      () =>
        fetch(endpoint, {
          method: "POST",
          signal: req.signal,
          headers: {
            "Content-Type": "application/json",
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            "User-Agent": APP_UA,
          },
          body: JSON.stringify({
            model: modelId,
            stream: true,
            stream_options: { include_usage: true },
            temperature: req.temperature ?? 0.4,
            max_tokens: activeMaxTokens,
            // 思考开关的字段位置因厂商而异：Together 走私有扩展，DashScope 走顶层
            ...(custom
              ? (thinkingField(base, false) ?? {})
              : { chat_template_kwargs: { enable_thinking: false } }),
            messages: activeMessages,
            ...(includeTools ? { tools: req.tools, tool_choice: req.toolChoice ?? "auto" } : {}),
          }),
        }),
      req.signal
    );
  } catch (e) {
    if (req.signal?.aborted) return;
    yield { type: "error", text: `Could not reach ${provider}: ${String(e)}` };
    return;
  }

  if (!res.ok || !res.body) {
    yield { type: "error", text: errorMessage(res.status, await res.text().catch(() => ""), provider) };
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawContent = false;
  let sawReasoning = false;
  // A tool call arrives in pieces, by index: its id and name once, its arguments in fragments.
  const calls: { id: string; name: string; args: string }[] = [];

  const finish = (): StreamEvent => {
    if (calls[0]?.name) return { type: "tool", id: calls[0].id || "call_0", name: calls[0].name, args: calls[0].args };
    return !sawContent && sawReasoning ? { type: "error", text: `${model.label} answered only in its reasoning. Try again.` } : { type: "done" };
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const line = frame.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") {
        yield finish();
        return;
      }
      let chunk: Chunk;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.reasoning_content) sawReasoning = true;
      for (const tc of delta?.tool_calls ?? []) {
        const c = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      if (delta?.content) {
        sawContent = true;
        yield { type: "content", text: delta.content };
      }
      if (chunk.usage && typeof chunk.usage.completion_tokens === "number") {
        const pt = chunk.usage.prompt_tokens ?? 0;
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        const ct = chunk.usage.completion_tokens ?? 0;
        yield {
          type: "usage",
          // 自定义通道的计价随服务商而定，先记 0；token 数仍是真实的
          usage: { promptTokens: pt, cachedTokens: cached, completionTokens: ct, costUsd: custom ? 0 : costFor(req.model, pt, cached, ct) },
        };
      }
    }
  }
  yield finish();
}

/** Non-streaming JSON completion, for structured output like the brief. */
export async function completeJSON<T>(req: {
  messages: ChatMessage[];
  model: ModelKey;
  apiKey?: string;
  /** 浏览器「添加密钥」里存的请求地址（OpenAI 兼容服务）——优先于 AI_BASE_URL 环境变量 */
  baseUrl?: string;
  /** 浏览器「添加密钥」里存的模型名——自定义通道下优先于 AI_MODEL 环境变量 */
  modelName?: string;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Let the model reason before it answers, for checking a text against itself. Its thinking spends from maxTokens. */
  thinking?: boolean;
}): Promise<{ ok: true; data: T; usage: Usage } | { ok: false; error: string }> {
  const model: ModelEntry = MODELS[req.model];
  const { custom, provider, base, endpoint, apiKey, modelId } = resolveChannel(req, model.id);
  if (!apiKey && !custom) {
    return {
      ok: false,
      error: "No Together API key. Set TOGETHER_API_KEY, or add your own key.",
    };
  }

  const fitted = isFreeLlmBase(base)
    ? fitForFreeLlm(req.messages, req.maxTokens ?? 1400)
    : { messages: req.messages, maxTokens: req.maxTokens ?? 1400 };
  const activeMessages = fitted.messages;
  const activeMaxTokens = fitted.maxTokens;

  // Anthropic（Claude）原生协议分支：无 response_format，靠提示词要 JSON + 既有切片逻辑
  // 判定同上：地址或模型名
  if (custom && (isAnthropicBase(base) || modelId.toLowerCase().startsWith("claude"))) {
    const { system, messages: aMessages } = toAnthropicMessages(req.messages);
    let ares: Response;
    try {
      ares = await fetch(anthropicEndpoint(base), {
        method: "POST",
        signal: req.signal,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "User-Agent": APP_UA,
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: req.maxTokens ?? 1400,
          temperature: 0.3,
          ...(system ? { system } : {}),
          messages: aMessages,
        }),
      });
    } catch (e) {
      return { ok: false, error: `Could not reach ${provider}: ${String(e)}` };
    }
    const aBody = await ares.text();
    if (!ares.ok) return { ok: false, error: errorMessage(ares.status, aBody, provider) };
    try {
      const j = JSON.parse(aBody) as { content?: { type?: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      const raw = (j.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const jsonText = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
      const data = JSON.parse(jsonText) as T;
      return {
        ok: true,
        data,
        usage: { promptTokens: j.usage?.input_tokens ?? 0, cachedTokens: 0, completionTokens: j.usage?.output_tokens ?? 0, costUsd: 0 },
      };
    } catch {
      return { ok: false, error: "The model returned something that was not valid JSON. Try again." };
    }
  }

  const sendJsonReq = (useJsonFormat: boolean) =>
    fetchWithFreeGuard(
      base,
      () =>
        fetch(endpoint, {
          method: "POST",
          signal: req.signal,
          headers: {
            "Content-Type": "application/json",
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            "User-Agent": APP_UA,
          },
          body: JSON.stringify({
            model: modelId,
            temperature: 0.3,
            max_tokens: activeMaxTokens,
            ...(custom
              ? (thinkingField(base, Boolean(req.thinking)) ?? {})
              : { chat_template_kwargs: { enable_thinking: Boolean(req.thinking) } }),
            ...(useJsonFormat ? { response_format: { type: "json_object" } } : {}),
            messages: activeMessages,
          }),
        }),
      req.signal
    );

  let res: Response;
  try {
    res = await sendJsonReq(true);
    // Some OpenAI-compatible models reject response_format: json_object with HTTP 400; fallback to prompt-only JSON.
    if (custom && res.status === 400) {
      await res.text().catch(() => "");
      res = await sendJsonReq(false);
    }
  } catch (e) {
    return { ok: false, error: `Could not reach ${provider}: ${String(e)}` };
  }
  const body = await res.text();
  if (!res.ok) return { ok: false, error: errorMessage(res.status, body, provider) };

  try {
    const j = JSON.parse(body) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    const raw = j.choices?.[0]?.message?.content ?? "";
    const jsonText = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const data = JSON.parse(jsonText) as T;
    const pt = j.usage?.prompt_tokens ?? 0;
    const cached = j.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const ct = j.usage?.completion_tokens ?? 0;
    return { ok: true, data, usage: { promptTokens: pt, cachedTokens: cached, completionTokens: ct, costUsd: custom ? 0 : costFor(req.model, pt, cached, ct) } };
  } catch {
    return { ok: false, error: "The model returned something that was not valid JSON. Try again." };
  }
}
