export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenLabelCandidate {
  id: string;
  x: number;
  y: number;
  radius: number;
  text: string;
  major: boolean;
  active: boolean;
  muted: boolean;
  opacity: number;
  width: number;
  fontSize: number;
  priority: number;
  maxOffset: number;
}

export interface PlacedLabel extends LabelBox {
  id: string;
  text: string;
  centerX: number;
  centerY: number;
  nodeX: number;
  nodeY: number;
  nodeRadius: number;
  major: boolean;
  active: boolean;
  muted: boolean;
  opacity: number;
  leader: boolean;
}

const widthCache = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null = null;

export function measureLabelWidth(text: string, fontSize: number, weight = 500): number {
  const key = `${fontSize}:${weight}:${text}`;
  const cached = widthCache.get(key);
  if (cached !== undefined) return cached;
  if (typeof document !== "undefined") {
    measureCtx ??= document.createElement("canvas").getContext("2d");
    if (measureCtx) {
      measureCtx.font = `${weight} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const w = measureCtx.measureText(text).width + (fontSize >= 13 ? 4 : 2);
      if (widthCache.size > 4000) widthCache.clear();
      widthCache.set(key, w);
      return w;
    }
  }
  const est = text.length * fontSize * 0.72;
  widthCache.set(key, est);
  return est;
}

function overlaps(a: LabelBox, b: LabelBox, gap = 5) {
  return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
}

function hitsNode(box: LabelBox, node: { x: number; y: number; radius: number }) {
  const dx = node.x - Math.max(box.x, Math.min(node.x, box.x + box.width));
  const dy = node.y - Math.max(box.y, Math.min(node.y, box.y + box.height));
  const r = node.radius + 4;
  return dx * dx + dy * dy < r * r;
}

/**
 * Screen-space label layout inspired by felidae-knowledge-graph's graphLabels.ts:
 * - Painter-order occlusion culling (hidden nodes don't float labels in front)
 * - Priority ordering (active / hovered / picked > entity hubs > high-degree articles)
 * - Multi-angle candidate boxes avoiding other labels, visible node disks, and UI docks
 * - Budget-capped so rendering stays ultra-light even with 2,000+ nodes
 */
export function placeScreenLabels(
  candidates: ScreenLabelCandidate[],
  width: number,
  height: number,
  reserved: LabelBox[] = [],
  maxLabels = 54,
): PlacedLabel[] {
  const occupied: LabelBox[] = [...reserved];
  const placed: PlacedLabel[] = [];

  const inView = (b: LabelBox) => b.x >= 8 && b.y >= 10 && b.x + b.width <= width - 8 && b.y + b.height <= height - 10;

  const visible = candidates.filter(
    (n) => n.x + n.radius >= 0 && n.y + n.radius >= 0 && n.x - n.radius <= width && n.y - n.radius <= height,
  );

  // Pre-sort by priority and cap candidate pool so placement stays sub-millisecond even on 2,500+ node graphs
  visible.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const pool = visible.length > maxLabels * 3 ? visible.slice(0, maxLabels * 3) : visible;

  // Keep only prominent obstacles for fast collision checking
  const obstacles = pool.length > 100 ? pool.slice(0, 100) : pool;
  const boxAt = (x: number, y: number, w: number, h: number): LabelBox => ({
    x: x - w / 2,
    y: y - h / 2,
    width: w,
    height: h,
  });

  for (const node of pool) {
    if (placed.length >= maxLabels && node.priority < 90) break;
    const w = node.width + 8;
    const h = node.fontSize + 6;
    const offsets = [0, 16, 36].filter((o) => o <= node.maxOffset);

    let chosen: { x: number; y: number; box: LabelBox } | null = null;
    for (const extra of offsets) {
      const dx = node.radius + w / 2 + 8 + extra;
      const dy = node.radius + h / 2 + 7 + extra;
      const pts = [
        { x: node.x, y: node.y + dy },
        { x: node.x + dx, y: node.y },
        { x: node.x - dx, y: node.y },
        { x: node.x, y: node.y - dy },
        { x: node.x + dx * 0.78, y: node.y + dy * 0.78 },
        { x: node.x - dx * 0.78, y: node.y + dy * 0.78 },
        { x: node.x + dx * 0.78, y: node.y - dy * 0.78 },
        { x: node.x - dx * 0.78, y: node.y - dy * 0.78 },
      ];
      for (const pt of pts) {
        const box = boxAt(pt.x, pt.y, w, h);
        if (!inView(box)) continue;
        if (occupied.some((b) => overlaps(box, b))) continue;
        if (obstacles.some((o) => o.id !== node.id && hitsNode(box, o))) continue;
        chosen = { x: pt.x, y: pt.y, box };
        break;
      }
      if (chosen) break;
    }

    // Force-place active/hovered node label directly below even if crowded
    if (!chosen && node.priority >= 95) {
      const cy = Math.min(height - h / 2 - 12, node.y + node.radius + h / 2 + 8);
      const cx = Math.max(w / 2 + 12, Math.min(width - w / 2 - 12, node.x));
      chosen = { x: cx, y: cy, box: boxAt(cx, cy, w, h) };
    }

    if (!chosen) continue;
    occupied.push(chosen.box);
    const dist = Math.hypot(chosen.x - node.x, chosen.y - node.y);
    placed.push({
      ...chosen.box,
      id: node.id,
      text: node.text,
      centerX: chosen.x,
      centerY: chosen.y,
      nodeX: node.x,
      nodeY: node.y,
      nodeRadius: node.radius,
      major: node.major,
      active: node.active,
      muted: node.muted,
      opacity: node.opacity,
      leader: dist > node.radius + h + 14,
    });
  }

  return placed;
}
