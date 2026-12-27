"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Graph from "graphology";
import louvain from "graphology-communities-louvain";
import {
  ArrowLeft,
  ChevronDown,
  GitFork,
  Moon,
  Network,
  Orbit,
  Route,
  Search,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { undash } from "@/lib/article";
import { readAiBase, readApiKey, readModelName } from "@/lib/ask";
import { GlobalSearchModal } from "@/components/graph/GlobalSearchModal";
import { GraphCanvas3D, type GraphCanvasHandle } from "@/components/graph/GraphCanvas3D";
import { GraphFilterPopover, hasActiveFilters } from "@/components/graph/GraphFilterPopover";
import {
  buildLocalLayout3D,
  buildModeLayout,
  buildPathTreeLayout,
  clearLayoutCache,
  deriveCooccurrenceEdges,
  findLocalShortestPath,
} from "@/components/graph/layout3d";
import { NodeInspectorDrawer } from "@/components/graph/NodeInspectorDrawer";
import { PathExplorerBar } from "@/components/graph/PathExplorerBar";
import {
  DEFAULT_FILTERS,
  type GraphFilterState,
  type GraphMode,
  type GraphPayload,
  type GraphTheme,
  type PathTree,
  type PositionedNode,
  type RawGraphEdge,
  type RawGraphNode,
} from "@/components/graph/types";
import "@/components/graph/graph-view.css";

const MODE_META: Record<GraphMode, { label: string; desc: string; icon: "orbit" | "sparkles" | "network" }> = {
  concepts: { label: "概念星图", desc: "高频概念与共现脉络，清爽 3D 星座", icon: "sparkles" },
  galaxy: { label: "全库星系", desc: "全部文章与概念按主题 3D 聚簇", icon: "orbit" },
  network: { label: "引用与作者", desc: "库内互相引用与同作者关系网", icon: "network" },
};

type LocalSession = {
  center: RawGraphNode;
  expanded: Set<string>;
  pinned: Set<string>;
};

export default function GraphPage() {
  const canvasRef = useRef<GraphCanvasHandle>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);

  const [payload, setPayload] = useState<GraphPayload | null>(null);
  const [reloadSig, setReloadSig] = useState(0);
  const [theme, setTheme] = useState<GraphTheme>("light");
  const [mode, setMode] = useState<GraphMode>("concepts");
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [headerGlass, setHeaderGlass] = useState(false);

  const [filters, setFilters] = useState<GraphFilterState>(DEFAULT_FILTERS);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [pickedIds, setPickedIds] = useState<string[]>([]);

  // Local branch-by-branch explorer state (Felidae LocalGraph semantics)
  const [localSession, setLocalSession] = useState<LocalSession | null>(null);
  const localPrevNodesRef = useRef<PositionedNode[]>([]);

  // Path explorer state
  const [pathActive, setPathActive] = useState(false);
  const [pathLoading, setPathLoading] = useState(false);
  const [pathTree, setPathTree] = useState<PathTree | null>(null);
  const [pathSource, setPathSource] = useState<"neo4j" | "local" | undefined>();

  // Entity extraction
  const [extracting, setExtracting] = useState(false);
  const [extractMsg, setExtractMsg] = useState<string | null>(null);

  // Load graph payload
  useEffect(() => {
    let cancelled = false;
    fetch("/api/graph")
      .then((r) => r.json())
      .then((j: GraphPayload) => {
        if (cancelled) return;
        setPayload(j.ok ? j : { ok: false, nodes: [], edges: [], progress: { extracted: 0, total: 0 } });
      })
      .catch(() => {
        if (!cancelled) setPayload({ ok: false, nodes: [], edges: [], progress: { extracted: 0, total: 0 } });
      });
    return () => {
      cancelled = true;
    };
  }, [reloadSig]);

  // Close mode menu on outside click
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) setModeMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [modeMenuOpen]);

  // Global keyboard shortcuts (Cmd/Ctrl+K search, Esc exit path/local/selection)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setModeMenuOpen(false);
        setFilterOpen(false);
        canvasRef.current?.startPreview();
        setSearchOpen(true);
        return;
      }
      if (e.key === "Escape") {
        if (searchOpen) return;
        if (pathActive) {
          setPathActive(false);
          setPathTree(null);
          setPickedIds([]);
        } else if (pickedIds.length > 0) {
          setPickedIds([]);
        } else if (selectedId) {
          setSelectedId(undefined);
        } else if (localSession) {
          setLocalSession(null);
          localPrevNodesRef.current = [];
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen, pathActive, pickedIds.length, selectedId, localSession]);

  // Precompute co-occurrence edges client-side so Concepts mode works with Neo4j or Postgres
  const coEdges = useMemo(() => {
    if (!payload?.ok || !payload.nodes.length) return [] as RawGraphEdge[];
    return deriveCooccurrenceEdges(payload.nodes, payload.edges, 2, 4);
  }, [payload]);

  const allNodesById = useMemo(() => {
    if (!payload?.ok) return new Map<string, RawGraphNode>();
    return new Map(payload.nodes.map((n) => [n.id, n]));
  }, [payload]);

  const allCombinedEdges = useMemo(() => {
    if (!payload?.ok) return [] as RawGraphEdge[];
    return [...payload.edges, ...coEdges];
  }, [payload, coEdges]);

  // Available topics for filter popover
  const availableTopics = useMemo(() => {
    if (!payload?.ok) return [] as [string, number][];
    const m = new Map<string, number>();
    for (const n of payload.nodes) {
      if (n.k === "a") {
        const k = n.s ?? "unsorted";
        m.set(k, (m.get(k) ?? 0) + 1);
      }
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [payload]);

  // Build base global 3D layout for current mode
  const globalLayout = useMemo(() => {
    if (!payload?.ok || !payload.nodes.length) return { nodes: [], links: [] };
    return buildModeLayout(payload, mode, coEdges);
  }, [payload, mode, coEdges]);

  // Build local branch-by-branch 3D layout when localSession is active
  const localLayout = useMemo(() => {
    if (!localSession || !payload?.ok) return null;
    const reachableNodes = new Map<string, RawGraphNode>([[localSession.center.id, localSession.center]]);
    for (const pid of localSession.pinned) {
      const n = allNodesById.get(pid);
      if (n) reachableNodes.set(pid, n);
    }
    const edgeMap = new Map<string, RawGraphEdge>();

    // Walk expanded branches reachable from center or pins
    const queue = [...reachableNodes.keys()];
    const visited = new Set<string>(queue);
    while (queue.length) {
      const id = queue.shift()!;
      if (!localSession.expanded.has(id)) continue;
      // Collect 1-hop neighbors (prefer co-occur + direct mentions + quotes + author, capped to 28 per branch)
      const branchEdges: RawGraphEdge[] = [];
      for (const e of allCombinedEdges) {
        if (e.s !== id && e.t !== id) continue;
        branchEdges.push(e);
      }
      // Prioritize co-occurrence & quotes & highest-degree entities
      branchEdges.sort((a, b) => {
        const rank = (k: RawGraphEdge["k"]) => (k === "cooccur" ? 3 : k === "quote" ? 2 : k === "entity" ? 1 : 0);
        return rank(b.k) - rank(a.k) || (b.w ?? 0) - (a.w ?? 0);
      });
      for (const e of branchEdges.slice(0, 28)) {
        const otherId = e.s === id ? e.t : e.s;
        const other = allNodesById.get(otherId);
        if (!other) continue;
        reachableNodes.set(otherId, other);
        const key = e.s < e.t ? `${e.s}|${e.t}|${e.k}` : `${e.t}|${e.s}|${e.k}`;
        edgeMap.set(key, e);
        if (!visited.has(otherId)) {
          visited.add(otherId);
          queue.push(otherId);
        }
      }
    }

    const built = buildLocalLayout3D(
      localSession.center.id,
      [...reachableNodes.values()],
      [...edgeMap.values()],
      localPrevNodesRef.current,
    );
    localPrevNodesRef.current = built.nodes;
    return built;
  }, [localSession, payload, allNodesById, allCombinedEdges]);

  const activeLayout = localLayout ?? globalLayout;

  // Apply edge-kind filter (for Galaxy/Network) cleanly
  const visibleLinks = useMemo(() => {
    if (localSession || mode === "concepts") return activeLayout.links;
    return activeLayout.links.filter((l) => filters.edgeKinds[l.kind]);
  }, [activeLayout.links, filters.edgeKinds, localSession, mode]);

  // Highlighted matched node set (Felidae-style non-destructive dim filtering!)
  const matchedIds = useMemo(() => {
    if (localSession || !hasActiveFilters(filters, mode)) return undefined;
    // If only communityMode is toggled (no actual subset filter), don't dim anything
    const hasSubsetFilter =
      filters.topics.length > 0 ||
      filters.minDegree > 0 ||
      (mode === "galaxy" && (!filters.kinds.a || !filters.kinds.e || filters.kinds.au));
    if (!hasSubsetFilter) return undefined;

    const topicSet = new Set(filters.topics);
    const matches = new Set<string>();
    for (const n of activeLayout.nodes) {
      if (mode === "galaxy" && !filters.kinds[n.k]) continue;
      if (n.deg < filters.minDegree) continue;
      if (topicSet.size > 0 && !topicSet.has(n.s ?? "unsorted")) continue;
      matches.add(n.id);
    }
    return matches;
  }, [activeLayout.nodes, filters, mode, localSession]);

  // Louvain community coloring
  const communityMap = useMemo(() => {
    if (!filters.communityMode || localSession || !activeLayout.nodes.length) return undefined;
    const g = new Graph({ multi: false, type: "undirected" });
    for (const n of activeLayout.nodes) g.addNode(n.id);
    for (const l of visibleLinks) {
      if (l.source.id !== l.target.id && !g.hasEdge(l.source.id, l.target.id)) {
        g.addEdge(l.source.id, l.target.id);
      }
    }
    try {
      louvain.assign(g, { resolution: 1 });
      const m = new Map<string, number>();
      g.forEachNode((id, attrs) => m.set(id, Number(attrs.community) || 0));
      return m;
    } catch {
      return undefined;
    }
  }, [filters.communityMode, localSession, activeLayout.nodes, visibleLinks]);

  const selectedNode = useMemo(
    () => (selectedId ? allNodesById.get(selectedId) ?? null : null),
    [selectedId, allNodesById],
  );

  const pickedNodes = useMemo(
    () => pickedIds.map((id) => allNodesById.get(id)).filter((n): n is RawGraphNode => Boolean(n)),
    [pickedIds, allNodesById],
  );

  // Enter Local branch-by-branch exploration
  const enterLocal = useCallback((node: RawGraphNode) => {
    setPathActive(false);
    setPathTree(null);
    setPickedIds([]);
    setSelectedId(undefined);
    localPrevNodesRef.current = [];
    setLocalSession({
      center: node,
      expanded: new Set([node.id]),
      pinned: new Set(),
    });
  }, []);

  // Toggle expand/collapse on a node inside Local mode
  const handleLocalToggle = useCallback((id: string) => {
    setLocalSession((prev) => {
      if (!prev) return null;
      const expanded = new Set(prev.expanded);
      if (expanded.has(id)) {
        if (id !== prev.center.id) expanded.delete(id);
      } else {
        expanded.add(id);
      }
      return { ...prev, expanded };
    });
  }, []);

  const handlePinToggle = useCallback((id: string) => {
    setLocalSession((prev) => {
      if (!prev || id === prev.center.id) return prev;
      const pinned = new Set(prev.pinned);
      if (pinned.has(id)) pinned.delete(id);
      else pinned.add(id);
      return { ...prev, pinned };
    });
  }, []);

  const togglePick = useCallback((id: string) => {
    setPickedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-3), id]));
  }, []);

  // Launch Canvas Path Exploration (tries Neo4j /api/graph/paths, falls back to client BFS)
  const startPathExploration = useCallback(async () => {
    if (pickedIds.length < 2 || !payload?.ok) return;
    const fromId = pickedIds[0]!;
    const toId = pickedIds[1]!;
    setSelectedId(undefined);
    setPathActive(true);
    setPathLoading(true);
    setPathTree(null);
    setPathSource(undefined);

    try {
      const res = await fetch(
        `/api/graph/paths?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}&depth=5`,
      );
      if (res.ok) {
        const j = (await res.json()) as {
          ok?: boolean;
          length?: number | null;
          nodes?: RawGraphNode[];
          rels?: string[];
        };
        if (j.ok && j.nodes && j.nodes.length > 0) {
          setPathSource("neo4j");
          setPathTree(buildPathTreeLayout(j.nodes, j.rels ?? [], activeLayout.nodes));
          setPathLoading(false);
          return;
        }
      }
    } catch {
      // Fall through to local BFS
    }

    const localRes = findLocalShortestPath(payload.nodes, allCombinedEdges, fromId, toId, 5);
    setPathSource("local");
    if (localRes && localRes.nodes.length > 0) {
      setPathTree(buildPathTreeLayout(localRes.nodes, localRes.rels, activeLayout.nodes));
    } else {
      setPathTree({ nodes: [], links: [], levels: new Map(), rootId: fromId, hops: [], unreachable: true });
    }
    setPathLoading(false);
  }, [pickedIds, payload, allCombinedEdges, activeLayout.nodes]);

  // Select a node from Search or Inspector Drawer (switches mode if node isn't in current view)
  const locateNodeById = useCallback(
    (id: string) => {
      const target = allNodesById.get(id);
      if (!target) return;
      const inCurrent = activeLayout.nodes.some((n) => n.id === id);
      if (!inCurrent && !localSession) {
        // Switch to Galaxy so every node in the library is present in 3D space
        setMode("galaxy");
        setFilters((f) => ({
          ...f,
          kinds: { ...f.kinds, [target.k]: true },
        }));
        setSelectedId(id);
        setTimeout(() => canvasRef.current?.focusNode(id), 80);
      } else {
        setSelectedId(id);
        canvasRef.current?.focusNode(id);
      }
    },
    [allNodesById, activeLayout.nodes, localSession],
  );

  // Batch entity extraction (moved cleanly into the mode dropdown so topbar stays minimal)
  const runEntityExtraction = async () => {
    if (!payload?.ok || extracting) return;
    setModeMenuOpen(false);
    setExtracting(true);
    setExtractMsg("正在抽取文章概念…");
    try {
      for (let i = 0; i < 120; i++) {
        const r = await fetch("/api/graph/entities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: readAiBase() || undefined,
            apiKey: readApiKey() || undefined,
            modelName: readModelName() || undefined,
          }),
          signal: AbortSignal.timeout(120_000),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) {
          setExtractMsg(j.error ?? "抽取失败，请检查模型密钥");
          return;
        }
        setExtractMsg(`已抽取 ${j.done} / ${j.total} 篇`);
        if (j.done >= j.total) break;
      }
      setExtractMsg("实体抽取完成");
      clearLayoutCache();
      setReloadSig((s) => s + 1);
      setTimeout(() => setExtractMsg(null), 3500);
    } catch {
      setExtractMsg("抽取中断或超时");
    } finally {
      setExtracting(false);
    }
  };

  const counts = useMemo(() => {
    if (!payload?.ok) return null;
    let a = 0;
    let e = 0;
    let au = 0;
    for (const n of payload.nodes) {
      if (n.k === "a") a++;
      else if (n.k === "e") e++;
      else au++;
    }
    return { a, e, au };
  }, [payload]);

  const signInNeeded = payload?.ok === false;
  const isEmpty = payload?.ok === true && payload.nodes.length === 0;
  const viewKey = localSession ? `local:${localSession.center.id}` : `mode:${mode}`;

  return (
    <main className="kg-root" data-graph-theme={theme}>
      {/* Full-viewport 3D WebGL2 + SVG Label Canvas */}
      <GraphCanvas3D
        ref={canvasRef}
        nodes={activeLayout.nodes}
        links={visibleLinks}
        viewKey={viewKey}
        theme={theme}
        selectedId={selectedId}
        pickedIds={pickedIds}
        matchedIds={matchedIds}
        communityMap={communityMap}
        isLocal={Boolean(localSession)}
        localCenterId={localSession?.center.id}
        pinnedIds={localSession?.pinned}
        pathTree={pathActive ? pathTree : null}
        disabled={searchOpen}
        onSelect={(id) => {
          setSelectedId(id);
          if (id && !localSession) canvasRef.current?.focusNode(id);
        }}
        onPickToggle={togglePick}
        onLocalToggle={handleLocalToggle}
        onPinToggle={handlePinToggle}
        onHeaderOverlap={setHeaderGlass}
      />

      {/* Top HUD: either Local Explorer HUD or Main Floating Glass Topbar */}
      {localSession ? (
        <header className="kg-local-hud">
          <div className="flex items-center gap-2 justify-self-start">
            <button
              type="button"
              onClick={() => {
                setLocalSession(null);
                localPrevNodesRef.current = [];
              }}
              className="kg-glass-btn"
            >
              <ArrowLeft size={15} />
              <span>返回完整图谱</span>
            </button>
          </div>
          <div className="flex flex-col items-center">
            <strong className="max-w-[44vw] truncate text-[14.5px] font-semibold text-[var(--g-fg)]">
              {undash(localSession.center.t)} · 局部探索
            </strong>
            <span className="text-[11.5px] text-[var(--g-muted)]">
              单击节点展开/收起分支 · Shift+右键固定 · 右键多选查路径
            </span>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              className="kg-glass-btn is-icon"
              title={theme === "dark" ? "切换纸墨浅色" : "切换暗夜星图"}
              aria-label="切换主题"
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
      ) : (
        <header className={`kg-topbar ${headerGlass || modeMenuOpen || filterOpen ? "has-glass" : ""}`}>
          {/* Left: Mode Switcher + Filter Popover */}
          <div className="kg-topbar-left">
            <div ref={modeMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setFilterOpen(false);
                  setModeMenuOpen((v) => !v);
                }}
                aria-expanded={modeMenuOpen}
                aria-haspopup="menu"
                className="kg-glass-btn"
              >
                {mode === "concepts" ? (
                  <Sparkles size={15} />
                ) : mode === "galaxy" ? (
                  <Orbit size={15} />
                ) : (
                  <Network size={15} />
                )}
                <span>{MODE_META[mode].label}</span>
                <ChevronDown
                  size={13}
                  className={`transition-transform duration-150 ${modeMenuOpen ? "rotate-180" : ""}`}
                />
              </button>

              {modeMenuOpen && (
                <div className="kg-popover kg-menu-list" role="menu">
                  {(["concepts", "galaxy", "network"] as GraphMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="menuitemradio"
                      aria-checked={mode === m}
                      onClick={() => {
                        setMode(m);
                        setModeMenuOpen(false);
                        setSelectedId(undefined);
                        setPathActive(false);
                        setPathTree(null);
                      }}
                      className={`kg-menu-item ${mode === m ? "is-selected" : ""}`}
                    >
                      <span className="shrink-0 text-[var(--g-muted)]">
                        {m === "concepts" ? <Sparkles size={15} /> : m === "galaxy" ? <Orbit size={15} /> : <Network size={15} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block">{MODE_META[m].label}</span>
                        <span className="kg-menu-desc">{MODE_META[m].desc}</span>
                      </span>
                    </button>
                  ))}

                  <div className="kg-menu-divider" />

                  <button
                    type="button"
                    disabled={extracting || !payload?.ok}
                    onClick={runEntityExtraction}
                    className="kg-menu-item disabled:opacity-45"
                  >
                    <GitFork size={15} className="shrink-0 text-[var(--g-muted)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block">{extracting ? "正在抽取实体…" : "抽取文章概念"}</span>
                      <span className="kg-menu-desc">
                        {payload?.ok
                          ? `已索引 ${payload.progress.extracted} / ${payload.progress.total} 篇`
                          : "需要登录"}
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </div>

            <GraphFilterPopover
              open={filterOpen}
              onToggle={() => {
                setModeMenuOpen(false);
                setFilterOpen((v) => !v);
              }}
              onClose={() => setFilterOpen(false)}
              mode={mode}
              theme={theme}
              filters={filters}
              onChange={setFilters}
              availableTopics={availableTopics}
              matchedCount={matchedIds?.size}
              totalCount={activeLayout.nodes.length}
            />
          </div>

          {/* Center: Clean Title & Subtle Library Telemetry */}
          <div className="kg-topbar-center">
            <span className="kg-brand-title">ORIVELL</span>
            <span className="kg-brand-sub">
              {extractMsg
                ? extractMsg
                : counts
                  ? `${activeLayout.nodes.length} 节点 · ${visibleLinks.length} 连线${payload?.engine ? ` · ${payload.engine === "neo4j" ? "Neo4j" : "Postgres"}` : ""}`
                  : "知识图谱"}
            </span>
          </div>

          {/* Right: Theme Toggle + Global Search (Cmd+K) + Back to Shelf */}
          <div className="kg-topbar-right">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              className="kg-glass-btn is-icon"
              title={theme === "dark" ? "切换纸墨浅色" : "切换暗夜星图"}
              aria-label="切换主题"
            >
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>

            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                setFilterOpen(false);
                canvasRef.current?.startPreview();
                setSearchOpen(true);
              }}
              className="kg-glass-btn"
              title="全局搜索 (Ctrl+K / ⌘K)"
            >
              <Search size={15} />
              <span className="hidden sm:inline">搜索</span>
              <kbd className="hidden rounded bg-[var(--g-hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--g-muted)] sm:inline">
                ⌘K
              </kbd>
            </button>

            <Link href="/" className="kg-glass-btn">
              <ArrowLeft size={15} />
              <span className="hidden sm:inline">书架</span>
            </Link>
          </div>
        </header>
      )}

      {/* Multi-select floating bottom action capsule (Felidae selection-actions) */}
      {!pathActive && pickedIds.length >= 2 && (
        <div className="kg-bottom-dock">
          <button type="button" onClick={startPathExploration} className="kg-action-pill">
            <Route size={15} />
            <span>关系路径探索</span>
            <span className="kg-badge">{pickedIds.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setPickedIds([])}
            aria-label="取消多选"
            className="kg-glass-btn is-icon"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Path Explorer Bottom Glass Card */}
      {pathActive && (
        <PathExplorerBar
          endpoints={pickedNodes.slice(0, 2)}
          pathTree={pathTree}
          loading={pathLoading}
          source={pathSource}
          onFocusNode={(id) => canvasRef.current?.focusNode(id)}
          onClose={() => {
            setPathActive(false);
            setPathTree(null);
            setPickedIds([]);
          }}
        />
      )}

      {/* Right Glass Inspector Drawer (resizable, overlays without shrinking canvas) */}
      {payload?.ok && selectedNode && !pathActive && !localSession && (
        <NodeInspectorDrawer
          node={selectedNode}
          payload={payload}
          coEdges={coEdges}
          theme={theme}
          isPicked={pickedIds.includes(selectedNode.id)}
          onClose={() => setSelectedId(undefined)}
          onSelectNode={locateNodeById}
          onEnterLocal={enterLocal}
          onTogglePick={togglePick}
        />
      )}

      {/* Global Command Search Modal with live 3D camera preview */}
      <GlobalSearchModal
        open={searchOpen}
        nodes={payload?.ok ? payload.nodes : []}
        onClose={() => {
          canvasRef.current?.endPreview(false);
          setSearchOpen(false);
        }}
        onPreview={(node) => {
          if (!node) {
            canvasRef.current?.previewNode(undefined);
            return;
          }
          if (activeLayout.nodes.some((n) => n.id === node.id)) {
            canvasRef.current?.previewNode(node.id);
          }
        }}
        onSelect={(node) => {
          canvasRef.current?.endPreview(true);
          setSearchOpen(false);
          locateNodeById(node.id);
        }}
      />

      {/* Empty / Sign-in States */}
      {!payload && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
          <div className="rounded-2xl border border-[var(--g-glass-border)] bg-[var(--g-glass-strong)] px-5 py-3.5 text-[13.5px] text-[var(--g-muted)] backdrop-blur-xl">
            正在构建三维知识图谱…
          </div>
        </div>
      )}
      {signInNeeded && (
        <div className="absolute inset-0 z-10 grid place-items-center">
          <div className="rounded-2xl border border-[var(--g-glass-border)] bg-[var(--g-glass-strong)] px-6 py-4 text-center text-[13.5px] text-[var(--g-text)] backdrop-blur-xl">
            登录后即可把书库展开成三维知识图谱。
            <div className="mt-3">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--g-accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--g-accent-fg)]"
              >
                前往书架登录
              </Link>
            </div>
          </div>
        </div>
      )}
      {isEmpty && (
        <div className="absolute inset-0 z-10 grid place-items-center">
          <div className="rounded-2xl border border-[var(--g-glass-border)] bg-[var(--g-glass-strong)] px-6 py-4 text-[13.5px] text-[var(--g-muted)] backdrop-blur-xl">
            书架还是空的，先导入一些文章吧。
          </div>
        </div>
      )}

      {/* Subtle Interaction Hint Strip */}
      {!selectedNode && !pathActive && !localSession && payload?.ok && payload.nodes.length > 0 && (
        <div className="kg-hint-strip">
          左键拖拽平移 · 右键/Shift 拖拽 3D 旋转 · 滚轮缩放 · 右键单击多选查路径 · ⌘K 搜索
        </div>
      )}
    </main>
  );
}
