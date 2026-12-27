"use client";

import { useEffect, useRef } from "react";
import { SlidersHorizontal } from "lucide-react";
import { TOPIC_COLORS_DARK, TOPIC_COLORS_LIGHT, TOPIC_NAMES } from "./scene3d";
import { DEFAULT_FILTERS, type EdgeKind, type GraphFilterState, type GraphMode, type GraphTheme, type NodeKind } from "./types";

type Props = {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  mode: GraphMode;
  theme: GraphTheme;
  filters: GraphFilterState;
  onChange: (next: GraphFilterState) => void;
  availableTopics: [string, number][];
  matchedCount?: number;
  totalCount: number;
};

export function hasActiveFilters(f: GraphFilterState, mode: GraphMode): boolean {
  if (f.topics.length > 0 || f.minDegree > 0 || f.communityMode) return true;
  if (mode === "galaxy") {
    if (!f.kinds.a || f.kinds.au || !f.kinds.e) return true;
    if (!f.edgeKinds.quote || f.edgeKinds.author || !f.edgeKinds.entity) return true;
  }
  return false;
}

export function GraphFilterPopover({
  open,
  onToggle,
  onClose,
  mode,
  theme,
  filters,
  onChange,
  availableTopics,
  matchedCount,
  totalCount,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const active = hasActiveFilters(filters, mode);
  const topicColors = theme === "light" ? TOPIC_COLORS_LIGHT : TOPIC_COLORS_DARK;

  const toggleTopic = (key: string) => {
    const exists = filters.topics.includes(key);
    onChange({
      ...filters,
      topics: exists ? filters.topics.filter((k) => k !== key) : [...filters.topics, key],
    });
  };

  const toggleKind = (k: NodeKind) => {
    onChange({ ...filters, kinds: { ...filters.kinds, [k]: !filters.kinds[k] } });
  };

  const toggleEdge = (k: EdgeKind) => {
    onChange({ ...filters, edgeKinds: { ...filters.edgeKinds, [k]: !filters.edgeKinds[k] } });
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="图谱筛选与着色"
        className="kg-glass-btn"
      >
        <SlidersHorizontal size={15} />
        <span>筛选</span>
        {active && matchedCount !== undefined && <span className="kg-badge">{matchedCount}</span>}
      </button>

      {open && (
        <div className="kg-popover w-[min(336px,calc(100vw-28px))] overflow-hidden">
          <div className="max-h-[min(68dvh,480px)] space-y-4 overflow-y-auto p-4 text-[13px]">
            {/* Coloring */}
            <div>
              <p className="mb-2 text-[11.5px] font-semibold text-[var(--g-muted)]">着色方式</p>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onChange({ ...filters, communityMode: false })}
                  className={`rounded-xl px-3 py-2 text-left text-[12.5px] transition-colors ${
                    !filters.communityMode ? "bg-[var(--g-accent)] font-semibold text-[var(--g-accent-fg)]" : "bg-[var(--g-hover)] text-[var(--g-text)] hover:bg-[var(--g-active)]"
                  }`}
                >
                  按主题与类型
                </button>
                <button
                  type="button"
                  onClick={() => onChange({ ...filters, communityMode: true })}
                  className={`rounded-xl px-3 py-2 text-left text-[12.5px] transition-colors ${
                    filters.communityMode ? "bg-[var(--g-accent)] font-semibold text-[var(--g-accent-fg)]" : "bg-[var(--g-hover)] text-[var(--g-text)] hover:bg-[var(--g-active)]"
                  }`}
                >
                  按社群聚类 (Louvain)
                </button>
              </div>
            </div>

            {/* Node types (relevant for Galaxy & Network) */}
            {mode === "galaxy" && (
              <div>
                <p className="mb-2 text-[11.5px] font-semibold text-[var(--g-muted)]">节点类型</p>
                <div className="flex flex-wrap gap-1.5">
                  {([
                    ["e", "概念 / 实体"],
                    ["a", "文章"],
                    ["au", "作者"],
                  ] as [NodeKind, string][]).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => toggleKind(k)}
                      className={`rounded-full px-3 py-1 text-[12px] transition-colors ${
                        filters.kinds[k]
                          ? "bg-[var(--g-accent)] font-medium text-[var(--g-accent-fg)]"
                          : "bg-[var(--g-hover)] text-[var(--g-muted)] hover:text-[var(--g-fg)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Edge types */}
            <div>
              <p className="mb-2 text-[11.5px] font-semibold text-[var(--g-muted)]">关系连线</p>
              <div className="flex flex-wrap gap-1.5">
                {mode === "concepts" ? (
                  <span className="rounded-full bg-[var(--g-hover)] px-3 py-1 text-[12px] text-[var(--g-text)]">
                    概念共现 (CO_OCCURS)
                  </span>
                ) : (
                  ([
                    ["entity", "实体提及", "#7e9b74"],
                    ["quote", "库内引用", "#d9735b"],
                    ["author", "作者归属", "#8a8474"],
                  ] as [EdgeKind, string, string][]).map(([k, label, dot]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => toggleEdge(k)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition-colors ${
                        filters.edgeKinds[k]
                          ? "bg-[var(--g-active)] font-medium text-[var(--g-fg)]"
                          : "bg-[var(--g-hover)] text-[var(--g-muted)] opacity-60 hover:opacity-100"
                      }`}
                    >
                      <span className="inline-block size-2 rounded-full" style={{ background: dot }} />
                      {label}
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Min degree */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-[var(--g-muted)]">最少关联数（高亮聚焦）</span>
                <span className="tabular-nums text-[var(--g-fg)]">{filters.minDegree}</span>
              </div>
              <input
                type="range"
                min={0}
                max={10}
                value={filters.minDegree}
                onChange={(e) => onChange({ ...filters, minDegree: Number(e.target.value) })}
                className="h-1.5 w-full cursor-pointer accent-[var(--g-fg)]"
              />
            </div>

            {/* Topics */}
            {availableTopics.length > 0 && (
              <div>
                <p className="mb-2 text-[11.5px] font-semibold text-[var(--g-muted)]">按主题聚焦</p>
                <div className="flex flex-wrap gap-1.5">
                  {availableTopics.slice(0, 14).map(([tp, count]) => {
                    const selected = filters.topics.includes(tp);
                    return (
                      <button
                        key={tp}
                        type="button"
                        onClick={() => toggleTopic(tp)}
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] transition-colors ${
                          selected
                            ? "bg-[var(--g-accent)] font-medium text-[var(--g-accent-fg)]"
                            : "bg-[var(--g-hover)] text-[var(--g-text)] hover:bg-[var(--g-active)]"
                        }`}
                      >
                        <span
                          className="inline-block size-2 rounded-full"
                          style={{ background: topicColors[tp] ?? "#888" }}
                        />
                        <span>{TOPIC_NAMES[tp] ?? tp}</span>
                        <span className="opacity-65 tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[var(--g-glass-border)] px-4 py-2.5 text-[12px]">
            <span className="tabular-nums text-[var(--g-muted)]">
              {matchedCount !== undefined ? `高亮 ${matchedCount} / ${totalCount} 节点` : `共 ${totalCount} 个节点`}
            </span>
            <button
              type="button"
              onClick={() => onChange({ ...DEFAULT_FILTERS })}
              className="rounded-lg px-2.5 py-1 text-[var(--g-fg)] hover:bg-[var(--g-hover)]"
            >
              重置筛选
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
