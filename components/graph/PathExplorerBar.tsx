"use client";

import { ArrowRight, Route, X } from "lucide-react";
import { undash } from "@/lib/article";
import type { PathTree, RawGraphNode } from "./types";

const REL_LABELS: Record<string, string> = {
  MENTIONED_IN: "提及",
  entity: "提及",
  CO_OCCURS: "共现",
  cooccur: "共现",
  QUOTES: "引用",
  quote: "引用",
  BY: "作者",
  author: "作者",
};

type Props = {
  endpoints: RawGraphNode[];
  pathTree: PathTree | null;
  loading: boolean;
  source?: "neo4j" | "local";
  onFocusNode: (id: string) => void;
  onClose: () => void;
};

export function PathExplorerBar({ endpoints, pathTree, loading, source, onFocusNode, onClose }: Props) {
  return (
    <section className="kg-path-card" aria-label="关系路径探索">
      <div className="relative mb-2.5 flex items-center justify-center gap-2">
        <Route size={15} className="text-[var(--g-muted)]" />
        <strong className="text-[14px] font-semibold text-[var(--g-fg)]">关系路径探索</strong>
        {source && (
          <span className="rounded-full bg-[var(--g-hover)] px-2 py-0.5 text-[10.5px] text-[var(--g-muted)]">
            {source === "neo4j" ? "Neo4j 最短路" : "本地图遍历"}
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="退出路径探索"
          className="absolute right-0 flex size-7 items-center justify-center rounded-full bg-[var(--g-hover)] text-[var(--g-fg)] hover:bg-[var(--g-active)]"
        >
          <X size={14} />
        </button>
      </div>

      <p className="mb-2 text-center text-[12.5px] text-[var(--g-muted)]">
        {endpoints.map((n) => undash(n.t || n.id)).join("  ↔  ")}
      </p>

      {loading ? (
        <p className="py-2 text-center text-[12.5px] text-[var(--g-muted)]">正在计算最短关联路径…</p>
      ) : !pathTree || pathTree.unreachable ? (
        <p className="py-2 text-center text-[12.5px] text-[var(--g-muted)]">
          这两个节点在 5 跳以内没有找到直接路径。可以尝试先抽取更多文章的实体。
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
          {pathTree.nodes.map((n, idx) => (
            <span key={n.id} className="inline-flex items-center gap-1.5">
              {idx > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--g-muted)]">
                  <ArrowRight size={11} />
                  <span>{REL_LABELS[pathTree.hops[idx - 1]?.rel ?? ""] ?? pathTree.hops[idx - 1]?.rel}</span>
                  <ArrowRight size={11} />
                </span>
              )}
              <button
                type="button"
                onClick={() => onFocusNode(n.id)}
                className={`max-w-[180px] truncate rounded-xl px-2.5 py-1 text-[12px] transition-colors ${
                  idx === 0 || idx === pathTree.nodes.length - 1
                    ? "bg-[var(--g-accent)] font-medium text-[var(--g-accent-fg)]"
                    : "bg-[var(--g-hover)] text-[var(--g-fg)] hover:bg-[var(--g-active)]"
                }`}
              >
                {undash(n.t || n.id)}
              </button>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
