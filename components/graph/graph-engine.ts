"use client";

/**
 * 关系图谱画布：活体力导向模拟（网格化斥力 + 边弹簧 + 主题向心，d3-force 的
 * alpha 冷却模型）——主线程 rAF 逐帧步进，打开时节点游向主题星团、拖拽/力学
 * 滑杆把模拟再加热，冷却后静止成图；滚轮缩放、拖拽平移、节点悬停高亮、点击
 * 选中。颜色只放在数据上：节点按来源平台着色，边按类型区分，无装饰。
 */

export type GraphNode = { id: string; k: "a" | "au" | "e"; t: string; s?: string; n?: number };
export type GraphEdge = { s: string; t: string; k: "quote" | "author" | "entity" };

export type SimNode = {
  id: string;
  k: "a" | "au" | "e";
  t: string;
  s?: string;
  /** 实体节点：出现的文章数 */
  n?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  deg: number;
  /** 拖拽钉扎（d3 fx/fy 语义）：拖动中的节点固定在光标处 */
  fx?: number;
  fy?: number;
};

export type PlatformColors = Record<string, string>;

const EDGE_STYLE: Record<GraphEdge["k"], { color: string; alpha: number }> = {
  quote: { color: "#b3543e", alpha: 0.42 },
  entity: { color: "#6b7f5e", alpha: 0.3 },
  author: { color: "#8a8474", alpha: 0.22 },
};

/** 网格化斥力：只和邻近格里的节点算斥力，2180 节点也能实时收敛 */
function repulsionTick(nodes: SimNode[], cell: number, strength: number) {
  const grid = new Map<string, number[]>();
  nodes.forEach((n, i) => {
    const k = `${Math.round(n.x / cell)}:${Math.round(n.y / cell)}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const cx = Math.round(a.x / cell);
    const cy = Math.round(a.y / cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const bucket = grid.get(`${gx}:${gy}`);
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i) continue;
          const b = nodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > cell * cell * 9 || d2 === 0) continue;
          const f = strength / d2;
          const d = Math.sqrt(d2) || 1;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx += fx;
          a.vy += fy;
          b.vx -= fx;
          b.vy -= fy;
        }
      }
    }
  }
}

/** 由边表建邻接表并累计度数——布局与主线程绘制共用。 */
export function buildAdjacency(nodes: SimNode[], edges: GraphEdge[]): Map<string, { other: SimNode; k: GraphEdge["k"] }[]> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, { other: SimNode; k: GraphEdge["k"] }[]>();
  for (const e of edges) {
    const a = byId.get(e.s);
    const b = byId.get(e.t);
    if (!a || !b || a === b) continue;
    (adj.get(a.id) ?? adj.set(a.id, []).get(a.id)!).push({ other: b, k: e.k });
    (adj.get(b.id) ?? adj.set(b.id, []).get(b.id)!).push({ other: a, k: e.k });
    a.deg++;
    b.deg++;
  }
  return adj;
}

export type TopicSim = {
  nodes: SimNode[];
  byId: Map<string, SimNode>;
  edges: GraphEdge[];
  topics: Map<string, { x: number; y: number }>;
  adj: Map<string, { other: SimNode; k: GraphEdge["k"] }[]>;
  /** d3-force 语义的冷却温度：1 起步，每 tick 向 alphaTarget 衰减 */
  alpha: number;
  alphaTarget: number;
};

const ALPHA_DECAY = 0.0228; // ≈300 tick 完全冷却（d3-force 默认）
export const ALPHA_MIN = 0.001;

/** 创建主题聚簇活体模拟：重心排宽椭圆环，文章撒在各自重心附近。 */
export function createTopicSim(nodes: SimNode[], edges: GraphEdge[], init = true): TopicSim {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const W = 3200;
  const H = 2100;
  const topics = new Map<string, { x: number; y: number }>();
  const topicIds = [...new Set(nodes.filter((n) => n.k === "a").map((n) => n.s ?? "unsorted"))];
  topicIds.forEach((tp, i) => {
    const a = (i / topicIds.length) * Math.PI * 2;
    topics.set(tp, { x: W / 2 + Math.cos(a) * 1050, y: H / 2 + Math.sin(a) * 720 });
  });
  if (init) {
    for (const n of nodes) {
      if (n.k === "a") {
        const c = topics.get(n.s ?? "unsorted") ?? { x: W / 2, y: H / 2 };
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * 160;
        n.x = c.x + Math.cos(a) * r;
        n.y = c.y + Math.sin(a) * r;
      } else {
        const a = Math.random() * Math.PI * 2;
        n.x = W / 2 + Math.cos(a) * 520;
        n.y = H / 2 + Math.sin(a) * 380;
      }
    }
  }
  const adj = buildAdjacency(nodes, edges);
  return { nodes, byId, edges, topics, adj, alpha: 1, alphaTarget: 0 };
}

/** 一步物理：alpha 衰减 + 斥力/边弹簧/主题向心（均按 alpha 缩放）+ 钉扎节点。 */
export function simStep(sim: TopicSim, params?: { repel?: number; linkDist?: number; centerK?: number }) {
  sim.alpha += (sim.alphaTarget - sim.alpha) * ALPHA_DECAY;
  const a = sim.alpha;
  const ld = params?.linkDist ?? 80;
  const ck = (params?.centerK ?? 0.02) * 3 * a;
  repulsionTick(sim.nodes, 70, (params?.repel ?? 1500) * a * a);
  for (const e of sim.edges) {
    const p1 = sim.byId.get(e.s);
    const p2 = sim.byId.get(e.t);
    if (!p1 || !p2) continue;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = ((d - ld) / d) * 0.012 * a;
    p1.vx += dx * f;
    p1.vy += dy * f;
    p2.vx -= dx * f;
    p2.vy -= dy * f;
  }
  for (const n of sim.nodes) {
    if (n.fx !== undefined) {
      n.x = n.fx;
      n.vx = 0;
    }
    if (n.fy !== undefined) {
      n.y = n.fy;
      n.vy = 0;
    }
    if (n.k === "a") {
      const c = sim.topics.get(n.s ?? "unsorted");
      if (c && n.fx === undefined && n.fy === undefined) {
        n.vx += (c.x - n.x) * ck;
        n.vy += (c.y - n.y) * ck;
      }
    } else {
      const list = sim.adj.get(n.id);
      if (list && list.length) {
        let sx = 0;
        let sy = 0;
        for (const { other } of list) {
          sx += other.x;
          sy += other.y;
        }
        n.vx += (sx / list.length - n.x) * 0.03 * a;
        n.vy += (sy / list.length - n.y) * 0.03 * a;
      }
    }
    n.vx *= 0.6;
    n.vy *= 0.6;
    n.x += Math.max(-26, Math.min(26, n.vx));
    n.y += Math.max(-26, Math.min(26, n.vy));
  }
  return sim.alpha;
}

export const COMMUNITY_PALETTE = ["#7d9a6f", "#b3543e", "#5f7d9a", "#a9843f", "#8a6f9e", "#4f9a92", "#c07a3f", "#6f8a4f", "#9a5f7d", "#5a7050"];

/**
 * 场景切换过渡（借自 felidae 的 transitionNodes，2D 简化版）：
 * 按节点 id 对齐新旧坐标，旧节点从旧位置滑到新位置，新出现的邻居从它相邻的
 * 旧节点（父节点）位置长出来，而不是凭空跳到圆环上。
 * 返回 null 表示没有可衔接的旧场景（首次渲染、两个场景完全不共享节点）。
 */
export type SceneTransition = {
  from: Map<string, [number, number]>;
  to: Map<string, [number, number]>;
};

export function planTransition(
  nodes: SimNode[],
  adj: Map<string, { other: SimNode; k: GraphEdge["k"] }[]>,
  prev: Map<string, [number, number]> | null,
): SceneTransition | null {
  if (!prev || !prev.size) return null;
  if (!nodes.some((n) => prev.has(n.id))) return null;
  const from = new Map<string, [number, number]>();
  const to = new Map<string, [number, number]>();
  for (const n of nodes) {
    to.set(n.id, [n.x, n.y]);
    const p = prev.get(n.id);
    if (p) {
      from.set(n.id, p);
      continue;
    }
    const parent = (adj.get(n.id) ?? []).find((x) => prev.has(x.other.id));
    from.set(n.id, parent ? prev.get(parent.other.id)! : [n.x, n.y]);
  }
  return { from, to };
}

/** 按缓动系数 e∈[0,1] 把节点摆到过渡中间位置。 */
export function applyTransition(tr: SceneTransition, nodes: SimNode[], e: number) {
  for (const n of nodes) {
    const a = tr.from.get(n.id);
    const b = tr.to.get(n.id);
    if (!a || !b) continue;
    n.x = a[0] + (b[0] - a[0]) * e;
    n.y = a[1] + (b[1] - a[1]) * e;
  }
}

export type LabelPlan = {
  node: SimNode;
  text: string;
  /** 标签中心（世界坐标） */
  x: number;
  y: number;
  /** 药丸宽高（世界坐标） */
  w: number;
  h: number;
  /** 标签被挤离节点时需要一条引线指回去 */
  leader: boolean;
};

const LABEL_H = 16;

/**
 * 标签预算：一圈几十上百个节点全标出来就是一面文字墙。按规模的 ~3.4√n
 * 给上限（6 个节点→10；61→27；128→38；封顶 48），按度数从高到低取；
 * 碰撞放不下的直接跳过，剩下的悬停即见。
 */
export function labelBudget(n: number): number {
  return Math.max(10, Math.min(48, Math.round(Math.sqrt(Math.max(1, n)) * 3.4)));
}

/**
 * 标签摆放（与渲染分离，几何检查脚本可复用同一份逻辑）：
 * - `plain`（局部图，Obsidian 观感）：贴在节点正下方，屏幕恒定字号，无药丸无引线；
 *   和已放的标签或其它节点圆盘相撞就跳过（悬停/选中的永远显示）。
 * - 默认（星系图）：同样贴正下方，调用方用 LOD 过滤好再传进来。
 */
export function planLabels(
  cfg: {
    scale: number;
    radiusOf: (n: SimNode) => number;
    measure: (text: string, px: number) => number;
    order: SimNode[];
    picked?: (n: SimNode) => boolean;
    /** 最多放多少个普通标签（选中/悬停的始终保留） */
    maxLabels?: number;
    /** 局部图：正下方、无引线、撞了就跳过 */
    plain?: boolean;
    /** 需要避开的节点圆盘（局部图用） */
    obstacles?: { id: string; x: number; y: number; r: number }[];
  },
): LabelPlan[] {
  const k = 1 / cfg.scale;
  const h = LABEL_H * k;
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const plans: LabelPlan[] = [];
  const rectOf = (cx: number, cy: number, w: number) => ({ x0: cx - w / 2 - 4 * k, y0: cy - h / 2, x1: cx + w / 2 + 4 * k, y1: cy + h / 2 });
  const hitsPlaced = (r: { x0: number; y0: number; x1: number; y1: number }) =>
    placed.some((p) => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0);
  const hitsObstacle = (r: { x0: number; y0: number; x1: number; y1: number }, id: string) =>
    (cfg.obstacles ?? []).some((o) => {
      if (o.id === id) return false;
      const nx = Math.max(r.x0, Math.min(o.x, r.x1));
      const ny = Math.max(r.y0, Math.min(o.y, r.y1));
      const dx = nx - o.x;
      const dy = ny - o.y;
      const rr = o.r + 2 * k;
      return dx * dx + dy * dy < rr * rr;
    });

  for (const n of cfg.order) {
    const picked = cfg.picked?.(n) ?? false;
    if (!picked && cfg.maxLabels !== undefined && plans.length >= cfg.maxLabels) continue;
    const text = n.t.slice(0, 26);
    const px = n.k === "a" ? 11 : 12.5;
    const w = cfg.measure(text, px);
    const rad = cfg.radiusOf(n);
    // 正下方：与节点圆盘留 5px，和 Obsidian 图上的标签同一个摆法
    const cy = n.y + rad + 5 * k + h / 2;
    const rect = rectOf(n.x, cy, w);
    if (cfg.plain && !picked) {
      if (hitsPlaced(rect) || hitsObstacle(rect, n.id)) continue;
    }
    placed.push(rect);
    plans.push({ node: n, text, x: n.x, y: cy, w, h, leader: false });
  }
  return plans;
}

/**
 * 图谱渲染 v2（依 2025-26 可视化研究）：
 * - 深色底 + 少量饱和主题色：彩色节点在暗场上才「发光」
 * - 度数 √ 缩放半径：枢纽大、叶子小，层次一眼可读
 * - 贝塞尔弧线边：低透明度、按类型着色；邻边聚焦时提亮
 * - 悬停/选中压暗：非邻域降到 0.25，邻域保持全亮（Obsidian 同款，0.1 太狠）
 * - 标签：屏幕恒定字号 + 避让 + 引线；悬停/选中强制显示
 * - 视野外裁剪 + DPR 上限 2（在页面里处理），4000 节点内 Canvas 2D 流畅
 */
export function drawGraph(
  ctx: CanvasRenderingContext2D,
  nodes: SimNode[],
  byId: Map<string, SimNode>,
  edges: GraphEdge[],
  adj: Map<string, { other: SimNode; k: GraphEdge["k"] }[]>,
  opts: {
    width: number;
    height: number;
    scale: number;
    ox: number;
    oy: number;
    hovered: SimNode | null;
    selected: SimNode | null;
    /** 文章节点：主题色（与书架书脊同源，取亮档）；作者/实体另有固定色 */
    colors: PlatformColors;
    show: { quote: boolean; author: boolean; entity: boolean };
    /** 社群模式：给节点按社区上色（Louvain 划分），覆盖主题色 */
    community?: Map<string, number>;
    /** 全部节点显示标签（实体目录模式用） */
    labelsAll?: boolean;
    /** 局部图：Obsidian 式素文字标签（正下方、无药丸、无引线、撞了跳过） */
    labelPlain?: boolean;
    /** 直线连线（局部图，Obsidian 观感）；默认二次贝塞尔弧线 */
    straightLinks?: boolean;
    /** 画布底色（标签底衬用它） */
    ground?: string;
    /** 节点大小倍率 */
    nodeScale?: number;
    /** 连线粗细倍率 */
    linkWidth?: number;
    /** 局部图：整体放大节点（这一屏只有它和它的邻居） */
    nodeBoost?: number;
  },
) {
  const { width, height, scale, ox, oy, ground = "#fcfaf6", nodeScale = 1, linkWidth = 1 } = opts;
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  // 视野包围盒（世界坐标），用于裁剪
  const vx0 = -ox / scale - 60;
  const vy0 = -oy / scale - 60;
  const vx1 = (width - ox) / scale + 60;
  const vy1 = (height - oy) / scale + 60;
  const inView = (n: SimNode) => n.x > vx0 && n.x < vx1 && n.y > vy0 && n.y < vy1;

  const visible = (k: GraphEdge["k"]) => opts.show[k];
  const focus = opts.hovered ?? opts.selected;
  const focusAdj = focus ? new Set((adj.get(focus.id) ?? []).map((x) => x.other.id)) : null;

  // 边：二次贝塞尔弧线，控制点沿中垂线偏移；邻边提亮加粗
  ctx.lineCap = "round";
  for (const e of edges) {
    if (!visible(e.k)) continue;
    const a = byId.get(e.s);
    const b = byId.get(e.t);
    if (!a || !b) continue;
    if ((a.x < vx0 && b.x < vx0) || (a.x > vx1 && b.x > vx1) || (a.y < vy0 && b.y < vy0) || (a.y > vy1 && b.y > vy1)) continue;
    const isFocus = focusAdj && (a.id === focus?.id || b.id === focus?.id);
    const style = EDGE_STYLE[e.k];
    // Obsidian 焦点感：悬停/选中时相关连线接近全亮，其余压到几乎看不见
    ctx.globalAlpha = isFocus ? 0.92 : focusAdj ? style.alpha * 0.14 : style.alpha;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = ((isFocus ? 1.8 : 1) * linkWidth) / scale;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    if (opts.straightLinks) {
      ctx.lineTo(b.x, b.y);
    } else {
      const mx = (a.x + b.x) / 2 + (b.y - a.y) * 0.1;
      const my = (a.y + b.y) / 2 - (b.x - a.x) * 0.1;
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 节点：√度数半径、全透明度饱和填充
  const radiusOf = (n: SimNode) => {
    const base = n.k === "au" ? 4.5 + Math.sqrt(n.deg) * 1.4 : n.k === "e" ? 5 + Math.sqrt(n.n ?? 1) * 1.9 : 2.6 + Math.sqrt(n.deg) * 2.3;
    return base * (opts.nodeBoost ?? 1);
  };
  for (const n of nodes) {
    if (!inView(n)) continue;
    const isFocus = !focusAdj || focusAdj.has(n.id) || n === focus;
    const r = (radiusOf(n) + (n === opts.hovered ? 2 : 0)) * nodeScale;
    ctx.globalAlpha = isFocus ? 1 : 0.14;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    if (n.k === "e") {
      ctx.strokeStyle = opts.community ? COMMUNITY_PALETTE[(opts.community.get(n.id) ?? 0) % COMMUNITY_PALETTE.length] : "#8a8474";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else {
      ctx.fillStyle = opts.community
        ? COMMUNITY_PALETTE[(opts.community.get(n.id) ?? 0) % COMMUNITY_PALETTE.length]
        : n.k === "au"
          ? "#b5ac9c"
          : opts.colors[n.s ?? "unsorted"] ?? "#7b776f";
      ctx.fill();
    }
    if (n === opts.hovered || n === opts.selected) {
      ctx.strokeStyle = "#1d1b18";
      ctx.lineWidth = 1.8 / scale;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // 标签：屏幕恒定字号，Obsidian 观感——素文字 + 底色描边当光晕，
  // 不再画白色药丸和引线。局部图贴在节点正下方，撞到别的标签/节点就跳过；
  // 星系图先在调用处按 LOD 过滤。
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const labelDeg = Math.max(3, Math.round(9 - scale * 4));
  const isPicked = (n: SimNode) => n === opts.hovered || n === opts.selected;
  const order = opts.labelPlain
    ? [...nodes].filter(inView).sort((a, b) => Number(isPicked(b)) - Number(isPicked(a)) || b.deg - a.deg || (b.n ?? 0) - (a.n ?? 0))
    : nodes;
  const eligible = opts.labelPlain
    ? order.filter((n) => isPicked(n) || n.deg > 0)
    : order.filter((n) => {
        if (!inView(n)) return false;
        const inFocusZone = !focusAdj || focusAdj.has(n.id) || n === focus;
        return opts.labelsAll || isPicked(n) || (inFocusZone && (n.k !== "a" ? n.deg >= Math.max(2, labelDeg - 2) : n.deg >= labelDeg));
      });
  const plans = planLabels({
    scale,
    radiusOf,
    order: eligible,
    picked: isPicked,
    plain: opts.labelPlain,
    maxLabels: opts.labelPlain ? labelBudget(eligible.length) : undefined,
    obstacles: opts.labelPlain
      ? nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, r: radiusOf(n) * nodeScale }))
      : undefined,
    measure: (text, px) => {
      ctx.font = `${px / scale}px sans-serif`;
      return ctx.measureText(text).width;
    },
  });
  ctx.lineJoin = "round";
  for (const p of plans) {
    const n = p.node;
    const picked = isPicked(n);
    // 焦点降噪也作用到标签：悬停/选中时无关节点的名字一起淡出
    const dimmed = focusAdj && !picked && !focusAdj.has(n.id) && n !== focus;
    ctx.globalAlpha = dimmed ? 0.22 : 1;
    ctx.font = `${(n.k === "a" ? 11 : 12.5) / scale}px sans-serif`;
    // 描边用画布底色，等于给文字加一圈柔和光晕，线从字下穿过也不糊
    ctx.strokeStyle = ground;
    ctx.lineWidth = 3.2 / scale;
    ctx.strokeText(p.text, p.x, p.y);
    ctx.fillStyle = picked ? "#1d1b18" : n.k === "a" ? "#5a5348" : "#35302a";
    ctx.fillText(p.text, p.x, p.y);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

export function hitTest(nodes: SimNode[], mx: number, my: number, scale: number): SimNode | null {
  let best: SimNode | null = null;
  let bestD = 14 / scale;
  for (const n of nodes) {
    const d = Math.hypot(n.x - mx, n.y - my);
    if (d < Math.max(bestD, 8)) {
      best = n;
      bestD = d;
    }
  }
  return best;
}


/** 实体目录布局：按出现次数排序，网格排布。 */
export function layoutEntityGrid(entities: SimNode[]) {
  const sorted = [...entities].sort((a, b) => (b.n ?? 0) - (a.n ?? 0) || b.deg - a.deg);
  const cols = Math.ceil(Math.sqrt(Math.max(1, sorted.length)));
  const gapX = 190;
  const gapY = 140;
  sorted.forEach((n, i) => {
    n.x = 220 + (i % cols) * gapX;
    n.y = 170 + Math.floor(i / cols) * gapY;
  });
}

/** 节点盘径（世界坐标，已含局部图 1.3x 放大）：斥力碰撞与标签避让共用 */
export function nodeDisc(n: SimNode): number {
  const base =
    n.k === "au"
      ? 4.5 + Math.sqrt(Math.max(1, n.deg)) * 1.4
      : n.k === "e"
        ? 5 + Math.sqrt(Math.max(1, n.n ?? n.deg ?? 1)) * 1.9
        : 2.6 + Math.sqrt(Math.max(1, n.deg)) * 2.3;
  return base * 1.3;
}

/** FNV-1a → [0,1)：初始撒点的确定性抖动（不用 Math.random，每次打开同一张图） */
function hash01(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h / 4294967296;
}

/**
 * 局部图活体模拟（Obsidian local graph 的力导向本质）：
 * 圆心钉在原点；其余节点受库仑斥力（近距截断）、边弹簧（圆心边略长、
 * 二跳边短）、硬碰撞（位置修正，保证两节点不叠）三者平衡，松弛成有机云团，
 * 而不是几何正圆。拖动任意节点钉住后，周围节点会被拉开/拽回。
 */
export type EgoSim = {
  nodes: SimNode[];
  byId: Map<string, SimNode>;
  edges: GraphEdge[];
  adj: Map<string, { other: SimNode; k: GraphEdge["k"] }[]>;
  centerId: string;
  alpha: number;
  alphaTarget: number;
};

const EGO_DECAY = 0.04;
const EGO_REPEL = 26000;
const EGO_FAR = 620;
const EGO_SPRING_K = 0.05;
const EGO_REST_CENTER = 150;
const EGO_REST_LEAF = 100;

function seedEgo(sim: EgoSim) {
  const center = sim.byId.get(sim.centerId)!;
  center.x = 0;
  center.y = 0;
  center.vx = 0;
  center.vy = 0;
  center.fx = 0;
  center.fy = 0;
  // 一圈邻居：黄金角均匀撒开 + 按 id 哈希抖动，打破正圆；物理再把它揉成云
  const GA = Math.PI * (3 - Math.sqrt(5));
  const ring1 = sim.nodes.filter((n) => n.id !== sim.centerId && (sim.adj.get(sim.centerId) ?? []).some((x) => x.other.id === n.id));
  const ring1Ids = new Set(ring1.map((n) => n.id));
  const R0 = 140 + Math.sqrt(Math.max(1, ring1.length)) * 46;
  ring1.forEach((n, i) => {
    const a = i * GA + (hash01(n.id) - 0.5) * 0.9;
    const r = R0 * (0.82 + hash01(n.id + ":r") * 0.36);
    n.x = Math.cos(a) * r;
    n.y = Math.sin(a) * r;
  });
  // 二跳节点先落在某个一环父节点外侧，再由弹簧拉出去
  for (const n of sim.nodes) {
    if (n.id === sim.centerId || ring1Ids.has(n.id)) continue;
    const parent = (sim.adj.get(n.id) ?? []).find((x) => ring1Ids.has(x.other.id))?.other;
    const px = parent?.x ?? 0;
    const py = parent?.y ?? 0;
    const a = Math.atan2(py, px) + (hash01(n.id) - 0.5) * 1.4;
    const r = 70 + hash01(n.id + ":d") * 50;
    n.x = px + Math.cos(a) * r;
    n.y = py + Math.sin(a) * r;
  }
  for (const n of sim.nodes) {
    n.vx = 0;
    n.vy = 0;
  }
}

/** 一步物理：alpha 冷却 + 斥力 + 弹簧 + 积分 + 碰撞位置修正。返回新 alpha。 */
export function egoSimStep(sim: EgoSim): number {
  sim.alpha += (sim.alphaTarget - sim.alpha) * EGO_DECAY;
  const a = sim.alpha;
  if (a < ALPHA_MIN) return sim.alpha;
  const ns = sim.nodes;

  // 1) 库仑斥力（速度增量）
  for (let i = 0; i < ns.length; i++) {
    const p = ns[i];
    for (let j = i + 1; j < ns.length; j++) {
      const q = ns[j];
      let dx = q.x - p.x;
      let dy = q.y - p.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1e-4) {
        const h = hash01(p.id + "|" + q.id) * Math.PI * 2;
        dx = Math.cos(h);
        dy = Math.sin(h);
        d2 = 1;
      }
      if (d2 > EGO_FAR * EGO_FAR) continue;
      const d = Math.sqrt(d2);
      const f = (EGO_REPEL * a) / d2;
      const ux = dx / d;
      const uy = dy / d;
      p.vx -= ux * f;
      p.vy -= uy * f;
      q.vx += ux * f;
      q.vy += uy * f;
    }
  }

  // 2) 边弹簧
  for (const e of sim.edges) {
    const p = sim.byId.get(e.s);
    const q = sim.byId.get(e.t);
    if (!p || !q) continue;
    const rest = p.id === sim.centerId || q.id === sim.centerId ? EGO_REST_CENTER : EGO_REST_LEAF;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    const f = ((d - rest) / d) * EGO_SPRING_K * a;
    p.vx += dx * f;
    p.vy += dy * f;
    q.vx -= dx * f;
    q.vy -= dy * f;
  }

  // 3) 积分 + 阻尼 + 钉扎（fx/fy：圆心固定，拖拽中的节点跟手）
  for (const n of ns) {
    if (n.fx !== undefined) {
      n.x = n.fx;
      n.vx = 0;
    }
    if (n.fy !== undefined) {
      n.y = n.fy;
      n.vy = 0;
    }
    if (n.fx !== undefined || n.fy !== undefined) continue;
    n.vx *= 0.55;
    n.vy *= 0.55;
    n.x += Math.max(-28, Math.min(28, n.vx));
    n.y += Math.max(-28, Math.min(28, n.vy));
  }

  // 4) 碰撞：位置修正（不受 alpha 衰减影响，收敛末端也保证不叠）
  // 盘径先算一次；平方距离先筛掉没碰的（O(n²) 里 99% 的 pair 在这里直接滑过）
  const discs = ns.map(nodeDisc);
  for (let i = 0; i < ns.length; i++) {
    const p = ns[i];
    const di = discs[i];
    for (let j = i + 1; j < ns.length; j++) {
      const minD = di + discs[j] + 14;
      const q = ns[j];
      let dx = q.x - p.x;
      let dy = q.y - p.y;
      let d2 = dx * dx + dy * dy;
      if (d2 >= minD * minD) continue;
      let d = Math.sqrt(d2);
      if (d < 1e-3) {
        const h = hash01(p.id + "|" + q.id) * Math.PI * 2;
        dx = Math.cos(h);
        dy = Math.sin(h);
        d = 1;
      }
      const ux = dx / d;
      const uy = dy / d;
      const overlap = minD - d;
      const pPin = p.fx !== undefined || p.fy !== undefined;
      const qPin = q.fx !== undefined || q.fy !== undefined;
      if (pPin && qPin) continue;
      if (pPin) {
        q.x += ux * overlap;
        q.y += uy * overlap;
      } else if (qPin) {
        p.x -= ux * overlap;
        p.y -= uy * overlap;
      } else {
        p.x -= ux * overlap * 0.5;
        p.y -= uy * overlap * 0.5;
        q.x += ux * overlap * 0.5;
        q.y += uy * overlap * 0.5;
      }
    }
  }
  return sim.alpha;
}

/** 冷却到底（同步预跑）：打开/换圆心时直接得到稳定布局，之后只在拖拽时活跑 */
export function prewarmEgo(sim: EgoSim, maxTicks = 260) {
  let t = 0;
  while (sim.alpha > ALPHA_MIN && t < maxTicks) {
    egoSimStep(sim);
    t++;
  }
  sim.alpha = 0;
  sim.alphaTarget = 0;
  for (const n of sim.nodes) {
    n.vx = 0;
    n.vy = 0;
  }
  return t;
}

/**
 * 局部图场景：中心 + 一跳邻居（+ 二跳，可选 cap）。跳数只决定纳入哪些节点；
 * 位置由力导向模拟松弛出来（同中心重开结果一致，确定性撒点）。
 */
export function egoScene(all: GraphNode[], edges: GraphEdge[], centerId: string, depth: 1 | 2, cap = 140) {
  const byIdAll = new Map(all.map((n) => [n.id, n]));
  if (!byIdAll.has(centerId)) return null;

  const degOf = new Map<string, number>();
  const nbrs = new Map<string, string[]>();
  for (const e of edges) {
    degOf.set(e.s, (degOf.get(e.s) ?? 0) + 1);
    degOf.set(e.t, (degOf.get(e.t) ?? 0) + 1);
    (nbrs.get(e.s) ?? nbrs.set(e.s, []).get(e.s)!).push(e.t);
    (nbrs.get(e.t) ?? nbrs.set(e.t, []).get(e.t)!).push(e.s);
  }

  const mk = (id: string): SimNode => ({ ...byIdAll.get(id)!, x: 0, y: 0, vx: 0, vy: 0, deg: 0 });
  const seen = new Set<string>([centerId]);
  const ring1 = [...new Set(nbrs.get(centerId) ?? [])]
    .filter((id) => byIdAll.has(id))
    .sort((a, b) => (degOf.get(b) ?? 0) - (degOf.get(a) ?? 0));
  for (const id of ring1) seen.add(id);

  const nodes: SimNode[] = [mk(centerId), ...ring1.map(mk)];
  if (depth === 2) {
    const pool = new Set<string>();
    for (const id of ring1) for (const o of nbrs.get(id) ?? []) if (!seen.has(o) && byIdAll.has(o)) pool.add(o);
    for (const id of [...pool].sort((a, b) => (degOf.get(b) ?? 0) - (degOf.get(a) ?? 0)).slice(0, cap)) nodes.push(mk(id));
  }
  const ids = new Set(nodes.map((n) => n.id));
  const local = edges.filter((e) => ids.has(e.s) && ids.has(e.t));
  const adj = buildAdjacency(nodes, local);
  const sim: EgoSim = {
    nodes,
    byId: new Map(nodes.map((n) => [n.id, n])),
    edges: local,
    adj,
    centerId,
    alpha: 1,
    alphaTarget: 0,
  };
  seedEgo(sim);
  prewarmEgo(sim);
  return { nodes: sim.nodes, byId: sim.byId, edges: sim.edges, adj: sim.adj, sim };
}
