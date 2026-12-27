"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Compass, Maximize2, Minus, Plus } from "lucide-react";
import { undash } from "@/lib/article";
import { GraphCamera3D } from "./camera3d";
import { measureLabelWidth, placeScreenLabels, type ScreenLabelCandidate } from "./labels";
import { createGraphRenderer3D, type GraphRenderer3D } from "./renderer3d";
import { createNodeTransition, hitTestProjected, projectGraphScene } from "./scene3d";
import type { GraphTheme, PathTree, PositionedLink, PositionedNode } from "./types";

export type GraphCanvasHandle = {
  fit: (animate?: boolean) => void;
  focusNode: (id: string) => void;
  startPreview: () => void;
  previewNode: (id?: string) => void;
  endPreview: (commit?: boolean) => void;
  zoomBy: (factor: number) => void;
};

type Props = {
  nodes: PositionedNode[];
  links: PositionedLink[];
  viewKey: string;
  theme: GraphTheme;
  selectedId?: string;
  pickedIds: string[];
  matchedIds?: Set<string>;
  communityMap?: Map<string, number>;
  isLocal?: boolean;
  localCenterId?: string;
  pinnedIds?: Set<string>;
  pathTree?: PathTree | null;
  disabled?: boolean;
  onSelect: (id?: string) => void;
  onPickToggle: (id: string) => void;
  onLocalToggle?: (id: string) => void;
  onPinToggle?: (id: string) => void;
  onHeaderOverlap?: (overlaps: boolean) => void;
};

const LABEL_PALETTE = {
  dark: {
    text: "#d4d1c9",
    major: "#f5f4ef",
    active: "#ffffff",
    stroke: "#08080a",
    leader: "rgba(110, 108, 102, 0.55)",
    ring: "#f7f6f2",
  },
  light: {
    text: "#3a352e",
    major: "#1d1b18",
    active: "#11100e",
    stroke: "#f6f3ec",
    leader: "rgba(138, 131, 119, 0.55)",
    ring: "#1d1b18",
  },
} as const;

export const GraphCanvas3D = forwardRef<GraphCanvasHandle, Props>(function GraphCanvas3D(
  {
    nodes,
    links,
    viewKey,
    theme,
    selectedId,
    pickedIds,
    matchedIds,
    communityMap,
    isLocal = false,
    localCenterId,
    pinnedIds,
    pathTree,
    disabled = false,
    onSelect,
    onPickToggle,
    onLocalToggle,
    onPinToggle,
    onHeaderOverlap,
  },
  ref,
) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelCanvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<GraphRenderer3D | null>(null);

  const sizeRef = useRef({ w: 1200, h: 800 });
  const hoveredIdRef = useRef<string | undefined>(undefined);
  const previewedIdRef = useRef<string | undefined>(undefined);
  const draggingRef = useRef(false);
  const [autoOrbit, setAutoOrbit] = useState(false);

  const nodesRef = useRef<PositionedNode[]>(nodes);
  const linksRef = useRef<PositionedLink[]>(links);
  const prevNodesRef = useRef<PositionedNode[]>([]);
  const prevViewKeyRef = useRef<string>("");
  const scenePointsRef = useRef<ReturnType<typeof projectGraphScene>["points"]>([]);
  const restorePreviewRef = useRef<((animate?: boolean) => void) | null>(null);
  const pathElapsedRef = useRef<number>(9999);
  const pathStartRef = useRef<number>(0);
  const pathFromRef = useRef<Map<string, { x: number; y: number; z: number }>>(new Map());
  const idleTimerRef = useRef<number>(0);
  const transitionRafRef = useRef<number>(0);
  const pathRafRef = useRef<number>(0);
  const dirtyRafRef = useRef<number>(0);
  const headerOverlapRef = useRef(false);

  const pickedSet = useMemo(() => new Set(pickedIds), [pickedIds]);

  // Latest props in a ref so the 60fps render loop never causes React re-renders
  const stateRef = useRef({
    theme,
    selectedId,
    pickedSet,
    matchedIds,
    communityMap,
    isLocal,
    localCenterId,
    pinnedIds,
    pathTree,
    disabled,
    autoOrbit,
  });
  stateRef.current = {
    theme,
    selectedId,
    pickedSet,
    matchedIds,
    communityMap,
    isLocal,
    localCenterId,
    pinnedIds,
    pathTree,
    disabled,
    autoOrbit,
  };

  // Adjacency map for fast focus-neighborhood lookup
  const adjMap = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const activeLinks = pathTree && !pathTree.unreachable ? pathTree.links : links;
    for (const l of activeLinks) {
      const a = m.get(l.source.id) ?? m.set(l.source.id, new Set()).get(l.source.id)!;
      a.add(l.target.id);
      const b = m.get(l.target.id) ?? m.set(l.target.id, new Set()).get(l.target.id)!;
      b.add(l.source.id);
    }
    return m;
  }, [links, pathTree]);
  const adjRef = useRef(adjMap);
  adjRef.current = adjMap;

  const scheduleIdleOrbit = useCallback(() => {
    window.clearTimeout(idleTimerRef.current);
    cameraRef.current?.pauseIdleOrbit();
    if (!stateRef.current.autoOrbit) return;
    idleTimerRef.current = window.setTimeout(() => {
      const st = stateRef.current;
      if (
        !st.autoOrbit ||
        st.disabled ||
        hoveredIdRef.current ||
        st.selectedId ||
        previewedIdRef.current ||
        st.pickedSet.size > 0 ||
        st.pathTree ||
        st.isLocal
      ) {
        return;
      }
      cameraRef.current?.startIdleOrbit();
    }, 3500);
  }, []);

  // Draw one frame directly to WebGL2 + 2D label canvas (ZERO React setState!)
  const paintFrame = useCallback(() => {
    dirtyRafRef.current = 0;
    const cam = cameraRef.current;
    const renderer = rendererRef.current;
    if (!cam || !renderer) return;

    const st = stateRef.current;
    const { w, h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;

    let drawNodes = nodesRef.current;
    let drawLinks = linksRef.current;
    let intensityFn: ((id: string) => number) | undefined;

    if (st.pathTree && !st.pathTree.unreachable) {
      const elapsed = pathElapsedRef.current;
      const transitionMs = 360;
      const stepMs = 190;
      const p = Math.min(1, elapsed / transitionMs);
      const rem = (1 - p) ** 3;
      const pt = st.pathTree;
      intensityFn = (id: string) => {
        const lvl = pt.levels.get(id);
        if (lvl === undefined) return 1 - p;
        const lit = Math.min(1, Math.max(0, (elapsed - transitionMs) / stepMs - lvl));
        return 0.25 + 0.75 * lit;
      };
      if (rem > 0.001) {
        const animNodes = pt.nodes.map((n) => {
          const from = pathFromRef.current.get(n.id);
          if (!from) return n;
          return {
            ...n,
            x: n.x + (from.x - n.x) * rem,
            y: n.y + (from.y - n.y) * rem,
            z: from.z * rem,
          };
        });
        const animById = new Map(animNodes.map((n) => [n.id, n]));
        drawNodes = animNodes;
        drawLinks = pt.links.map((l) => ({
          ...l,
          source: animById.get(l.source.id) ?? l.source,
          target: animById.get(l.target.id) ?? l.target,
        }));
      } else {
        drawNodes = pt.nodes;
        drawLinks = pt.links;
      }
    }

    const activeId = previewedIdRef.current ?? hoveredIdRef.current ?? st.selectedId;
    const connectedIds = new Set<string>(st.pickedSet);
    if (st.pathTree && !st.pathTree.unreachable) {
      for (const id of st.pathTree.levels.keys()) connectedIds.add(id);
    } else if (activeId) {
      connectedIds.add(activeId);
      for (const nId of adjRef.current.get(activeId) ?? []) connectedIds.add(nId);
    }

    const scene = projectGraphScene({
      camera: cam,
      nodes: drawNodes,
      links: drawLinks,
      width: w,
      height: h,
      theme: st.theme,
      activeId,
      connectedIds,
      pickedIds: st.pickedSet,
      matchedIds: st.pathTree ? undefined : st.matchedIds,
      communityMap: st.pathTree ? undefined : st.communityMap,
      intensity: intensityFn,
      centerId: st.isLocal ? st.localCenterId : undefined,
      pinnedIds: st.isLocal ? st.pinnedIds : undefined,
    });

    scenePointsRef.current = scene.points;
    renderer.draw(w, h, scene.points, scene.edges, scene.hasActive, cam.focus, scene.blurScale, 1);

    // Header glass trigger (only fires callback on boolean edge change)
    let overlapsTop = false;
    for (let i = 0; i < scene.points.length; i++) {
      const p = scene.points[i]!;
      if (p.nodeOpacity > 0.15 && p.y - p.node.radius * p.scale < 72) {
        overlapsTop = true;
        break;
      }
    }
    if (overlapsTop !== headerOverlapRef.current) {
      headerOverlapRef.current = overlapsTop;
      onHeaderOverlap?.(overlapsTop);
    }

    // Draw markers + collision-free labels on dedicated 2D Canvas overlay (zero React/SVG overhead!)
    const lCanvas = labelCanvasRef.current;
    if (!lCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    if (lCanvas.width !== cw || lCanvas.height !== ch) {
      lCanvas.width = cw;
      lCanvas.height = ch;
    }
    const ctx = lCanvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pal = LABEL_PALETTE[st.theme];

    // 1) Ring markers for picked / pinned / local-center
    ctx.strokeStyle = pal.ring;
    ctx.lineWidth = 2;
    for (let i = 0; i < scene.points.length; i++) {
      const p = scene.points[i]!;
      const isPicked = st.pickedSet.has(p.node.id);
      const isPinned = Boolean(st.isLocal && st.pinnedIds?.has(p.node.id));
      const isCenter = Boolean(st.isLocal && st.localCenterId === p.node.id);
      if (!isPicked && !isPinned && !isCenter) continue;
      ctx.setLineDash(isPinned && !isPicked && !isCenter ? [3, 4] : []);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.node.radius * p.scale + 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 2) Label candidates
    const zoom = scene.zoom;
    const isPath = Boolean(st.pathTree && !st.pathTree.unreachable);
    const candidates: ScreenLabelCandidate[] = [];
    for (let i = 0; i < scene.points.length; i++) {
      const p = scene.points[i]!;
      const n = p.node;
      const screenR = n.radius * p.scale;
      const isActive = n.id === activeId || st.pickedSet.has(n.id) || (st.isLocal && n.id === st.localCenterId);
      const isConn = connectedIds.has(n.id);
      const isHub = n.k === "e" && (n.radius >= 12 || (n.n ?? 0) >= 4);
      const isMatched = Boolean(st.matchedIds?.has(n.id));
      const visible =
        isPath ||
        isActive ||
        isConn ||
        isHub ||
        (st.isLocal && screenR >= 3.2) ||
        screenR >= 9 ||
        (zoom >= 1.25 && screenR >= 4.5) ||
        (zoom >= 1.9 && screenR >= 2.8);
      if (!visible) continue;

      const rawText = undash(n.t || n.id);
      const text = rawText.length > 26 ? rawText.slice(0, 25) + "…" : rawText;
      const major = n.k === "e" || isActive || isPath;
      const fontSize = major ? 13 : 11.5;
      const muted = Boolean((activeId && !isConn && !isActive) || (st.matchedIds && !isMatched && !isActive));
      const baseOp = Math.min(1, p.opacity * 1.15) * (1 - p.blur * 0.08);
      const opacity = muted ? baseOp * 0.16 : baseOp;
      if (opacity < 0.05) continue;

      const priority = isActive
        ? 100
        : isPath
          ? 92
          : isConn
            ? 75
            : isMatched
              ? 68
              : isHub
                ? 50 + Math.min(20, n.deg)
                : n.k === "e"
                  ? 35 + Math.min(14, n.deg)
                  : 15 + Math.min(18, n.deg);

      candidates.push({
        id: n.id,
        x: p.x,
        y: p.y,
        radius: screenR,
        text,
        major,
        active: isActive,
        muted,
        opacity,
        width: measureLabelWidth(text, fontSize, major ? 600 : 500),
        fontSize,
        priority,
        maxOffset: isPath ? 30 : 44,
      });
    }

    const reserved = [
      { x: 16, y: h - 184, width: 58, height: 174 },
      { x: 0, y: 0, width: w, height: 64 },
    ];
    if (isPath || st.pickedSet.size >= 2) {
      reserved.push({ x: w / 2 - 260, y: h - 150, width: 520, height: 145 });
    }
    const maxLabels = isPath ? 24 : st.isLocal ? 56 : zoom > 1.8 ? 58 : 42;
    const placed = placeScreenLabels(candidates, w, h, reserved, maxLabels);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    for (let i = 0; i < placed.length; i++) {
      const lbl = placed[i]!;
      ctx.globalAlpha = lbl.opacity;

      if (lbl.leader) {
        const dx = lbl.centerX - lbl.nodeX;
        const dy = lbl.centerY - lbl.nodeY;
        const d = Math.hypot(dx, dy) || 1;
        const frac = (lbl.nodeRadius + 4) / d;
        ctx.strokeStyle = pal.leader;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(lbl.nodeX + dx * frac, lbl.nodeY + dy * frac);
        ctx.lineTo(lbl.centerX, lbl.centerY);
        ctx.stroke();
      }

      const font = lbl.major
        ? '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
        : '500 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.font = font;
      ctx.strokeStyle = pal.stroke;
      ctx.lineWidth = 4.5;
      ctx.strokeText(lbl.text, lbl.centerX, lbl.centerY);
      ctx.fillStyle = lbl.active ? pal.active : lbl.major ? pal.major : pal.text;
      ctx.fillText(lbl.text, lbl.centerX, lbl.centerY);
    }
    ctx.globalAlpha = 1;
  }, [onHeaderOverlap]);

  const paintRef = useRef(paintFrame);
  paintRef.current = paintFrame;

  const requestPaint = useCallback(() => {
    if (dirtyRafRef.current) return;
    dirtyRafRef.current = requestAnimationFrame(() => paintRef.current());
  }, []);

  const cameraRef = useRef<GraphCamera3D | null>(null);
  if (!cameraRef.current) {
    cameraRef.current = new GraphCamera3D(
      () => paintRef.current(),
      () => {},
    );
  }

  // Initialize WebGL2 renderer and ResizeObserver
  useEffect(() => {
    const canvas = canvasRef.current;
    const surface = surfaceRef.current;
    if (!canvas || !surface) return;

    rendererRef.current = createGraphRenderer3D(canvas, stateRef.current.theme);
    const updateSize = () => {
      const w = surface.clientWidth || window.innerWidth;
      const h = surface.clientHeight || window.innerHeight;
      sizeRef.current = { w, h };
      cameraRef.current?.resize(w, h, 72);
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(surface);

    const onLost = (e: Event) => {
      e.preventDefault();
      rendererRef.current = null;
    };
    const onRestored = () => {
      rendererRef.current = createGraphRenderer3D(canvas, stateRef.current.theme);
      requestPaint();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    return () => {
      ro.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      window.clearTimeout(idleTimerRef.current);
      cancelAnimationFrame(transitionRafRef.current);
      cancelAnimationFrame(pathRafRef.current);
      cancelAnimationFrame(dirtyRafRef.current);
      cameraRef.current?.cancel();
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [requestPaint]);

  // Update WebGL theme palette
  useEffect(() => {
    rendererRef.current?.setTheme(theme);
    requestPaint();
  }, [theme, requestPaint]);

  // Sync incoming nodes/links + handle smooth transitions & camera fit
  useEffect(() => {
    cancelAnimationFrame(transitionRafRef.current);
    const prev = prevNodesRef.current;
    const switched = prevViewKeyRef.current !== viewKey;
    prevViewKeyRef.current = viewKey;
    nodesRef.current = nodes;
    linksRef.current = links;

    const cam = cameraRef.current;
    if (!cam) return;
    cam.setSubjects(nodes);

    if (nodes.length === 0) {
      requestPaint();
      return;
    }

    const moves = !switched && prev.length > 0 ? createNodeTransition(prev, nodes) : [];
    if (switched || prev.length === 0) {
      cam.fit(nodes, prev.length > 0);
    } else if (isLocal && prev.length !== nodes.length) {
      cam.fit(nodes, true);
    }

    if (moves.length > 0) {
      const start = performance.now();
      const dur = 360;
      const tick = (now: number) => {
        const t = Math.min(1, (now - start) / dur);
        const rem = (1 - t) ** 3;
        for (const m of moves) {
          m.node.x = m.end.x + (m.start.x - m.end.x) * rem;
          m.node.y = m.end.y + (m.start.y - m.end.y) * rem;
          m.node.z = m.end.z + (m.start.z - m.end.z) * rem;
        }
        paintRef.current();
        if (t < 1) transitionRafRef.current = requestAnimationFrame(tick);
      };
      transitionRafRef.current = requestAnimationFrame(tick);
    } else {
      requestPaint();
    }

    prevNodesRef.current = nodes.map((n) => ({ ...n }));
    scheduleIdleOrbit();
  }, [nodes, links, viewKey, isLocal, requestPaint, scheduleIdleOrbit]);

  // Animate Path Explorer entrance & hop-by-hop lighting
  useEffect(() => {
    cancelAnimationFrame(pathRafRef.current);
    const cam = cameraRef.current;
    if (!cam) return;

    if (!pathTree || pathTree.unreachable) {
      cam.setSubjects(nodesRef.current);
      if (nodesRef.current.length) cam.fit(nodesRef.current, true);
      requestPaint();
      return;
    }

    pathFromRef.current = new Map(nodesRef.current.map((n) => [n.id, { x: n.x, y: n.y, z: n.z }]));
    cam.setSubjects(pathTree.nodes);
    cam.fit(pathTree.nodes, true);

    const totalMs = 360 + (pathTree.nodes.length + 1) * 190;
    pathStartRef.current = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - pathStartRef.current);
      pathElapsedRef.current = elapsed;
      paintRef.current();
      if (elapsed < totalMs) pathRafRef.current = requestAnimationFrame(tick);
    };
    pathRafRef.current = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(pathRafRef.current);
  }, [pathTree, requestPaint]);

  // Repaint on React prop changes (selection, filters, community, pins)
  useEffect(() => {
    const cam = cameraRef.current;
    if (cam) {
      const focusTargetId = previewedIdRef.current ?? selectedId;
      const focusNode = focusTargetId ? nodesRef.current.find((n) => n.id === focusTargetId) : undefined;
      cam.focusOn(focusNode);
    }
    requestPaint();
  }, [selectedId, pickedIds, matchedIds, communityMap, pinnedIds, requestPaint]);

  // Idle orbit toggle
  useEffect(() => {
    if (!autoOrbit) {
      window.clearTimeout(idleTimerRef.current);
      cameraRef.current?.stopIdleOrbit();
    } else {
      scheduleIdleOrbit();
    }
  }, [autoOrbit, scheduleIdleOrbit]);

  // Imperative API for parent & GlobalSearch live preview
  useImperativeHandle(
    ref,
    () => ({
      fit(animate = true) {
        const list =
          stateRef.current.pathTree && !stateRef.current.pathTree.unreachable
            ? stateRef.current.pathTree.nodes
            : nodesRef.current;
        cameraRef.current?.fit(list, animate);
        scheduleIdleOrbit();
      },
      focusNode(id: string) {
        const node = nodesRef.current.find((n) => n.id === id);
        if (!node || !cameraRef.current) return;
        const nbrIds = adjRef.current.get(id);
        const context = nbrIds ? nodesRef.current.filter((n) => nbrIds.has(n.id)) : [];
        cameraRef.current.locate(node, context);
        scheduleIdleOrbit();
      },
      startPreview() {
        restorePreviewRef.current = cameraRef.current?.captureView() ?? null;
      },
      previewNode(id?: string) {
        if (!id) {
          previewedIdRef.current = undefined;
          restorePreviewRef.current?.(true);
          requestPaint();
          return;
        }
        const node = nodesRef.current.find((n) => n.id === id);
        if (!node || !cameraRef.current) return;
        previewedIdRef.current = id;
        const nbrIds = adjRef.current.get(id);
        const context = nbrIds ? nodesRef.current.filter((n) => nbrIds.has(n.id)) : [];
        cameraRef.current.locate(node, context);
        requestPaint();
      },
      endPreview(commit = false) {
        if (!commit) restorePreviewRef.current?.(true);
        previewedIdRef.current = undefined;
        restorePreviewRef.current = null;
        requestPaint();
      },
      zoomBy(factor: number) {
        cameraRef.current?.zoomBy(factor, undefined, undefined, undefined, nodesRef.current);
        scheduleIdleOrbit();
      },
    }),
    [requestPaint, scheduleIdleOrbit],
  );

  // Non-passive wheel listener for smooth cursor-ray zooming
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (stateRef.current.disabled) return;
      const box = el.getBoundingClientRect();
      const mx = e.clientX - box.left;
      const my = e.clientY - box.top;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? sizeRef.current.h : 1);
      const factor = Math.exp(-delta * 0.0015);
      const hit = hitTestProjected(scenePointsRef.current, mx, my);
      cameraRef.current?.zoomBy(factor, mx, my, hit ?? undefined, nodesRef.current);
      scheduleIdleOrbit();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [scheduleIdleOrbit]);

  // Pointer gestures (zero React state mutations during move/hover!)
  const gestureRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    button: number;
    rotate: boolean;
    shift: boolean;
    node: PositionedNode | null;
    moved: boolean;
  } | null>(null);

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    const rotate = e.shiftKey || e.button === 2;
    if (e.button !== 0 && !rotate) return;
    const el = surfaceRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    cameraRef.current?.interruptMove();
    scheduleIdleOrbit();

    const box = el.getBoundingClientRect();
    const hit = hitTestProjected(scenePointsRef.current, e.clientX - box.left, e.clientY - box.top);

    gestureRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      button: e.button,
      rotate,
      shift: e.shiftKey,
      node: hit,
      moved: false,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (disabled) return;
    const el = surfaceRef.current;
    if (!el) return;
    const g = gestureRef.current;
    if (!g) {
      const box = el.getBoundingClientRect();
      const hit = hitTestProjected(scenePointsRef.current, e.clientX - box.left, e.clientY - box.top);
      const nextId = hit?.id;
      if (hoveredIdRef.current !== nextId) {
        hoveredIdRef.current = nextId;
        el.classList.toggle("is-hovering", Boolean(nextId));
        requestPaint();
      }
      return;
    }
    if (g.pointerId !== e.pointerId) return;

    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    if (!g.moved) {
      g.moved = true;
      draggingRef.current = true;
      el.classList.add("is-dragging");
      el.classList.remove("is-hovering");
    }

    if (g.rotate) {
      cameraRef.current?.rotate(dx, dy);
    } else if (g.node) {
      cameraRef.current?.drag(g.node, dx, dy);
    } else {
      cameraRef.current?.pan(dx, dy, false);
    }
    g.x = e.clientX;
    g.y = e.clientY;
    scheduleIdleOrbit();
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    if (draggingRef.current) {
      draggingRef.current = false;
      surfaceRef.current?.classList.remove("is-dragging");
    }

    if (!g.moved) {
      if (g.node) {
        if (isLocal && g.button === 2 && g.shift) {
          onPinToggle?.(g.node.id);
        } else if (g.button === 2 || g.shift) {
          onPickToggle(g.node.id);
        } else if (isLocal) {
          onLocalToggle?.(g.node.id);
        } else {
          onSelect(g.node.id === selectedId ? undefined : g.node.id);
        }
      } else if (!g.rotate) {
        onSelect(undefined);
      }
    }
    scheduleIdleOrbit();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (disabled) return;
    const el = surfaceRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const hit = hitTestProjected(scenePointsRef.current, e.clientX - box.left, e.clientY - box.top);
    if (hit) {
      const nbrIds = adjRef.current.get(hit.id);
      const context = nbrIds ? nodesRef.current.filter((n) => nbrIds.has(n.id)) : [];
      cameraRef.current?.locate(hit, context);
      onSelect(hit.id);
    } else {
      cameraRef.current?.fit(nodesRef.current, true);
    }
    scheduleIdleOrbit();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const step = 48;
    switch (e.key) {
      case "+":
      case "=":
        cameraRef.current?.zoomBy(1.22, undefined, undefined, undefined, nodesRef.current);
        break;
      case "-":
      case "_":
        cameraRef.current?.zoomBy(1 / 1.22, undefined, undefined, undefined, nodesRef.current);
        break;
      case "0":
      case "Home":
        cameraRef.current?.fit(nodesRef.current, true);
        break;
      case "ArrowLeft":
        cameraRef.current?.pan(step, 0, true);
        break;
      case "ArrowRight":
        cameraRef.current?.pan(-step, 0, true);
        break;
      case "ArrowUp":
        cameraRef.current?.pan(0, step, true);
        break;
      case "ArrowDown":
        cameraRef.current?.pan(0, -step, true);
        break;
      case "p":
      case "P":
        if (isLocal && (hoveredIdRef.current || selectedId)) {
          onPinToggle?.((hoveredIdRef.current ?? selectedId)!);
        }
        return;
      case "Escape":
        onSelect(undefined);
        return;
      default:
        return;
    }
    e.preventDefault();
    scheduleIdleOrbit();
  };

  return (
    <div
      ref={surfaceRef}
      tabIndex={0}
      role="region"
      aria-label="三维交互知识图谱画布"
      className="kg-surface"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    >
      <canvas ref={canvasRef} className="kg-webgl" aria-hidden="true" />
      <canvas ref={labelCanvasRef} className="kg-labels-canvas" aria-hidden="true" />

      {/* Bottom-left Floating Glass Controls Dock */}
      <div
        className="kg-controls-dock"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div className="kg-controls-pill" role="group" aria-label="视角控制">
          <button
            type="button"
            className="kg-dock-btn"
            aria-label="放大"
            onClick={() => cameraRef.current?.zoomBy(1.28, undefined, undefined, undefined, nodesRef.current)}
          >
            <Plus size={16} />
            <span className="kg-dock-tip">放大 (+)</span>
          </button>
          <button
            type="button"
            className="kg-dock-btn"
            aria-label="缩小"
            onClick={() => cameraRef.current?.zoomBy(1 / 1.28, undefined, undefined, undefined, nodesRef.current)}
          >
            <Minus size={16} />
            <span className="kg-dock-tip">缩小 (-)</span>
          </button>
          <button
            type="button"
            className="kg-dock-btn"
            aria-label="复位居中"
            onClick={() =>
              cameraRef.current?.fit(pathTree && !pathTree.unreachable ? pathTree.nodes : nodesRef.current, true)
            }
          >
            <Maximize2 size={15} />
            <span className="kg-dock-tip">全局居中 (0)</span>
          </button>
          <button
            type="button"
            className="kg-dock-btn"
            aria-label="空闲空间巡航"
            aria-pressed={autoOrbit}
            style={{ opacity: autoOrbit ? 1 : 0.45 }}
            onClick={() => setAutoOrbit((v) => !v)}
          >
            <Compass size={16} />
            <span className="kg-dock-tip">{autoOrbit ? "关闭空闲旋转" : "开启空闲旋转"}</span>
          </button>
        </div>
      </div>
    </div>
  );
});
