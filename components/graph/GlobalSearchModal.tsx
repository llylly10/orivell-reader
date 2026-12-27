"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Hash, Search, User, X } from "lucide-react";
import { undash } from "@/lib/article";
import { TOPIC_NAMES } from "./scene3d";
import type { RawGraphNode } from "./types";

const HISTORY_KEY = "orivell:graph-search-history";

function readHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveHistory(ids: string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(ids.slice(0, 8)));
  } catch {}
}

type Props = {
  open: boolean;
  nodes: RawGraphNode[];
  onClose: () => void;
  onPreview: (node?: RawGraphNode) => void;
  onSelect: (node: RawGraphNode) => void;
};

export function GlobalSearchModal({ open, nodes, onClose, onPreview, onSelect }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setText("");
    setActiveIndex(0);
    setRecentIds(readHistory());
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const groups = useMemo(() => {
    const q = text.trim().toLowerCase();
    if (!q) {
      const recents = recentIds.map((id) => byId.get(id)).filter((n): n is RawGraphNode => Boolean(n));
      const topEnts = nodes
        .filter((n) => n.k === "e")
        .sort((a, b) => (b.n ?? 0) - (a.n ?? 0))
        .slice(0, 8);
      const out: { label: string; items: RawGraphNode[]; isHistory?: boolean }[] = [];
      if (recents.length) out.push({ label: "最近搜索", items: recents, isHistory: true });
      if (topEnts.length) out.push({ label: "高频概念", items: topEnts });
      return out;
    }

    const entities: RawGraphNode[] = [];
    const articles: RawGraphNode[] = [];
    const authors: RawGraphNode[] = [];
    for (const n of nodes) {
      if (!n.t.toLowerCase().includes(q)) continue;
      if (n.k === "e") entities.push(n);
      else if (n.k === "a") articles.push(n);
      else authors.push(n);
    }
    entities.sort((a, b) => (b.n ?? 0) - (a.n ?? 0));
    const out: { label: string; items: RawGraphNode[]; isHistory?: boolean }[] = [];
    if (entities.length) out.push({ label: "概念与实体", items: entities.slice(0, 12) });
    if (articles.length) out.push({ label: "文章", items: articles.slice(0, 16) });
    if (authors.length) out.push({ label: "作者", items: authors.slice(0, 8) });
    return out;
  }, [text, nodes, recentIds, byId]);

  const flatItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  useEffect(() => {
    setActiveIndex(0);
  }, [text]);

  if (!open) return null;

  const commit = (node: RawGraphNode) => {
    const next = [node.id, ...recentIds.filter((id) => id !== node.id)].slice(0, 8);
    setRecentIds(next);
    saveHistory(next);
    onSelect(node);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown" && flatItems.length) {
      e.preventDefault();
      const next = (activeIndex + 1) % flatItems.length;
      setActiveIndex(next);
      onPreview(flatItems[next]);
      return;
    }
    if (e.key === "ArrowUp" && flatItems.length) {
      e.preventDefault();
      const next = (activeIndex - 1 + flatItems.length) % flatItems.length;
      setActiveIndex(next);
      onPreview(flatItems[next]);
      return;
    }
    if (e.key === "Enter" && flatItems[activeIndex]) {
      e.preventDefault();
      commit(flatItems[activeIndex]!);
    }
  };

  let cursor = 0;

  return (
    <div
      className="kg-search-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局图谱搜索"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="kg-search-dialog" onKeyDown={handleKeyDown}>
        <div className="flex items-center gap-3 border-b border-[var(--g-glass-border)] px-5 py-4">
          <Search size={18} className="shrink-0 text-[var(--g-muted)]" />
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="搜索概念、文章或作者，悬停可实时预览镜头…"
            className="min-w-0 flex-1 bg-transparent text-[15.5px] text-[var(--g-fg)] outline-none placeholder:text-[var(--g-muted)]"
          />
          {text && (
            <button
              type="button"
              onClick={() => {
                setText("");
                onPreview(undefined);
                inputRef.current?.focus();
              }}
              className="rounded-full p-1 text-[var(--g-muted)] hover:bg-[var(--g-hover)] hover:text-[var(--g-fg)]"
              aria-label="清空"
            >
              <X size={15} />
            </button>
          )}
          <kbd className="rounded-md bg-[var(--g-hover)] px-1.5 py-0.5 text-[11px] text-[var(--g-muted)]">ESC</kbd>
        </div>

        <div
          className="max-h-[min(52dvh,420px)] overflow-y-auto px-2 py-2"
          onMouseLeave={() => onPreview(undefined)}
        >
          {groups.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-[var(--g-muted)]">未找到匹配节点</p>
          ) : (
            groups.map((g) => (
              <div key={g.label} className="mb-2 last:mb-0">
                <div className="flex items-center justify-between px-3 pb-1.5 pt-2 text-[11.5px] font-medium text-[var(--g-muted)]">
                  <span>{g.label}</span>
                  {g.isHistory && (
                    <button
                      type="button"
                      onClick={() => {
                        setRecentIds([]);
                        saveHistory([]);
                      }}
                      className="rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--g-hover)] hover:text-[var(--g-fg)]"
                    >
                      清空记录
                    </button>
                  )}
                </div>
                {g.items.map((item) => {
                  const idx = cursor++;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => {
                        setActiveIndex(idx);
                        onPreview(item);
                      }}
                      onClick={() => commit(item)}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13.5px] transition-colors ${
                        isActive ? "bg-[var(--g-active)] text-[var(--g-fg)]" : "text-[var(--g-text)] hover:bg-[var(--g-hover)]"
                      }`}
                    >
                      <span className="shrink-0 text-[var(--g-muted)]">
                        {item.k === "e" ? <Hash size={14} /> : item.k === "au" ? <User size={14} /> : <BookOpen size={14} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{undash(item.t || item.id)}</span>
                      <span className="shrink-0 rounded-md bg-[var(--g-hover)] px-1.5 py-0.5 text-[11px] text-[var(--g-muted)]">
                        {item.k === "e"
                          ? `概念 · ×${item.n ?? 1}`
                          : item.k === "au"
                            ? "作者"
                            : TOPIC_NAMES[item.s ?? ""] ?? "文章"}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
