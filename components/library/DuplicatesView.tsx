"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Link2,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { TopBar } from "@/components/ui/TopBar";
import { undash } from "@/lib/article";
import { readAiBase, readApiKey, readModelName } from "@/lib/ask";
import type { DupGroup, DupItem, DupKind } from "@/lib/duplicates";
import { useT } from "@/lib/lang-context";
import { applySettings } from "@/lib/settings";
import { useStore } from "@/lib/store";
import { syncNow, watchShelf } from "@/lib/sync";
import { useViewer } from "@/lib/viewer";

type VerdictInfo = {
  verdict: string;
  reason: string;
  keepIds?: string[];
};

type RemovedEntry = {
  id: string;
  title: string;
  author: string;
  url: string;
  removedAt: string;
};

type TabKey = "all" | "content" | "media_quote" | "resource" | "short" | "dismissed" | "removed";
type AiFilter = "all" | "duplicate" | "variant";

const PAGE_STEP = 20;

export function DuplicatesView() {
  const t = useT();
  const { id: viewerId, loaded: viewerLoaded } = useViewer();
  const hydrate = useStore((s) => s.hydrate);

  const [scrolled, setScrolled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const [scanned, setScanned] = useState(0);
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [dismissedGroups, setDismissedGroups] = useState<DupGroup[]>([]);
  const [shortItems, setShortItems] = useState<DupItem[]>([]);
  const [recentlyRemoved, setRecentlyRemoved] = useState<RemovedEntry[]>([]);
  const [verdicts, setVerdicts] = useState<Record<string, VerdictInfo>>({});

  // Map: groupId -> Set of item IDs checked to KEEP
  const [keepMap, setKeepMap] = useState<Record<string, string[]>>({});
  // Expanded full-text item IDs
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  // Busy group IDs during API calls
  const [busyGroups, setBusyGroups] = useState<Record<string, boolean>>({});
  // Short-items selected for removal
  const [shortDropSet, setShortDropSet] = useState<Record<string, boolean>>({});
  const [shortBusy, setShortBusy] = useState(false);

  // Batch / single LLM judging
  const [judgingProgress, setJudgingProgress] = useState<{ done: number; total: number } | null>(null);
  const [judgingOne, setJudgingOne] = useState<Record<string, boolean>>({});
  const stopJudgeRef = useRef(false);

  // Undo toast banner
  const [undoState, setUndoState] = useState<{ ids: string[]; count: number } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Filters & pagination
  const [tab, setTab] = useState<TabKey>("all");
  const [aiFilter, setAiFilter] = useState<AiFilter>("all");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE_STEP);

  useEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
  }, [hydrate]);

  useEffect(() => watchShelf(), []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 2);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const r = await fetch("/api/duplicates");
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      const nextGroups: DupGroup[] = j.groups ?? [];
      const nextVerdicts: Record<string, VerdictInfo> = j.cachedVerdicts ?? {};
      setScanned(Number(j.scanned ?? 0));
      setGroups(nextGroups);
      setDismissedGroups(j.dismissedGroups ?? []);
      setShortItems(j.shortItems ?? []);
      setRecentlyRemoved(j.recentlyRemoved ?? []);
      setVerdicts(nextVerdicts);

      setKeepMap((prev) => {
        const out: Record<string, string[]> = {};
        for (const g of nextGroups) {
          const validIds = new Set(g.items.map((x) => x.id));
          const existing = prev[g.id]?.filter((id) => validIds.has(id));
          if (existing && existing.length > 0) {
            out[g.id] = existing;
          } else {
            const aiKeep = nextVerdicts[g.groupHash]?.keepIds?.filter((id) => validIds.has(id));
            out[g.id] = aiKeep && aiKeep.length > 0 ? aiKeep : g.recommendedKeepIds;
          }
        }
        return out;
      });
    } catch {
      setErr(t("dup.failed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!viewerLoaded) return;
    if (!viewerId) {
      setLoading(false);
      return;
    }
    void loadReport();
  }, [viewerLoaded, viewerId, loadReport]);

  // Reset pagination on filter/tab change
  useEffect(() => {
    setLimit(PAGE_STEP);
  }, [tab, aiFilter, q]);

  const kindLabel = useCallback(
    (k: DupKind) => {
      switch (k) {
        case "url":
          return t("dup.kindUrl");
        case "text":
          return t("dup.kindText");
        case "title":
          return t("dup.kindTitle");
        case "body_near":
          return t("dup.kindBodyNear");
        case "quote":
          return t("dup.kindQuote");
        case "media":
          return t("dup.kindMedia");
        case "repo":
          return t("dup.kindRepo");
        case "ext_url":
          return t("dup.kindExtUrl");
      }
    },
    [t]
  );

  const counts = useMemo(() => {
    let content = 0;
    let mediaQuote = 0;
    let resource = 0;
    for (const g of groups) {
      if (g.category === "content") content++;
      else if (g.category === "media_quote") mediaQuote++;
      else resource++;
    }
    return {
      all: groups.length,
      content,
      media_quote: mediaQuote,
      resource,
      short: shortItems.length,
      dismissed: dismissedGroups.length,
      removed: recentlyRemoved.length,
    };
  }, [groups, shortItems.length, dismissedGroups.length, recentlyRemoved.length]);

  const matchGroup = useCallback(
    (g: DupGroup) => {
      if (aiFilter !== "all") {
        const v = verdicts[g.groupHash]?.verdict;
        if (v !== aiFilter) return false;
      }
      const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
      if (!words.length) return true;
      const hay = [
        ...g.overlapItems,
        ...g.items.map((i) => `${i.title} ${i.author} ${i.url} ${i.excerpt}`),
      ]
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    },
    [q, aiFilter, verdicts]
  );

  const filteredGroups = useMemo(() => {
    const base =
      tab === "dismissed"
        ? dismissedGroups
        : tab === "content" || tab === "media_quote" || tab === "resource"
          ? groups.filter((g) => g.category === tab)
          : groups;
    return base.filter(matchGroup);
  }, [tab, groups, dismissedGroups, matchGroup]);

  const filteredShort = useMemo(() => {
    const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!words.length) return shortItems;
    return shortItems.filter((i) =>
      words.every((w) => `${i.title} ${i.author} ${i.url} ${i.excerpt}`.toLowerCase().includes(w))
    );
  }, [shortItems, q]);

  const toggleKeepItem = (groupId: string, itemId: string, fallback: string[]) => {
    setKeepMap((prev) => {
      const cur = new Set(prev[groupId] ?? fallback);
      if (cur.has(itemId)) cur.delete(itemId);
      else cur.add(itemId);
      return { ...prev, [groupId]: [...cur] };
    });
  };

  const setGroupKeep = (groupId: string, ids: string[]) => {
    setKeepMap((prev) => ({ ...prev, [groupId]: ids }));
  };

  const handleResolveGroup = async (g: DupGroup) => {
    const kept = keepMap[g.id] ?? g.recommendedKeepIds;
    const keptSet = new Set(kept);
    const droppedItems = g.items.filter((i) => !keptSet.has(i.id));
    if (kept.length === 0 || droppedItems.length === 0) return;

    setBusyGroups((b) => ({ ...b, [g.id]: true }));
    setErr(null);
    setToastMsg(null);
    try {
      const dropIds = droppedItems.map((i) => i.id);
      const r = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve", keep: kept, drop: dropIds }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      const nowIso = new Date().toISOString();
      const addedRemoved: RemovedEntry[] = droppedItems.map((i) => ({
        id: i.id,
        title: i.title || i.url,
        author: i.author,
        url: i.url,
        removedAt: nowIso,
      }));
      const dropIdSet = new Set(dropIds);
      setRecentlyRemoved((prev) => [
        ...addedRemoved,
        ...prev.filter((x) => !dropIdSet.has(x.id)),
      ]);

      // Remove resolved group & prune dropped items from any other group containing them
      setGroups((prev) =>
        prev
          .filter((x) => x.id !== g.id)
          .map((x) => {
            if (!x.items.some((i) => dropIdSet.has(i.id))) return x;
            const rem = x.items.filter((i) => !dropIdSet.has(i.id));
            return {
              ...x,
              items: rem,
              memberKey: rem.map((i) => i.id).sort().join(","),
              recommendedKeepIds: x.recommendedKeepIds.filter((id) => !dropIdSet.has(id)),
            };
          })
          .filter((x) => x.items.length >= 2)
      );
      setShortItems((prev) => prev.filter((i) => !dropIdSet.has(i.id)));
      setUndoState({ ids: dropIds, count: dropIds.length });
      syncNow();
    } catch {
      setErr(t("dup.failed"));
    } finally {
      setBusyGroups((b) => ({ ...b, [g.id]: false }));
    }
  };

  const handleDismissGroup = async (g: DupGroup) => {
    setBusyGroups((b) => ({ ...b, [g.id]: true }));
    setErr(null);
    try {
      const r = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", memberKey: g.memberKey }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      setGroups((prev) => prev.filter((x) => x.id !== g.id));
      setDismissedGroups((prev) => [g, ...prev.filter((x) => x.memberKey !== g.memberKey)]);
    } catch {
      setErr(t("dup.failed"));
    } finally {
      setBusyGroups((b) => ({ ...b, [g.id]: false }));
    }
  };

  const handleUndismissGroup = async (g: DupGroup) => {
    setBusyGroups((b) => ({ ...b, [g.id]: true }));
    setErr(null);
    try {
      const r = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undismiss", memberKey: g.memberKey }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      setDismissedGroups((prev) => prev.filter((x) => x.memberKey !== g.memberKey));
      setGroups((prev) => [g, ...prev]);
      setKeepMap((prev) => ({ ...prev, [g.id]: g.items.map((i) => i.id) }));
    } catch {
      setErr(t("dup.failed"));
    } finally {
      setBusyGroups((b) => ({ ...b, [g.id]: false }));
    }
  };

  const handleRestoreIds = async (ids: string[]) => {
    if (!ids.length) return;
    setErr(null);
    try {
      const r = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore", ids }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      const restoredIds: string[] = j.restored ?? ids;
      const restoredSet = new Set(restoredIds);
      setRecentlyRemoved((prev) => prev.filter((x) => !restoredSet.has(x.id)));
      setUndoState(null);
      setToastMsg(t("dup.restoredMsg", { n: String(restoredIds.length) }));
      syncNow();
      void loadReport();
    } catch {
      setErr(t("dup.failed"));
    }
  };

  const handleDropShortSelected = async () => {
    const dropIds = Object.keys(shortDropSet).filter((k) => shortDropSet[k]);
    if (!dropIds.length || shortBusy) return;
    setShortBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resolve", keep: [], drop: dropIds, allowDropAll: true }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr(j.error ? undash(String(j.error)) : t("dup.failed"));
        return;
      }
      const dropSet = new Set(dropIds);
      const nowIso = new Date().toISOString();
      const droppedObjs = shortItems
        .filter((i) => dropSet.has(i.id))
        .map((i) => ({
          id: i.id,
          title: i.title || i.url,
          author: i.author,
          url: i.url,
          removedAt: nowIso,
        }));
      setRecentlyRemoved((prev) => [...droppedObjs, ...prev.filter((x) => !dropSet.has(x.id))]);
      setShortItems((prev) => prev.filter((i) => !dropSet.has(i.id)));
      setShortDropSet({});
      setUndoState({ ids: dropIds, count: dropIds.length });
      syncNow();
    } catch {
      setErr(t("dup.failed"));
    } finally {
      setShortBusy(false);
    }
  };

  const runJudgeBatch = async (targets: DupGroup[], singleId?: string) => {
    if (!targets.length) return;
    if (singleId) setJudgingOne((s) => ({ ...s, [singleId]: true }));
    else {
      stopJudgeRef.current = false;
      setJudgingProgress({ done: 0, total: targets.length });
    }
    setErr(null);

    try {
      const baseUrl = readAiBase() || undefined;
      const apiKey = readApiKey() || undefined;
      const modelName = readModelName() || undefined;
      const CHUNK = 8;

      for (let i = 0; i < targets.length; i += CHUNK) {
        if (!singleId && stopJudgeRef.current) break;
        const slice = targets.slice(i, i + CHUNK);
        const r = await fetch("/api/duplicates/judge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl,
            apiKey,
            modelName,
            groups: slice.map((g) => ({
              kind: g.kind,
              overlap: g.overlapItems.slice(0, 3).join(", "),
              items: g.items.map((it) => ({
                id: it.id,
                title: it.title,
                opening: it.excerpt.slice(0, 160),
                author: it.author,
                words: it.bodyChars,
                imageCount: it.imageCount,
                role: it.role,
              })),
            })),
          }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) {
          setErr(j.error ? undash(String(j.error)) : t("dup.judgeFailed"));
          break;
        }
        const incoming: Record<string, VerdictInfo> = {};
        const keepUpdates: Record<string, string[]> = {};
        (j.verdicts ?? []).forEach(
          (v: { groupHash?: string; verdict: string; reason: string; keepIds?: string[] }, idx: number) => {
            const grp = slice[idx];
            if (!grp) return;
            const gh = v.groupHash || grp.groupHash;
            incoming[gh] = {
              verdict: v.verdict,
              reason: undash(String(v.reason ?? "")),
              keepIds: v.keepIds,
            };
            if (v.keepIds?.length) {
              const valid = new Set(grp.items.map((x) => x.id));
              const picked = v.keepIds.filter((id) => valid.has(id));
              if (picked.length) keepUpdates[grp.id] = picked;
            }
          }
        );
        setVerdicts((prev) => ({ ...prev, ...incoming }));
        if (Object.keys(keepUpdates).length) {
          setKeepMap((prev) => ({ ...prev, ...keepUpdates }));
        }
        if (!singleId) {
          setJudgingProgress({ done: Math.min(targets.length, i + slice.length), total: targets.length });
        }
      }
    } catch {
      setErr(t("dup.judgeFailed"));
    } finally {
      if (singleId) setJudgingOne((s) => ({ ...s, [singleId]: false }));
      else setJudgingProgress(null);
    }
  };

  const verdictBadgeStyle = (v: string) =>
    v === "duplicate"
      ? "bg-[#c0392b]/12 text-[#c0392b] border-[#c0392b]/25"
      : v === "variant"
        ? "bg-[#b07d2b]/12 text-[#b07d2b] border-[#b07d2b]/25"
        : v === "unrelated"
          ? "bg-[#3ba776]/12 text-[#3ba776] border-[#3ba776]/25"
          : "bg-sunk text-ink-3 border-rule";

  const verdictLabel = (v: string) =>
    v === "duplicate"
      ? t("dup.vDup")
      : v === "variant"
        ? t("dup.vVar")
        : v === "unrelated"
          ? t("dup.vUn")
          : t("dup.vUnknown");

  const unjudgedVisible = useMemo(
    () =>
      tab === "short" || tab === "removed" || tab === "dismissed"
        ? []
        : filteredGroups.slice(0, Math.max(limit, 30)).filter((g) => !verdicts[g.groupHash]),
    [tab, filteredGroups, limit, verdicts]
  );

  const hasAnyVerdict = Object.keys(verdicts).length > 0;
  const isGroupTab = tab === "all" || tab === "content" || tab === "media_quote" || tab === "resource" || tab === "dismissed";
  const shownGroups = filteredGroups.slice(0, limit);
  const shownShort = filteredShort.slice(0, limit * 2);
  const shortSelectedCount = Object.values(shortDropSet).filter(Boolean).length;

  return (
    <div className="library relative z-[1] min-h-dvh">
      <div className="lib-top" data-scrolled={scrolled || undefined}>
        <TopBar />
      </div>

      <main className="mx-auto w-full max-w-[1120px] px-4 pb-32 pt-6 sm:px-8">
        {/* Top header */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-[680px]">
            <Link
              href="/library"
              className="mb-2.5 inline-flex items-center gap-1.5 text-[13px] text-ink-3 transition-colors hover:text-ink"
            >
              <ArrowLeft size={14} /> {t("graph.back")}
            </Link>
            <h1 className="font-serif text-[clamp(26px,3.2vw,36px)] font-normal tracking-tight text-ink">
              {t("dup.pageTitle")}
            </h1>
            <p className="mt-1.5 text-[14px] leading-relaxed text-ink-3">{t("dup.pageSub")}</p>
            {viewerId && !loading && (
              <p className="mt-2 text-[12.5px] tabular-nums text-ink-4">
                {t("dup.summary", { scanned: String(scanned), groups: String(groups.length) })}
              </p>
            )}
          </div>

          {viewerId && (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {judgingProgress ? (
                <button
                  type="button"
                  onClick={() => {
                    stopJudgeRef.current = true;
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--rubric)]/40 bg-[var(--rubric)]/8 px-3.5 text-[13px] font-medium text-[var(--rubric)] transition-colors hover:bg-[var(--rubric)]/14"
                >
                  <X size={14} />
                  {t("dup.stopJudge", {
                    done: String(judgingProgress.done),
                    total: String(judgingProgress.total),
                  })}
                </button>
              ) : unjudgedVisible.length > 0 ? (
                <button
                  type="button"
                  onClick={() => void runJudgeBatch(unjudgedVisible)}
                  disabled={loading}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-rule-strong bg-[var(--bg-raised)] px-3.5 text-[13px] font-medium text-ink transition-colors hover:border-ink-3 disabled:opacity-40"
                >
                  <Sparkles size={14} className="text-[var(--rubric)]" />
                  {t("dup.judgeTab", { n: String(unjudgedVisible.length) })}
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => void loadReport()}
                disabled={loading}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-rule px-3.5 text-[13px] text-ink-2 transition-colors hover:border-ink-3 hover:bg-[var(--bg-raised)] hover:text-ink disabled:opacity-40"
              >
                <RefreshCw size={13.5} className={loading ? "animate-spin" : ""} />
                {loading ? t("dup.scanning") : t("dup.scan")}
              </button>
            </div>
          )}
        </div>

        {/* Auth gate */}
        {viewerLoaded && !viewerId && (
          <div className="rounded-2xl border border-rule bg-[var(--bg-raised)] p-8 text-center">
            <p className="text-[14.5px] text-ink-2">{t("dup.signIn")}</p>
            <Link
              href="/sign-in"
              className="mt-4 inline-flex h-9 items-center rounded-full bg-ink px-4 text-[13px] font-medium text-[var(--bg)]"
            >
              Sign in
            </Link>
          </div>
        )}

        {viewerId && (
          <>
            {/* Tabs + Search toolbar */}
            <div className="mb-5 space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "all", label: t("dup.tabAll"), n: counts.all },
                    { key: "content", label: t("dup.tabContent"), n: counts.content },
                    { key: "media_quote", label: t("dup.tabMediaQuote"), n: counts.media_quote },
                    { key: "resource", label: t("dup.tabResource"), n: counts.resource },
                    { key: "short", label: t("dup.tabShort"), n: counts.short },
                    { key: "dismissed", label: t("dup.tabDismissed"), n: counts.dismissed },
                    { key: "removed", label: t("dup.tabRemoved"), n: counts.removed },
                  ] as { key: TabKey; label: string; n: number }[]
                ).map((tb) => (
                  <button
                    key={tb.key}
                    type="button"
                    onClick={() => setTab(tb.key)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition-colors ${
                      tab === tb.key
                        ? "border-ink bg-ink font-medium text-[var(--bg)]"
                        : "border-rule bg-[var(--bg-raised)] text-ink-2 hover:border-ink-3 hover:text-ink"
                    }`}
                  >
                    <span>{tb.label}</span>
                    <span
                      className={`tabular-nums text-[11.5px] ${
                        tab === tb.key ? "opacity-80" : "text-ink-4"
                      }`}
                    >
                      {tb.n}
                    </span>
                  </button>
                ))}
              </div>

              {tab !== "removed" && (
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <label className="flex h-9 min-w-[240px] flex-1 max-w-[420px] items-center gap-2 rounded-full border border-rule bg-[var(--bg-raised)] px-3.5 text-[13px] text-ink focus-within:border-ink-3">
                    <Search size={14} className="shrink-0 text-ink-4" />
                    <input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder={t("dup.searchPlaceholder")}
                      className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-4"
                    />
                    {q && (
                      <button
                        type="button"
                        onClick={() => setQ("")}
                        className="text-ink-4 hover:text-ink"
                        aria-label={t("lib.clearSearch")}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </label>

                  {isGroupTab && hasAnyVerdict && (
                    <div className="flex items-center gap-1 rounded-full border border-rule bg-[var(--bg-raised)] p-0.5 text-[12px]">
                      {(
                        [
                          { k: "all", l: t("dup.filterAll") },
                          { k: "duplicate", l: t("dup.filterAiDup") },
                          { k: "variant", l: t("dup.filterAiVar") },
                        ] as { k: AiFilter; l: string }[]
                      ).map((f) => (
                        <button
                          key={f.k}
                          type="button"
                          onClick={() => setAiFilter(f.k)}
                          className={`rounded-full px-2.5 py-1 transition-colors ${
                            aiFilter === f.k
                              ? "bg-sunk font-medium text-ink"
                              : "text-ink-3 hover:text-ink"
                          }`}
                        >
                          {f.l}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {err && (
              <div className="mb-4 rounded-xl border border-[#c0392b]/30 bg-[#c0392b]/8 px-4 py-2.5 text-[13px] text-[#c0392b]">
                {err}
              </div>
            )}

            {toastMsg && (
              <div className="mb-4 flex items-center justify-between rounded-xl border border-[#3ba776]/30 bg-[#3ba776]/10 px-4 py-2.5 text-[13px] text-[#2d865e]">
                <span>{toastMsg}</span>
                <button type="button" onClick={() => setToastMsg(null)} className="opacity-70 hover:opacity-100">
                  <X size={14} />
                </button>
              </div>
            )}

            {/* Loading state */}
            {loading && (
              <div className="rounded-2xl border border-rule bg-[var(--bg-raised)] p-12 text-center text-[13.5px] text-ink-3">
                {t("dup.scanning")}
              </div>
            )}

            {/* GROUP TABS (all / content / media_quote / resource / dismissed) */}
            {!loading && isGroupTab && (
              <div className="space-y-5">
                {shownGroups.length === 0 ? (
                  <div className="rounded-2xl border border-rule bg-[var(--bg-raised)] p-12 text-center text-[13.5px] text-ink-3">
                    {tab === "dismissed" ? t("dup.emptyDismissed") : t("dup.none")}
                  </div>
                ) : (
                  shownGroups.map((g) => {
                    const keptIds = keepMap[g.id] ?? g.recommendedKeepIds;
                    const keptSet = new Set(keptIds);
                    const keepCount = g.items.filter((i) => keptSet.has(i.id)).length;
                    const dropCount = g.items.length - keepCount;
                    const v = verdicts[g.groupHash];
                    const busy = Boolean(busyGroups[g.id]);
                    const judgingThis = Boolean(judgingOne[g.id]);
                    const isDismissedView = tab === "dismissed";

                    const aiKeepMatchesCurrent =
                      !v?.keepIds?.length ||
                      (v.keepIds.length === keepCount && v.keepIds.every((id) => keptSet.has(id)));

                    return (
                      <section
                        key={g.id}
                        className="overflow-hidden rounded-2xl border border-rule bg-[var(--bg-raised)] shadow-[0_2px_10px_-6px_rgba(0,0,0,0.08)]"
                      >
                        {/* Group header: Why they matched ("哪部分是重复的") */}
                        <div className="border-b border-rule bg-sunk/45 px-4 py-3 sm:px-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {g.signals.map((sig) => (
                                <span
                                  key={sig.kind}
                                  className="inline-flex items-center gap-1 rounded-full border border-rule-strong bg-[var(--bg-raised)] px-2.5 py-0.5 text-[11.5px] font-medium text-ink-2"
                                >
                                  {sig.kind === "quote" ? (
                                    <Quote size={11} className="text-[var(--rubric)]" />
                                  ) : sig.kind === "media" ? (
                                    <ImageIcon size={11} className="text-[var(--rubric)]" />
                                  ) : sig.kind === "repo" || sig.kind === "ext_url" || sig.kind === "url" ? (
                                    <Link2 size={11} className="text-[var(--rubric)]" />
                                  ) : (
                                    <Layers size={11} className="text-[var(--rubric)]" />
                                  )}
                                  {kindLabel(sig.kind)}
                                  {sig.kind === "body_near" && sig.detail ? ` (${sig.detail})` : ""}
                                </span>
                              ))}

                              {v && (
                                <span
                                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${verdictBadgeStyle(v.verdict)}`}
                                >
                                  <Sparkles size={10.5} />
                                  {verdictLabel(v.verdict)}
                                </span>
                              )}
                            </div>

                            {!isDismissedView && (
                              <div className="flex items-center gap-1.5">
                                {v && !aiKeepMatchesCurrent && v.keepIds?.length ? (
                                  <button
                                    type="button"
                                    onClick={() => setGroupKeep(g.id, v.keepIds!)}
                                    className="rounded-full border border-rule px-2.5 py-0.5 text-[11.5px] text-ink-2 transition-colors hover:border-ink-3 hover:bg-[var(--bg-raised)] hover:text-ink"
                                  >
                                    {t("dup.applyAiPick")}
                                  </button>
                                ) : null}
                                {!v && (
                                  <button
                                    type="button"
                                    disabled={judgingThis}
                                    onClick={() => void runJudgeBatch([g], g.id)}
                                    className="inline-flex items-center gap-1 rounded-full border border-rule bg-[var(--bg-raised)] px-2.5 py-0.5 text-[11.5px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink disabled:opacity-40"
                                  >
                                    <Sparkles size={11} className="text-[var(--rubric)]" />
                                    {judgingThis ? t("dup.judging") : t("dup.judgeOne")}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Overlap details: shared links / repos / quoted tweet / shared images */}
                          {(g.overlapItems.length > 0 || g.sharedThumbs.length > 0) && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
                              <span className="font-medium text-ink-2">{t("dup.overlapLabel")}</span>
                              {g.overlapItems.map((ov) => {
                                const href = /^https?:\/\//i.test(ov) ? ov : `https://${ov}`;
                                return (
                                  <a
                                    key={ov}
                                    href={href}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex max-w-[340px] items-center gap-1 truncate rounded-md border border-rule bg-[var(--bg-raised)] px-2 py-0.5 font-mono text-[11.5px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink"
                                  >
                                    <span className="truncate">{ov.replace(/^https?:\/\//i, "")}</span>
                                    <ExternalLink size={10.5} className="shrink-0 opacity-60" />
                                  </a>
                                );
                              })}
                              {g.sharedThumbs.map((src) => (
                                <a
                                  key={src}
                                  href={src}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={t("dup.sharedImages")}
                                  className="block overflow-hidden rounded-md border border-rule bg-[var(--bg-raised)]"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={src}
                                    alt={t("dup.sharedImages")}
                                    loading="lazy"
                                    className="h-9 w-14 object-cover transition-transform hover:scale-105"
                                  />
                                </a>
                              ))}
                            </div>
                          )}

                          {/* AI explanation of angle differences */}
                          {v?.reason && (
                            <p className="mt-2 text-[12.5px] leading-relaxed text-ink-2">
                              {v.reason}
                            </p>
                          )}
                        </div>

                        {/* Side-by-side item comparison cards */}
                        <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 sm:p-5">
                          {g.items.map((it) => {
                            const kept = isDismissedView ? true : keptSet.has(it.id);
                            const expanded = Boolean(expandedIds[it.id]);
                            const notes = it.highlights + it.glosses;
                            const dateStr = it.addedAt
                              ? new Date(it.addedAt).toISOString().slice(0, 10)
                              : "";

                            return (
                              <div
                                key={it.id}
                                className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
                                  kept
                                    ? "border-ink/25 bg-[var(--bg)]"
                                    : "border-dashed border-rule bg-sunk/35 opacity-75"
                                }`}
                              >
                                <div>
                                  {/* Item top row: Keep/Remove checkbox + role & stats badges */}
                                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                    {!isDismissedView ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          toggleKeepItem(g.id, it.id, g.recommendedKeepIds)
                                        }
                                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium transition-colors ${
                                          kept
                                            ? "bg-ink text-[var(--bg)]"
                                            : "border border-[#c0392b]/35 bg-[#c0392b]/10 text-[#c0392b]"
                                        }`}
                                      >
                                        {kept ? <Check size={12} strokeWidth={2.5} /> : <Trash2 size={11.5} />}
                                        {kept ? t("dup.keepBadge") : t("dup.dropBadge")}
                                      </button>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-sunk px-2.5 py-0.5 text-[11.5px] font-medium text-ink-2">
                                        <Check size={11.5} /> {t("dup.keepBadge")}
                                      </span>
                                    )}

                                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-4">
                                      {it.role === "original" && (
                                        <span className="rounded bg-[var(--rubric)]/12 px-1.5 py-0.5 font-medium text-[var(--rubric)]">
                                          {t("dup.roleOriginal")}
                                        </span>
                                      )}
                                      {it.role === "quoter" && (
                                        <span className="rounded bg-sunk px-1.5 py-0.5 text-ink-3">
                                          {t("dup.roleQuoter")} · {t("dup.ownComment", { n: String(it.ownChars) })}
                                        </span>
                                      )}
                                      {notes > 0 && (
                                        <span className="rounded bg-[#b07d2b]/15 px-1.5 py-0.5 font-medium text-[#b07d2b]">
                                          {t("dup.notesCount", { n: String(notes) })}
                                        </span>
                                      )}
                                      <span className="tabular-nums">
                                        {t("dup.chars", { n: String(it.bodyChars) })}
                                      </span>
                                      {it.imageCount > 0 && (
                                        <span className="tabular-nums">
                                          · {t("dup.imgs", { n: String(it.imageCount) })}
                                        </span>
                                      )}
                                      {dateStr && <span className="tabular-nums">· {dateStr}</span>}
                                    </div>
                                  </div>

                                  {/* Author & Title */}
                                  {it.author && (
                                    <p className="mb-0.5 truncate text-[12px] font-medium text-ink-3">
                                      {it.author}
                                    </p>
                                  )}
                                  <h3
                                    className={`text-[14px] font-medium leading-snug ${
                                      kept ? "text-ink" : "text-ink-3 line-through"
                                    }`}
                                  >
                                    {it.title || it.url}
                                  </h3>

                                  {/* Content preview or full expanded paragraphs */}
                                  {expanded ? (
                                    <div className="mt-2.5 max-h-[340px] space-y-2 overflow-y-auto rounded-lg bg-sunk/50 p-2.5 text-[12.5px] leading-relaxed text-ink-2">
                                      {(it.paragraphs.length ? it.paragraphs : [it.excerpt]).map(
                                        (p, idx) => (
                                          <p key={idx} className="whitespace-pre-wrap break-words">
                                            {p}
                                          </p>
                                        )
                                      )}
                                      {it.thumbs.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5 pt-1">
                                          {it.thumbs.map((src) => (
                                            // eslint-disable-next-line @next/next/no-img-element
                                            <img
                                              key={src}
                                              src={src}
                                              alt=""
                                              loading="lazy"
                                              className="h-20 w-28 rounded border border-rule object-cover"
                                            />
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    it.excerpt && (
                                      <p className="mt-1.5 line-clamp-3 text-[12.5px] leading-relaxed text-ink-3">
                                        {it.excerpt}
                                      </p>
                                    )
                                  )}
                                </div>

                                {/* Bottom item links */}
                                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-rule/60 pt-2 text-[11.5px] text-ink-3">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedIds((e) => ({ ...e, [it.id]: !expanded }))
                                    }
                                    className="inline-flex items-center gap-1 transition-colors hover:text-ink"
                                  >
                                    {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                    {expanded ? t("dup.collapseText") : t("dup.expandText")}
                                  </button>

                                  <div className="flex items-center gap-3">
                                    <Link
                                      href={`/read/${it.id}`}
                                      target="_blank"
                                      className="inline-flex items-center gap-1 transition-colors hover:text-ink"
                                    >
                                      <BookOpen size={11.5} />
                                      {t("dup.openReader")}
                                    </Link>
                                    {it.url && (
                                      <a
                                        href={it.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 transition-colors hover:text-ink"
                                      >
                                        <ExternalLink size={11.5} />
                                        {t("dup.openSource")}
                                      </a>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Group action bar */}
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule bg-sunk/30 px-4 py-3 sm:px-5">
                          {isDismissedView ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleUndismissGroup(g)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-rule bg-[var(--bg-raised)] px-3.5 text-[12.5px] text-ink-2 transition-colors hover:border-ink-3 hover:text-ink disabled:opacity-40"
                            >
                              <RotateCcw size={12.5} />
                              {t("dup.undismiss")}
                            </button>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const best = [
                                      g.items[0].id,
                                      ...g.items
                                        .slice(1)
                                        .filter((x) => x.highlights + x.glosses > 0)
                                        .map((x) => x.id),
                                    ];
                                    setGroupKeep(g.id, best);
                                  }}
                                  className="rounded-full border border-rule bg-[var(--bg-raised)] px-2.5 py-1 text-[12px] text-ink-3 transition-colors hover:border-ink-3 hover:text-ink"
                                >
                                  {t("dup.keepBestOne")}
                                </button>
                                {dropCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setGroupKeep(
                                        g.id,
                                        g.items.map((i) => i.id)
                                      )
                                    }
                                    className="rounded-full border border-rule bg-[var(--bg-raised)] px-2.5 py-1 text-[12px] text-ink-3 transition-colors hover:border-ink-3 hover:text-ink"
                                  >
                                    {t("dup.selectAllKeep")}
                                  </button>
                                )}
                                {dropCount === 0 && (
                                  <span className="text-[12px] text-ink-4">
                                    {t("dup.allCheckedHint")}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleDismissGroup(g)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-rule-strong bg-[var(--bg-raised)] px-3.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-ink-3 hover:text-ink disabled:opacity-40"
                                >
                                  {t("dup.keepAllAngles")}
                                </button>

                                {dropCount > 0 && (
                                  <button
                                    type="button"
                                    disabled={busy || keepCount === 0}
                                    onClick={() => void handleResolveGroup(g)}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-4 text-[12.5px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90 disabled:opacity-40"
                                  >
                                    {keepCount === 0
                                      ? t("dup.needOneKeep")
                                      : t("dup.applyChoice", {
                                          keep: String(keepCount),
                                          drop: String(dropCount),
                                        })}
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </section>
                    );
                  })
                )}

                {filteredGroups.length > limit && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      onClick={() => setLimit((l) => l + PAGE_STEP)}
                      className="inline-flex h-9 items-center rounded-full border border-rule-strong bg-[var(--bg-raised)] px-5 text-[13px] font-medium text-ink transition-colors hover:border-ink-3"
                    >
                      {t("dup.loadMore", { n: String(filteredGroups.length - limit) })}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* SHORT / BLANK ITEMS TAB */}
            {!loading && tab === "short" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rule bg-[var(--bg-raised)] px-4 py-3 sm:px-5">
                  <p className="text-[13px] text-ink-2">{t("dup.shortHint")}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {shownShort.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...shortDropSet };
                          for (const it of shownShort) next[it.id] = true;
                          setShortDropSet(next);
                        }}
                        className="rounded-full border border-rule px-3 py-1 text-[12px] text-ink-2 hover:border-ink-3 hover:text-ink"
                      >
                        {t("dup.selectPageShort")}
                      </button>
                    )}
                    {shortSelectedCount > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShortDropSet({})}
                          className="rounded-full border border-rule px-3 py-1 text-[12px] text-ink-3 hover:text-ink"
                        >
                          {t("dup.clearShort")}
                        </button>
                        <button
                          type="button"
                          disabled={shortBusy}
                          onClick={() => void handleDropShortSelected()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#c0392b] px-3.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                        >
                          <Trash2 size={12.5} />
                          {t("dup.dropSelectedShort", { n: String(shortSelectedCount) })}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {shownShort.length === 0 ? (
                  <div className="rounded-2xl border border-rule bg-[var(--bg-raised)] p-12 text-center text-[13.5px] text-ink-3">
                    {t("dup.none")}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {shownShort.map((it) => {
                      const marked = Boolean(shortDropSet[it.id]);
                      return (
                        <div
                          key={it.id}
                          className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 transition-colors ${
                            marked
                              ? "border-[#c0392b]/40 bg-[#c0392b]/6"
                              : "border-rule bg-[var(--bg-raised)]"
                          }`}
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={marked}
                              onChange={() =>
                                setShortDropSet((s) => ({ ...s, [it.id]: !marked }))
                              }
                              className="mt-1 accent-[var(--rubric)]"
                            />
                            <div className="min-w-0 flex-1">
                              {it.author && (
                                <p className="truncate text-[12px] text-ink-3">{it.author}</p>
                              )}
                              <p className="truncate text-[13.5px] font-medium text-ink">
                                {it.title || it.url}
                              </p>
                              {it.excerpt && (
                                <p className="mt-1 line-clamp-2 text-[12px] text-ink-3">
                                  {it.excerpt}
                                </p>
                              )}
                              <div className="mt-2 flex items-center gap-3 text-[11.5px] text-ink-4">
                                <span>{t("dup.chars", { n: String(it.bodyChars) })}</span>
                                {it.imageCount > 0 && (
                                  <span>{t("dup.imgs", { n: String(it.imageCount) })}</span>
                                )}
                                <Link
                                  href={`/read/${it.id}`}
                                  target="_blank"
                                  onClick={(e) => e.stopPropagation()}
                                  className="hover:text-ink"
                                >
                                  {t("dup.openReader")} ↗
                                </Link>
                                {it.url && (
                                  <a
                                    href={it.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="hover:text-ink"
                                  >
                                    {t("dup.openSource")} ↗
                                  </a>
                                )}
                              </div>
                            </div>
                          </label>
                          {it.thumbs[0] && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={it.thumbs[0]}
                              alt=""
                              loading="lazy"
                              className="h-14 w-16 shrink-0 rounded-md border border-rule object-cover"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {filteredShort.length > shownShort.length && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      onClick={() => setLimit((l) => l + PAGE_STEP)}
                      className="inline-flex h-9 items-center rounded-full border border-rule-strong bg-[var(--bg-raised)] px-5 text-[13px] font-medium text-ink transition-colors hover:border-ink-3"
                    >
                      {t("dup.loadMore", { n: String(filteredShort.length - shownShort.length) })}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* RECENTLY REMOVED TAB (Undo / Restore anytime) */}
            {!loading && tab === "removed" && (
              <div className="space-y-3">
                {recentlyRemoved.length === 0 ? (
                  <div className="rounded-2xl border border-rule bg-[var(--bg-raised)] p-12 text-center text-[13.5px] text-ink-3">
                    {t("dup.emptyRemoved")}
                  </div>
                ) : (
                  recentlyRemoved.map((rm) => (
                    <div
                      key={rm.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule bg-[var(--bg-raised)] px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-ink">
                          {rm.title}
                        </p>
                        <p className="mt-0.5 truncate text-[12px] text-ink-3">
                          {[rm.author, rm.url].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRestoreIds([rm.id])}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-rule-strong bg-[var(--bg)] px-3.5 text-[12.5px] font-medium text-ink transition-colors hover:border-ink-3"
                      >
                        <RotateCcw size={12.5} />
                        {t("dup.restoreOne")}
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Floating Undo Toast */}
      {undoState && (
        <div className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-rule-strong bg-ink px-4 py-2.5 text-[13px] text-[var(--bg)] shadow-lg">
          <span>{t("dup.undoBanner", { n: String(undoState.count) })}</span>
          <button
            type="button"
            onClick={() => void handleRestoreIds(undoState.ids)}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--bg)] px-3 py-1 text-[12px] font-semibold text-ink transition-opacity hover:opacity-90"
          >
            <RotateCcw size={11.5} />
            {t("dup.undoBtn")}
          </button>
          <button
            type="button"
            onClick={() => setUndoState(null)}
            className="opacity-70 hover:opacity-100"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
