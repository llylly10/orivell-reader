"use client";

import { useSyncExternalStore } from "react";

/**
 * Physical red-ribbon bookmarks placed in a book (one per article).
 * Kept in localStorage separately from synced shelf rows so toggling a ribbon
 * never touches the sync ledger.
 */
export type RibbonBookmark = {
  /** Block id anchored to the bookmarked spread. */
  blockId: string;
  /** 1-based page number when placed (display hint; re-resolved via blockId on reflow). */
  page: number;
  /** Progress ratio 0..1 when placed, used for positioning the ribbon along a cover's top edge. */
  pct: number;
  at: number;
};

export type RibbonMap = Record<string, RibbonBookmark>;

const KEY = "gloss:ribbons";
const EMPTY: RibbonMap = {};
const listeners = new Set<() => void>();
let cache: RibbonMap | null = null;

function read(): RibbonMap {
  if (cache) return cache;
  if (typeof window === "undefined") return EMPTY;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      cache = parsed as RibbonMap;
      return cache;
    }
  } catch {}
  cache = EMPTY;
  return cache;
}

function write(next: RibbonMap) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  listeners.forEach((l) => l());
}

export function setRibbonBookmark(articleId: string, mark: RibbonBookmark | null): void {
  const cur = read();
  if (!mark) {
    if (!(articleId in cur)) return;
    const next = { ...cur };
    delete next[articleId];
    write(next);
    return;
  }
  write({ ...cur, [articleId]: mark });
}

export function useRibbonBookmarks(): RibbonMap {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => EMPTY
  );
}

export function useRibbonBookmark(articleId: string): RibbonBookmark | null {
  const all = useRibbonBookmarks();
  return all[articleId] ?? null;
}
