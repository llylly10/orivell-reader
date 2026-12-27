import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  forceZ,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force-3d";
import type { EdgeKind, GraphMode, GraphPayload, PathTree, PositionedLink, PositionedNode, RawGraphEdge, RawGraphNode } from "./types";

type SimDatum = PositionedNode & SimulationNodeDatum;
type SimLink = SimulationLinkDatum<SimDatum> & { kind: EdgeKind; weight: number; backbone?: boolean };

function hash01(id: string, salt = ""): number {
  let h = 2166136261 >>> 0;
  const s = id + salt;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h / 4294967296;
}

function deterministicRandom() {
  let seed = 0x2f6e2b1;
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
}

/**
 * Derive entity-entity co-occurrence edges directly from entity->article mentions.
 * Works seamlessly whether Neo4j or Postgres served /api/graph.
 */
export function deriveCooccurrenceEdges(
  nodes: RawGraphNode[],
  edges: RawGraphEdge[],
  minWeight = 2,
  maxNeighborsPerEntity = 4,
): RawGraphEdge[] {
  const byArticle = new Map<string, string[]>();
  const entityCount = new Map<string, number>();

  for (const n of nodes) {
    if (n.k === "e") entityCount.set(n.id, n.n ?? 1);
  }

  for (const e of edges) {
    if (e.k !== "entity") continue;
    const ent = e.s.startsWith("e:") ? e.s : e.t.startsWith("e:") ? e.t : null;
    const art = ent === e.s ? e.t : e.s;
    if (!ent) continue;
    const list = byArticle.get(art);
    if (list) list.push(ent);
    else byArticle.set(art, [ent]);
  }

  const pairWeights = new Map<string, number>();
  for (const ents of byArticle.values()) {
    if (ents.length < 2) continue;
    // Cap per-article entity pairs to avoid quadratic blowup on mega-articles
    const uniq = [...new Set(ents)].slice(0, 32).sort();
    for (let i = 0; i < uniq.length; i++) {
      for (let j = i + 1; j < uniq.length; j++) {
        const key = `${uniq[i]}\t${uniq[j]}`;
        pairWeights.set(key, (pairWeights.get(key) ?? 0) + 1);
      }
    }
  }

  // Keep only top strongest connections per entity so the 3D constellation stays sculpted and legible
  const perEntity = new Map<string, { other: string; w: number; score: number }[]>();
  for (const [key, w] of pairWeights) {
    if (w < minWeight) continue;
    const [a, b] = key.split("\t");
    // Jaccard-like normalization rewards specific co-occurrence over ultra-generic hubs
    const ca = entityCount.get(a) ?? 1;
    const cb = entityCount.get(b) ?? 1;
    const score = w / Math.sqrt(ca * cb);
    const la = perEntity.get(a);
    if (la) la.push({ other: b, w, score });
    else perEntity.set(a, [{ other: b, w, score }]);
    const lb = perEntity.get(b);
    if (lb) lb.push({ other: a, w, score });
    else perEntity.set(b, [{ other: a, w, score }]);
  }

  const kept = new Map<string, RawGraphEdge>();
  for (const [a, list] of perEntity) {
    list.sort((x, y) => y.w - x.w || y.score - x.score);
    for (const item of list.slice(0, maxNeighborsPerEntity)) {
      const [s, t] = a < item.other ? [a, item.other] : [item.other, a];
      const k = `${s}\t${t}`;
      if (!kept.has(k)) kept.set(k, { s, t, k: "cooccur", w: item.w });
    }
  }
  return [...kept.values()];
}

export function nodeRadius(n: RawGraphNode, deg: number, mode: GraphMode | "local"): number {
  const jitter = (hash01(n.id, "r") - 0.5) * 1.4;
  if (mode === "concepts") {
    const mentions = Math.max(1, n.n ?? deg);
    return Math.min(26, 7.5 + Math.sqrt(mentions) * 2.4) + jitter;
  }
  if (n.k === "e") {
    const mentions = Math.max(1, n.n ?? deg);
    return Math.min(23, 6.8 + Math.sqrt(mentions) * 1.9) + jitter;
  }
  if (n.k === "au") {
    return Math.min(18, 6.2 + Math.sqrt(Math.max(1, deg)) * 1.8) + jitter;
  }
  return Math.min(15, 4.4 + Math.sqrt(Math.max(1, deg)) * 1.5) + jitter * 0.6;
}

/**
 * Sightline separation ported from felidae-knowledge-graph's separateSightlines.
 * Prevents branches from stacking directly behind one another along the initial camera ray.
 */
function separateSightlines(nodes: PositionedNode[]) {
  if (!nodes.length || nodes.length > 360) return;
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const width = Math.max(1, Math.max(...xs) - Math.min(...xs));
  const height = Math.max(1, Math.max(...ys) - Math.min(...ys));
  const stretch = Math.min(1.5, Math.max(1, (1.65 * height) / width));
  const distance = Math.max(600, (height + 90) * 1.7, (width * stretch + 90) * 0.9);

  const pts = nodes.map((node) => {
    const scale = distance / Math.max(distance * 0.5, distance - node.z);
    return {
      node,
      scale,
      x: (node.x - cx) * stretch * scale,
      y: (node.y - cy) * scale,
      r: (node.radius + 14) * scale,
    };
  });

  for (let pass = 0; pass < 16; pass++) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      for (let j = 0; j < i; j++) {
        const b = pts[j]!;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const len = Math.hypot(dx, dy);
        if (len >= a.r + b.r || len < 0.001) continue;
        const push = (a.r + b.r - len) / len;
        const share = b.r / (a.r + b.r);
        a.x += dx * push * share;
        a.y += dy * push * share;
        b.x -= dx * push * (1 - share);
        b.y -= dy * push * (1 - share);
      }
    }
  }

  for (const p of pts) {
    p.node.x = p.x / p.scale + cx;
    p.node.y = p.y / p.scale + cy;
  }
}

export type BuiltLayout = {
  nodes: PositionedNode[];
  links: PositionedLink[];
};

const layoutCache = new Map<string, BuiltLayout>();

export function clearLayoutCache() {
  layoutCache.clear();
}

export function buildModeLayout(payload: GraphPayload, mode: GraphMode, coEdges: RawGraphEdge[]): BuiltLayout {
  const cacheKey = `${mode}:${payload.nodes.length}:${payload.edges.length}:${coEdges.length}`;
  const hit = layoutCache.get(cacheKey);
  if (hit) {
    // Return cloned coordinates so dragging in one visit can reset cleanly when needed
    const clonedNodes = hit.nodes.map((n) => ({ ...n }));
    const byId = new Map(clonedNodes.map((n) => [n.id, n]));
    const clonedLinks: PositionedLink[] = hit.links.map((l) => ({
      ...l,
      source: byId.get(l.source.id)!,
      target: byId.get(l.target.id)!,
    }));
    return { nodes: clonedNodes, links: clonedLinks };
  }

  let rawNodes: RawGraphNode[] = [];
  let rawEdges: RawGraphEdge[] = [];

  if (mode === "concepts") {
    // Clean, iconic constellation of top entities linked by co-occurrence.
    // Falls back to top entities + bridge articles if no co-occurrence exists yet.
    const entities = payload.nodes
      .filter((n) => n.k === "e")
      .sort((a, b) => (b.n ?? 0) - (a.n ?? 0) || a.id.localeCompare(b.id));

    if (entities.length > 0 && coEdges.length > 0) {
      const topIds = new Set(entities.slice(0, 150).map((n) => n.id));
      const filteredCo = coEdges.filter((e) => topIds.has(e.s) && topIds.has(e.t));
      const connectedIds = new Set<string>();
      for (const e of filteredCo) {
        connectedIds.add(e.s);
        connectedIds.add(e.t);
      }
      // Keep connected concepts + top 20 hubs even if isolated
      const chosen = entities.filter((n, idx) => connectedIds.has(n.id) || idx < 24).slice(0, 150);
      const chosenSet = new Set(chosen.map((n) => n.id));
      rawNodes = chosen;
      rawEdges = filteredCo.filter((e) => chosenSet.has(e.s) && chosenSet.has(e.t));
    } else if (entities.length > 0) {
      // Entities exist, but few co-occurrences: show top entities + their articles
      const topEnts = entities.slice(0, 40);
      const entIds = new Set(topEnts.map((n) => n.id));
      const linkedArts = new Set<string>();
      const entEdges = payload.edges.filter((e) => e.k === "entity" && (entIds.has(e.s) || entIds.has(e.t)));
      for (const e of entEdges) {
        linkedArts.add(e.s);
        linkedArts.add(e.t);
      }
      rawNodes = payload.nodes.filter((n) => entIds.has(n.id) || linkedArts.has(n.id)).slice(0, 180);
      const keep = new Set(rawNodes.map((n) => n.id));
      rawEdges = entEdges.filter((e) => keep.has(e.s) && keep.has(e.t));
    } else {
      // No entities extracted yet: show articles & quotes/authors so the canvas is never empty
      rawNodes = payload.nodes.slice(0, 220);
      const keep = new Set(rawNodes.map((n) => n.id));
      rawEdges = payload.edges.filter((e) => keep.has(e.s) && keep.has(e.t));
    }
  } else if (mode === "network") {
    // Intellectual lineage: Authors + Articles linked by quotes and authorship
    const relEdges = payload.edges.filter((e) => e.k === "quote" || e.k === "author");
    const deg = new Map<string, number>();
    for (const e of relEdges) {
      deg.set(e.s, (deg.get(e.s) ?? 0) + 1);
      deg.set(e.t, (deg.get(e.t) ?? 0) + 1);
    }
    const byId = new Map(payload.nodes.map((n) => [n.id, n]));
    // Keep authors with >= 2 articles and all quote-linked articles (plus fallback if small)
    const activeAuthors = new Set(
      payload.nodes.filter((n) => n.k === "au" && (deg.get(n.id) ?? 0) >= 2).map((n) => n.id),
    );
    const chosenIds = new Set<string>();
    const chosenEdges: RawGraphEdge[] = [];
    for (const e of relEdges) {
      if (e.k === "quote") {
        chosenIds.add(e.s);
        chosenIds.add(e.t);
        chosenEdges.push(e);
      } else if (activeAuthors.has(e.s) || activeAuthors.has(e.t)) {
        chosenIds.add(e.s);
        chosenIds.add(e.t);
        chosenEdges.push(e);
      }
    }
    if (chosenIds.size < 12) {
      for (const e of relEdges.slice(0, 220)) {
        chosenIds.add(e.s);
        chosenIds.add(e.t);
        chosenEdges.push(e);
      }
    }
    rawNodes = [...chosenIds].map((id) => byId.get(id)).filter((n): n is RawGraphNode => Boolean(n));
    const keep = new Set(rawNodes.map((n) => n.id));
    rawEdges = chosenEdges.filter((e) => keep.has(e.s) && keep.has(e.t));
  } else {
    // Galaxy: Full library — keep all articles plus connected entities/authors
    // (dropping zero-degree orphan entities/authors avoids outer clutter and speeds up 3D force layout)
    const connected = new Set<string>();
    for (const e of payload.edges) {
      connected.add(e.s);
      connected.add(e.t);
    }
    rawNodes = payload.nodes.filter((n) => n.k === "a" || connected.has(n.id));
    rawEdges = [...payload.edges];
  }

  // Degree calculation
  const degMap = new Map<string, number>();
  for (const e of rawEdges) {
    degMap.set(e.s, (degMap.get(e.s) ?? 0) + 1);
    degMap.set(e.t, (degMap.get(e.t) ?? 0) + 1);
  }

  // 3D topic anchors arranged cleanly on a golden-ratio ellipsoid
  const topicKeys = [...new Set(rawNodes.filter((n) => n.k === "a").map((n) => n.s ?? "unsorted"))].sort();
  const topicAnchors = new Map<string, { x: number; y: number; z: number }>();
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const rx = mode === "galaxy" ? 560 : 340;
  const ry = mode === "galaxy" ? 390 : 250;
  const rz = mode === "galaxy" ? 320 : 210;
  topicKeys.forEach((tp, i) => {
    const t = topicKeys.length <= 1 ? 0 : (i / (topicKeys.length - 1)) * 2 - 1;
    const rad = Math.sqrt(Math.max(0, 1 - t * t));
    const theta = i * goldenAngle;
    topicAnchors.set(tp, {
      x: Math.cos(theta) * rad * rx,
      y: t * ry,
      z: Math.sin(theta) * rad * rz,
    });
  });

  // Dominant topic for entities (for initial 3D seeding)
  const entityTopic = new Map<string, string>();
  if (mode === "galaxy" || mode === "concepts") {
    const artTopic = new Map(payload.nodes.filter((n) => n.k === "a").map((n) => [n.id, n.s ?? "unsorted"]));
    const counts = new Map<string, Map<string, number>>();
    for (const e of payload.edges) {
      if (e.k !== "entity") continue;
      const ent = e.s.startsWith("e:") ? e.s : e.t.startsWith("e:") ? e.t : null;
      const art = ent === e.s ? e.t : e.s;
      if (!ent) continue;
      const tp = artTopic.get(art);
      if (!tp) continue;
      const m = counts.get(ent) ?? counts.set(ent, new Map()).get(ent)!;
      m.set(tp, (m.get(tp) ?? 0) + 1);
    }
    for (const [ent, m] of counts) {
      let best = "unsorted";
      let max = 0;
      for (const [tp, c] of m) {
        if (c > max) {
          max = c;
          best = tp;
        }
      }
      entityTopic.set(ent, best);
    }
  }

  // Initial deterministic 3D coordinates
  const simNodes: SimDatum[] = rawNodes.map((n, i) => {
    const deg = degMap.get(n.id) ?? 0;
    const radius = nodeRadius(n, deg, mode);
    const tp = n.k === "a" ? (n.s ?? "unsorted") : entityTopic.get(n.id);
    const anchor = tp ? topicAnchors.get(tp) : undefined;
    const spread = mode === "concepts" ? 260 : mode === "galaxy" ? 160 : 210;
    const x = (anchor?.x ?? 0) + (hash01(n.id, "x") - 0.5) * spread * 2;
    const y = (anchor?.y ?? 0) + (hash01(n.id, "y") - 0.5) * spread * 1.5;
    const z = (anchor?.z ?? 0) + (hash01(n.id, "z") - 0.5) * spread * 1.5;
    return {
      ...n,
      s: n.s ?? (n.k === "e" ? tp : undefined),
      x: Number.isFinite(x) ? x : Math.cos(i) * 100,
      y: Number.isFinite(y) ? y : Math.sin(i) * 100,
      z: Number.isFinite(z) ? z : 0,
      radius,
      deg,
    };
  });

  const byId = new Map(simNodes.map((n) => [n.id, n]));
  const simLinks: SimLink[] = [];
  for (const e of rawEdges) {
    if (!byId.has(e.s) || !byId.has(e.t) || e.s === e.t) continue;
    simLinks.push({
      source: e.s,
      target: e.t,
      kind: e.k,
      weight: e.w ?? 1,
      backbone: e.k === "cooccur" || e.k === "quote",
    });
  }

  const isLarge = simNodes.length > 500;
  const ticks = mode === "concepts" ? 190 : isLarge ? 72 : 140;

  const sim = forceSimulation<SimDatum>(simNodes, 3)
    .stop()
    .randomSource(deterministicRandom())
    .force(
      "link",
      forceLink<SimDatum, SimLink>(simLinks)
        .id((d) => d.id)
        .distance((l) => {
          if (l.kind === "cooccur") return Math.max(68, 145 - Math.min(8, l.weight) * 9);
          if (l.kind === "quote") return 85;
          if (l.kind === "author") return 75;
          return isLarge ? 68 : 90;
        })
        .strength((l) => (l.kind === "cooccur" ? 0.55 : l.kind === "quote" ? 0.6 : 0.35)),
    )
    .force(
      "charge",
      forceManyBody<SimDatum>()
        .theta(isLarge ? 1.25 : 0.95)
        .strength((n) => {
          if (mode === "concepts") return -280 - n.radius * 18;
          return n.k === "e" ? -240 : isLarge ? -90 : -160;
        })
        .distanceMax(isLarge ? 320 : 560),
    )
    .force(
      "collide",
      forceCollide<SimDatum>()
        .radius((n) => n.radius + (mode === "concepts" ? 18 : isLarge ? 7 : 13))
        .iterations(1),
    );

  if (mode === "galaxy") {
    sim
      .force("x", forceX<SimDatum>((n) => topicAnchors.get(n.s ?? "unsorted")?.x ?? 0).strength(0.06))
      .force("y", forceY<SimDatum>((n) => topicAnchors.get(n.s ?? "unsorted")?.y ?? 0).strength(0.06))
      .force("z", forceZ<SimDatum>((n) => topicAnchors.get(n.s ?? "unsorted")?.z ?? 0).strength(0.065));
  } else {
    sim
      .force("x", forceX<SimDatum>(0).strength(0.032))
      .force("y", forceY<SimDatum>(0).strength(0.038))
      .force("z", forceZ<SimDatum>(0).strength(0.05));
  }

  sim.tick(ticks);

  const nodes: PositionedNode[] = simNodes.map((n) => ({
    id: n.id,
    k: n.k,
    t: n.t,
    s: n.s,
    n: n.n,
    x: n.x,
    y: n.y,
    z: n.z,
    radius: n.radius,
    deg: n.deg,
  }));

  if (mode === "concepts" || nodes.length <= 300) {
    separateSightlines(nodes);
  }

  const finalById = new Map(nodes.map((n) => [n.id, n]));
  const links: PositionedLink[] = [];
  for (const l of simLinks) {
    const sId = typeof l.source === "string" ? l.source : (l.source as SimDatum).id;
    const tId = typeof l.target === "string" ? l.target : (l.target as SimDatum).id;
    const s = finalById.get(sId);
    const t = finalById.get(tId);
    if (s && t) links.push({ source: s, target: t, kind: l.kind, weight: l.weight, backbone: l.backbone });
  }

  const built: BuiltLayout = { nodes, links };
  if (layoutCache.size > 6) layoutCache.clear();
  layoutCache.set(cacheKey, built);

  return {
    nodes: nodes.map((n) => ({ ...n })),
    links: links.map((l) => ({ ...l })),
  };
}

/* ==========================================================================
   Local 3D Branch-by-Branch Layout (ported from felidae's localLayout.ts)
   Existing nodes never jump; new 1-hop neighbors sprout into clear 3D space.
   ========================================================================== */

const GOLDEN_TURN = (3 - Math.sqrt(5)) / 2;

export function buildLocalLayout3D(
  centerId: string,
  nodes: RawGraphNode[],
  edges: RawGraphEdge[],
  previous: PositionedNode[],
): BuiltLayout {
  const saved = new Map(previous.map((n) => [n.id, n]));
  const placed = new Map<string, PositionedNode>();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adjacent = new Map<string, Set<string>>();
  const degMap = new Map<string, number>();

  for (const n of nodes) {
    adjacent.set(n.id, new Set());
    const old = saved.get(n.id);
    if (old) placed.set(n.id, { ...old });
  }
  for (const e of edges) {
    if (!byId.has(e.s) || !byId.has(e.t)) continue;
    adjacent.get(e.s)!.add(e.t);
    adjacent.get(e.t)!.add(e.s);
    degMap.set(e.s, (degMap.get(e.s) ?? 0) + 1);
    degMap.set(e.t, (degMap.get(e.t) ?? 0) + 1);
  }

  const place = (node: RawGraphNode, x: number, y: number, z: number) => {
    const deg = degMap.get(node.id) ?? 1;
    const radius = node.id === centerId ? 22 : node.k === "e" ? 15 : node.k === "au" ? 13 : 10.5;
    placed.set(node.id, { ...node, x, y, z, radius, deg });
  };

  if (!placed.has(centerId) && byId.has(centerId)) {
    place(byId.get(centerId)!, 0, 0, 0);
  }

  for (const hub of [...placed.values()]) {
    const children = [...(adjacent.get(hub.id) ?? [])].filter((id) => !placed.has(id)).sort();
    const spread = Math.max(175, 58 * Math.sqrt(children.length));
    children.forEach((id, i) => {
      const pos = pickClearNeighbor3D(hub, i, spread, placed);
      place(byId.get(id)!, pos.x, pos.y, pos.z);
    });
  }

  // Ensure any remaining disconnected nodes still get placed
  for (const n of nodes) {
    if (!placed.has(n.id)) {
      const pos = pickClearNeighbor3D(placed.get(centerId)!, placed.size, 220, placed);
      place(n, pos.x, pos.y, pos.z);
    }
  }

  const links: PositionedLink[] = edges
    .filter((e) => placed.has(e.s) && placed.has(e.t))
    .map((e) => ({
      source: placed.get(e.s)!,
      target: placed.get(e.t)!,
      kind: e.k,
      weight: e.w ?? 1,
      backbone: e.s === centerId || e.t === centerId || e.k === "cooccur",
    }));

  return { nodes: [...placed.values()], links };
}

function pickClearNeighbor3D(
  hub: PositionedNode,
  index: number,
  spread: number,
  placed: Map<string, PositionedNode>,
) {
  const depth = 0.92 * (2 * ((0.25 + index * GOLDEN_TURN) % 1) - 1);
  const reach = spread * (0.72 + 0.28 * ((index * Math.SQRT2) % 1));
  const z = hub.z + reach * depth;
  const slice = reach * Math.sqrt(Math.max(0, 1 - depth * depth));
  const eyeDistance = 3.5 * spread - reach * depth;

  let best = { x: hub.x + slice, y: hub.y, z };
  let bestScore = -1;
  const samples = 28;

  for (let i = 0; i < samples; i++) {
    const angle = (index + i) * GOLDEN_TURN * 2 * Math.PI - Math.PI / 2;
    const distance = slice * Math.sqrt(1 - i / samples);
    const x = hub.x + distance * Math.cos(angle);
    const y = hub.y + distance * Math.sin(angle);
    const slopeX = (x - hub.x) / Math.max(1, eyeDistance);
    const slopeY = (y - hub.y) / Math.max(1, eyeDistance);
    let score = Infinity;
    for (const other of placed.values()) {
      const dx = x - other.x;
      const dy = y - other.y;
      const dz = z - other.z;
      const front = (dx + slopeX * dz) ** 2 + (dy + slopeY * dz) ** 2;
      const xy = dx * dx + dy * dy;
      const side = Math.min(dx * dx, dy * dy) + dz * dz;
      score = Math.min(score, front * 2, xy * 2, side * 4, xy + dz * dz);
      if (score <= bestScore) break;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { x, y, z };
    }
  }
  return best;
}

/* ==========================================================================
   Shortest Path & Tiered Path Tree Layout (Felidae RelationshipLayout)
   ========================================================================== */

export function findLocalShortestPath(
  allNodes: RawGraphNode[],
  allEdges: RawGraphEdge[],
  fromId: string,
  toId: string,
  maxDepth = 5,
): { nodes: RawGraphNode[]; rels: EdgeKind[] } | null {
  const byId = new Map(allNodes.map((n) => [n.id, n]));
  if (!byId.has(fromId) || !byId.has(toId)) return null;
  if (fromId === toId) return { nodes: [byId.get(fromId)!], rels: [] };

  const adj = new Map<string, { other: string; k: EdgeKind }[]>();
  for (const e of allEdges) {
    if (!byId.has(e.s) || !byId.has(e.t)) continue;
    const a = adj.get(e.s);
    if (a) a.push({ other: e.t, k: e.k });
    else adj.set(e.s, [{ other: e.t, k: e.k }]);
    const b = adj.get(e.t);
    if (b) b.push({ other: e.s, k: e.k });
    else adj.set(e.t, [{ other: e.s, k: e.k }]);
  }

  const parent = new Map<string, { prev: string; k: EdgeKind }>();
  const depth = new Map<string, number>([[fromId, 0]]);
  const queue: string[] = [fromId];

  while (queue.length) {
    const cur = queue.shift()!;
    const d = depth.get(cur)!;
    if (d >= maxDepth) continue;
    for (const { other, k } of adj.get(cur) ?? []) {
      if (depth.has(other)) continue;
      depth.set(other, d + 1);
      parent.set(other, { prev: cur, k });
      if (other === toId) {
        const pathNodes: RawGraphNode[] = [];
        const rels: EdgeKind[] = [];
        let x: string | undefined = toId;
        while (x) {
          pathNodes.push(byId.get(x)!);
          const p = parent.get(x);
          if (p) rels.push(p.k);
          x = p?.prev;
        }
        pathNodes.reverse();
        rels.reverse();
        return { nodes: pathNodes, rels };
      }
      queue.push(other);
    }
  }
  return null;
}

export function buildPathTreeLayout(
  pathNodes: RawGraphNode[],
  rels: string[],
  original: PositionedNode[],
): PathTree {
  const origById = new Map(original.map((n) => [n.id, n]));
  const levels = new Map<string, number>();
  const nodes: PositionedNode[] = [];
  const links: PositionedLink[] = [];
  const hops: PathTree["hops"] = [];

  const count = pathNodes.length;
  const stepX = count <= 4 ? 190 : 155;
  const startX = -((count - 1) * stepX) / 2;

  pathNodes.forEach((raw, i) => {
    const prev = origById.get(raw.id);
    const isEndpoint = i === 0 || i === count - 1;
    // Slight arc in Y so labels never collide horizontally
    const arcY = count > 2 ? Math.sin((i / (count - 1)) * Math.PI) * -42 : 0;
    const node: PositionedNode = {
      ...raw,
      x: startX + i * stepX,
      y: arcY,
      z: 0,
      radius: isEndpoint ? 20 : prev?.radius ? Math.max(13, prev.radius) : 14,
      deg: prev?.deg ?? 2,
    };
    levels.set(node.id, i);
    nodes.push(node);
    if (i > 0) {
      const relRaw = (rels[i - 1] ?? "entity").toLowerCase();
      const kind: EdgeKind =
        relRaw.includes("quote") ? "quote" : relRaw.includes("co_occur") || relRaw.includes("cooccur") ? "cooccur" : relRaw.includes("by") || relRaw.includes("author") ? "author" : "entity";
      links.push({
        source: nodes[i - 1]!,
        target: node,
        kind,
        weight: 2,
        backbone: true,
      });
      hops.push({ from: pathNodes[i - 1]!, to: raw, rel: rels[i - 1] ?? kind });
    }
  });

  return {
    nodes,
    links,
    levels,
    rootId: pathNodes[0]?.id ?? "",
    hops,
    unreachable: count === 0,
  };
}
