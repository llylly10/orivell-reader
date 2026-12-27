import { TOPICS } from "@/lib/library";
import type { GraphCamera3D } from "./camera3d";
import { depthStyle, EDGE_COLORS, hexToRgb, type RenderPoint, type RenderSegment } from "./renderer3d";
import type { GraphTheme, PositionedLink, PositionedNode } from "./types";

export const TOPIC_COLORS_DARK: Record<string, string> = Object.fromEntries(
  TOPICS.map((t) => [t.key, t.shades[1]]),
);
export const TOPIC_COLORS_LIGHT: Record<string, string> = Object.fromEntries(
  TOPICS.map((t) => [t.key, t.shades[0]]),
);
export const TOPIC_NAMES: Record<string, string> = Object.fromEntries(TOPICS.map((t) => [t.key, t.name]));

export const COMMUNITY_PALETTE = [
  "#7da87b",
  "#d9735b",
  "#6b94bd",
  "#cfa451",
  "#a684bd",
  "#58b0a8",
  "#db8d52",
  "#84a85e",
  "#bd7396",
  "#738c68",
];

export type ProjectedScene = {
  points: RenderPoint[];
  byId: Map<string, RenderPoint>;
  edges: RenderSegment[];
  blurScale: number;
  zoom: number;
  hasActive: boolean;
};

export function projectGraphScene(opts: {
  camera: GraphCamera3D;
  nodes: PositionedNode[];
  links: PositionedLink[];
  width: number;
  height: number;
  theme: GraphTheme;
  activeId?: string;
  connectedIds: Set<string>;
  pickedIds: Set<string>;
  matchedIds?: Set<string>;
  communityMap?: Map<string, number>;
  intensity?: (id: string) => number;
  centerId?: string;
  pinnedIds?: Set<string>;
}): ProjectedScene {
  const { camera, nodes, links, width, height, theme, activeId, connectedIds, pickedIds, matchedIds, communityMap, intensity, centerId, pinnedIds } = opts;
  const light = theme === "light";
  const blurScale = (light ? 3.8 : 4.5) * (1 + 0.25 * camera.speed);
  const topicColors = light ? TOPIC_COLORS_LIGHT : TOPIC_COLORS_DARK;
  const edgePalette = EDGE_COLORS[theme];

  const activeFill = hexToRgb(light ? "#141310" : "#ffffff");
  const activeBorder = hexToRgb(light ? "#141310" : "#ffffff");
  const connectedBorder = hexToRgb(light ? "#2a2620" : "#eceae2");
  const entityFill = hexToRgb(light ? "#26231e" : "#f3f1ea");
  const entityBorder = hexToRgb(light ? "#595349" : "#d0cdc4");
  const authorFill = hexToRgb(light ? "#7b7467" : "#aba496");
  const authorBorder = hexToRgb(light ? "#524c43" : "#787266");
  const defaultBorder = hexToRgb(light ? "#635c52" : "#9c988e");
  const fallbackTopicRgb = hexToRgb(light ? "#5d5a55" : "#8c887e");

  const hasActive = Boolean(activeId || intensity);
  const pad = 90;
  const allPoints: RenderPoint[] = new Array(nodes.length);
  const byId = new Map<string, RenderPoint>();

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const proj = camera.project(node);
    const isLit = node.id === activeId || pickedIds.has(node.id) || node.id === centerId;
    const isConnected = connectedIds.has(node.id);
    const important = isLit || isConnected;
    const { blur, opacity, nearFade } = depthStyle(proj.depth, camera.focus, blurScale, light, important);

    const rankBase = node.k === "e" ? 0.94 : node.k === "au" ? 0.78 : 0.72;
    let nodeOpacity = rankBase * nearFade * (0.45 + 0.55 * opacity);

    if (isLit) nodeOpacity = nearFade;
    else if (activeId && !isConnected) nodeOpacity = opacity * 0.14;

    if (matchedIds && !matchedIds.has(node.id) && !isLit) {
      nodeOpacity *= 0.14;
    }

    let finalOpacity = opacity;
    if (intensity) {
      const s = intensity(node.id);
      finalOpacity = opacity * s;
      nodeOpacity = (important ? nearFade : nodeOpacity) * s;
    }

    let fillRgb: [number, number, number];
    let borderRgb: [number, number, number];

    const commIdx = communityMap?.get(node.id);
    if (isLit) {
      fillRgb = activeFill;
      borderRgb = activeBorder;
    } else if (commIdx !== undefined) {
      const c = hexToRgb(COMMUNITY_PALETTE[commIdx % COMMUNITY_PALETTE.length]!);
      fillRgb = c;
      borderRgb = isConnected ? connectedBorder : c;
    } else if (node.k === "e") {
      fillRgb = entityFill;
      borderRgb = isConnected ? connectedBorder : node.s && topicColors[node.s] ? hexToRgb(topicColors[node.s]!) : entityBorder;
    } else if (node.k === "au") {
      fillRgb = authorFill;
      borderRgb = isConnected ? connectedBorder : authorBorder;
    } else {
      const topicHex = topicColors[node.s ?? "unsorted"];
      fillRgb = topicHex ? hexToRgb(topicHex) : fallbackTopicRgb;
      borderRgb = isConnected ? connectedBorder : defaultBorder;
    }

    const hasHalo =
      isLit ||
      Boolean(pinnedIds?.has(node.id)) ||
      (node.k === "e" && (node.radius >= 11 || (node.n ?? 0) >= 3));

    const rp: RenderPoint = {
      ...proj,
      opacity: finalOpacity,
      nodeOpacity,
      blur,
      fillRgb,
      borderRgb,
      hasHalo,
      isLit,
      isConnected,
    };
    allPoints[i] = rp;
    byId.set(node.id, rp);
  }

  // Frustum-cull disks before sorting so off-screen nodes don't cost sort or GPU draw time
  const visiblePoints: RenderPoint[] = [];
  for (let i = 0; i < allPoints.length; i++) {
    const p = allPoints[i]!;
    if (p.depth <= 15 || p.nodeOpacity <= 0.005) continue;
    if (p.x < -pad || p.x > width + pad || p.y < -pad || p.y > height + pad) continue;
    visiblePoints.push(p);
  }
  visiblePoints.sort((a, b) => b.depth - a.depth);

  const edges: RenderSegment[] = [];
  for (let i = 0; i < links.length; i++) {
    const link = links[i]!;
    let source = byId.get(link.source.id);
    let target = byId.get(link.target.id);
    if (!source || !target) continue;
    if (source.depth <= 15 && target.depth <= 15) continue;
    // Fast 2D screen-box reject for edges completely outside viewport
    if (
      (source.x < -pad && target.x < -pad) ||
      (source.x > width + pad && target.x > width + pad) ||
      (source.y < -pad && target.y < -pad) ||
      (source.y > height + pad && target.y > height + pad)
    ) {
      continue;
    }
    if (source.depth <= 15) source = clipNear(camera, source, target);
    if (target.depth <= 15) target = clipNear(camera, target, source);

    const filtered = Boolean(matchedIds && (!matchedIds.has(source.node.id) || !matchedIds.has(target.node.id)));
    const active = intensity
      ? connectedIds.has(source.node.id) && connectedIds.has(target.node.id)
      : Boolean(activeId && (source.node.id === activeId || target.node.id === activeId));
    // During active focus on large graphs, skip completely invisible background hairlines
    if (hasActive && !active && links.length > 1500 && source.opacity < 0.25 && target.opacity < 0.25) continue;
    const rgb = active ? edgePalette.active : edgePalette[link.kind];

    edges.push({
      source,
      target,
      link,
      active,
      backbone: Boolean(link.backbone),
      filtered,
      rgb,
      dashed: false,
    });
  }

  return {
    points: visiblePoints,
    byId,
    edges,
    blurScale,
    zoom: camera.zoom,
    hasActive,
  };
}

function clipNear(camera: GraphCamera3D, a: RenderPoint, b: RenderPoint): RenderPoint {
  const t = (15 - a.depth) / Math.max(0.001, b.depth - a.depth);
  const nx = a.node.x + (b.node.x - a.node.x) * t;
  const ny = a.node.y + (b.node.y - a.node.y) * t;
  const nz = a.node.z + (b.node.z - a.node.z) * t;
  const proj = camera.project({ ...a.node, x: nx, y: ny, z: nz, radius: 0 });
  return { ...a, ...proj, opacity: 0, nodeOpacity: 0, blur: 3.6 };
}

/**
 * Hit-test projected 3D points in near-to-far order (reverse of painter sort).
 * Scales cleanly to 3,000+ nodes without creating SVG DOM elements per node.
 */
export function hitTestProjected(points: RenderPoint[], mx: number, my: number): PositionedNode | null {
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    if (p.nodeOpacity < 0.08) continue;
    const hitR = Math.max(11, p.node.radius * p.scale + 5);
    const dx = p.x - mx;
    const dy = p.y - my;
    if (dx * dx + dy * dy <= hitR * hitR) return p.node;
  }
  return null;
}

/**
 * Smooth 3D coordinate transition between two scenes sharing nodes (e.g. local branch expand/collapse).
 */
export function createNodeTransition(before: PositionedNode[], after: PositionedNode[]) {
  const prevById = new Map(before.map((n) => [n.id, { x: n.x, y: n.y, z: n.z }]));
  const moves: { node: PositionedNode; start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } }[] = [];
  for (const node of after) {
    const start = prevById.get(node.id);
    if (start && (Math.abs(start.x - node.x) > 0.5 || Math.abs(start.y - node.y) > 0.5 || Math.abs(start.z - node.z) > 0.5)) {
      moves.push({ node, start, end: { x: node.x, y: node.y, z: node.z } });
    }
  }
  return moves;
}
