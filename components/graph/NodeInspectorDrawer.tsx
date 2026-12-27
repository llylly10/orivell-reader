"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BookOpen, GitFork, Hash, Network, Route, User, X } from "lucide-react";
import { undash } from "@/lib/article";
import { TOPIC_COLORS_DARK, TOPIC_COLORS_LIGHT, TOPIC_NAMES } from "./scene3d";
import type { GraphPayload, GraphTheme, RawGraphEdge, RawGraphNode, RelatedEntity } from "./types";

type Props = {
  node: RawGraphNode | null;
  payload: GraphPayload;
  coEdges: RawGraphEdge[];
  theme: GraphTheme;
  isPicked: boolean;
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onEnterLocal: (node: RawGraphNode) => void;
  onTogglePick: (id: string) => void;
};

export function NodeInspectorDrawer({
  node,
  payload,
  coEdges,
  theme,
  isPicked,
  onClose,
  onSelectNode,
  onEnterLocal,
  onTogglePick,
}: Props) {
  const [width, setWidth] = useState(370);
  const [related, setRelated] = useState<RelatedEntity[]>([]);
  const resizingRef = useRef<{ startX: number; startW: number } | null>(null);

  // Fetch Neo4j co-occurring entities when selecting an entity; fall back to derived coEdges
  useEffect(() => {
    if (!node || node.k !== "e") {
      setRelated([]);
      return;
    }
    let cancelled = false;
    const byId = new Map(payload.nodes.map((n) => [n.id, n]));
    const fallback: RelatedEntity[] = coEdges
      .filter((e) => e.s === node.id || e.t === node.id)
      .map((e) => {
        const otherId = e.s === node.id ? e.t : e.s;
        const other = byId.get(otherId);
        return {
          name: otherId.slice(2),
          label: other?.t ?? otherId.slice(2),
          w: e.w ?? 2,
          count: other?.n ?? 1,
        };
      })
      .sort((a, b) => b.w - a.w || b.count - a.count)
      .slice(0, 12);

    setRelated(fallback);

    fetch(`/api/graph/related?name=${encodeURIComponent(node.id.slice(2))}&limit=12`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { ok?: boolean; related?: RelatedEntity[] } | null) => {
        if (!cancelled && j?.ok && j.related?.length) setRelated(j.related);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [node, payload.nodes, coEdges]);

  const connections = useMemo(() => {
    if (!node) return { articles: [] as RawGraphNode[], entities: [] as RawGraphNode[], authors: [] as RawGraphNode[], quotes: [] as RawGraphNode[] };
    const byId = new Map(payload.nodes.map((n) => [n.id, n]));
    const articles: RawGraphNode[] = [];
    const entities: RawGraphNode[] = [];
    const authors: RawGraphNode[] = [];
    const quotes: RawGraphNode[] = [];
    const seen = new Set<string>();

    for (const e of payload.edges) {
      if (e.s !== node.id && e.t !== node.id) continue;
      const otherId = e.s === node.id ? e.t : e.s;
      if (seen.has(`${e.k}:${otherId}`)) continue;
      seen.add(`${e.k}:${otherId}`);
      const other = byId.get(otherId);
      if (!other) continue;
      if (e.k === "quote") quotes.push(other);
      else if (other.k === "a") articles.push(other);
      else if (other.k === "e") entities.push(other);
      else if (other.k === "au") authors.push(other);
    }
    entities.sort((a, b) => (b.n ?? 0) - (a.n ?? 0));
    return { articles, entities, authors, quotes };
  }, [node, payload]);

  if (!node) return null;

  const topicColors = theme === "light" ? TOPIC_COLORS_LIGHT : TOPIC_COLORS_DARK;
  const kindLabel = node.k === "e" ? "概念 / 实体" : node.k === "au" ? "作者" : TOPIC_NAMES[node.s ?? ""] ?? "文章";

  const onResizeStart = (e: React.PointerEvent) => {
    e.preventDefault();
    resizingRef.current = { startX: e.clientX, startW: width };
    const onMove = (ev: PointerEvent) => {
      if (!resizingRef.current) return;
      const next = Math.min(560, Math.max(300, resizingRef.current.startW + (resizingRef.current.startX - ev.clientX)));
      setWidth(next);
    };
    const onUp = () => {
      resizingRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <aside className="kg-drawer" style={{ width }} aria-label="节点详情">
      <div className="kg-drawer-handle" onPointerDown={onResizeStart} title="拖动调整宽度" />

      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-6 pb-3 pt-6">
        <div className="min-w-0">
          <div className="mb-2 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--g-hover)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--g-text)]">
              {node.k === "e" ? (
                <Hash size={12} />
              ) : node.k === "au" ? (
                <User size={12} />
              ) : (
                <span
                  className="inline-block size-2 rounded-full"
                  style={{ background: topicColors[node.s ?? "unsorted"] ?? "#888" }}
                />
              )}
              {kindLabel}
            </span>
            {node.k === "e" && node.n !== undefined && (
              <span className="text-[11.5px] tabular-nums text-[var(--g-muted)]">出现于 {node.n} 篇文章</span>
            )}
          </div>
          <h2 className="break-words text-[21px] font-semibold leading-snug tracking-tight text-[var(--g-fg)]">
            {undash(node.t || node.id)}
          </h2>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭详情"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--g-hover)] text-[var(--g-fg)] transition-colors hover:bg-[var(--g-active)]"
        >
          <X size={15} />
        </button>
      </div>

      {/* Primary Action Pills */}
      <div className="flex flex-wrap gap-2 px-6 pb-4">
        {node.k === "a" && (
          <Link
            href={`/read/${encodeURIComponent(node.id)}`}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--g-accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--g-accent-fg)] transition-opacity hover:opacity-90"
          >
            <BookOpen size={13} />
            打开阅读
          </Link>
        )}
        <button
          type="button"
          onClick={() => onEnterLocal(node)}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--g-hover)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--g-fg)] transition-colors hover:bg-[var(--g-active)]"
        >
          <GitFork size={13} />
          局部逐枝探索
        </button>
        <button
          type="button"
          onClick={() => onTogglePick(node.id)}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
            isPicked
              ? "bg-[var(--g-accent)] text-[var(--g-accent-fg)]"
              : "bg-[var(--g-hover)] text-[var(--g-fg)] hover:bg-[var(--g-active)]"
          }`}
        >
          <Route size={13} />
          {isPicked ? "已选为路径端点" : "加入路径探索"}
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-6 pb-8">
        {/* Co-occurring concepts for Entity */}
        {node.k === "e" && (
          <section className="border-t border-[var(--g-glass-border)] pt-4">
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--g-fg)]">
              <Network size={13} className="text-[var(--g-muted)]" />
              高频共现概念
              <span className="ml-auto text-[11px] font-normal tabular-nums text-[var(--g-muted)]">{related.length}</span>
            </h3>
            {related.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {related.map((r) => (
                  <button
                    key={r.name}
                    type="button"
                    onClick={() => onSelectNode(`e:${r.name}`)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--g-hover)] px-2.5 py-1.5 text-[12px] text-[var(--g-text)] transition-colors hover:bg-[var(--g-active)] hover:text-[var(--g-fg)]"
                  >
                    <span>{undash(r.label)}</span>
                    <span className="text-[11px] tabular-nums text-[var(--g-muted)]">×{r.w}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[12.5px] text-[var(--g-muted)]">暂无共现两次以上的概念。</p>
            )}
          </section>
        )}

        {/* Entities mentioned in Article */}
        {connections.entities.length > 0 && (
          <section className="border-t border-[var(--g-glass-border)] pt-4">
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--g-fg)]">
              <Hash size={13} className="text-[var(--g-muted)]" />
              涉及概念
              <span className="ml-auto text-[11px] font-normal tabular-nums text-[var(--g-muted)]">
                {connections.entities.length}
              </span>
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {connections.entities.slice(0, 24).map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => onSelectNode(e.id)}
                  className="inline-flex items-center gap-1 rounded-xl bg-[var(--g-hover)] px-2.5 py-1.5 text-[12px] text-[var(--g-text)] transition-colors hover:bg-[var(--g-active)] hover:text-[var(--g-fg)]"
                >
                  <span>{undash(e.t)}</span>
                  {e.n ? <span className="text-[11px] tabular-nums text-[var(--g-muted)]">×{e.n}</span> : null}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Authors */}
        {connections.authors.length > 0 && (
          <section className="border-t border-[var(--g-glass-border)] pt-4">
            <h3 className="mb-2 text-[12.5px] font-semibold text-[var(--g-fg)]">作者</h3>
            <div className="flex flex-wrap gap-1.5">
              {connections.authors.map((au) => (
                <button
                  key={au.id}
                  type="button"
                  onClick={() => onSelectNode(au.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--g-hover)] px-2.5 py-1.5 text-[12px] text-[var(--g-text)] hover:bg-[var(--g-active)]"
                >
                  <User size={12} />
                  {undash(au.t)}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Quoted / Quoting articles */}
        {connections.quotes.length > 0 && (
          <section className="border-t border-[var(--g-glass-border)] pt-4">
            <h3 className="mb-2.5 flex items-center justify-between text-[12.5px] font-semibold text-[var(--g-fg)]">
              <span>引用关联</span>
              <span className="text-[11px] font-normal tabular-nums text-[var(--g-muted)]">{connections.quotes.length}</span>
            </h3>
            <div className="space-y-1.5">
              {connections.quotes.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center gap-2 rounded-xl bg-[var(--g-hover)] px-3 py-2 text-[12.5px] transition-colors hover:bg-[var(--g-active)]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectNode(a.id)}
                    className="min-w-0 flex-1 truncate text-left text-[var(--g-text)] hover:text-[var(--g-fg)]"
                  >
                    {undash(a.t || a.id)}
                  </button>
                  <Link
                    href={`/read/${encodeURIComponent(a.id)}`}
                    title="打开阅读"
                    className="shrink-0 rounded-md p-1 text-[var(--g-muted)] hover:text-[var(--g-fg)]"
                  >
                    <ArrowUpRight size={14} />
                  </Link>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Mentioning / Authored Articles */}
        {connections.articles.length > 0 && (
          <section className="border-t border-[var(--g-glass-border)] pt-4">
            <h3 className="mb-2.5 flex items-center justify-between text-[12.5px] font-semibold text-[var(--g-fg)]">
              <span>{node.k === "au" ? "收录文章" : "提及此概念的文章"}</span>
              <span className="text-[11px] font-normal tabular-nums text-[var(--g-muted)]">{connections.articles.length}</span>
            </h3>
            <div className="space-y-1.5">
              {connections.articles.slice(0, 30).map((a) => (
                <div
                  key={a.id}
                  className="flex items-center gap-2 rounded-xl bg-[var(--g-hover)] px-3 py-2 text-[12.5px] transition-colors hover:bg-[var(--g-active)]"
                >
                  <span
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ background: topicColors[a.s ?? "unsorted"] ?? "#888" }}
                  />
                  <button
                    type="button"
                    onClick={() => onSelectNode(a.id)}
                    className="min-w-0 flex-1 truncate text-left text-[var(--g-text)] hover:text-[var(--g-fg)]"
                  >
                    {undash(a.t || a.id)}
                  </button>
                  <Link
                    href={`/read/${encodeURIComponent(a.id)}`}
                    title="打开阅读"
                    className="shrink-0 rounded-md p-1 text-[var(--g-muted)] hover:text-[var(--g-fg)]"
                  >
                    <ArrowUpRight size={14} />
                  </Link>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
