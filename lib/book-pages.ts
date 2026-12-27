"use client";

import { readingMinutes, undash, type Article, type Block } from "./article";
import type { DocIndex } from "./doc";
import type { Gloss, Highlight } from "./store";
import type { Marker, Settings } from "./settings";
import { spanIn } from "./anchor";

/** Logical page dimensions (classic octavo book aspect ~0.703). */
export const PAGE_W = 900;
export const PAGE_H = 1280;
/** Backing pixel scale for razor-sharp serif rendering on 3D curved meshes. */
export const PAGE_SCALE = 1.5;

export type LineBox = {
  blockId: string;
  blockType: Block["type"];
  /** Character offset range inside block plain text. */
  start: number;
  end: number;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  font: string;
  align: "left" | "center" | "justify";
  italic?: boolean;
  bold?: boolean;
  muted?: boolean;
};

export type BookPage = {
  /** 1-based page number. */
  num: number;
  /** Running header label for this page. */
  header: string;
  /** First block id appearing on this page (for syncing progress & mode switches). */
  firstBlockId: string | null;
  /** All block ids appearing on this page. */
  blockIds: string[];
  lines: LineBox[];
  /** Optional opener ornament divider line y. */
  ruleY?: number;
  /** Colophon ornament on the final page. */
  colophonY?: number;
};

export type BookTypography = {
  serif: string;
  sans: string;
  size: number;
  leading: number;
  dark: boolean;
  paperBg: string;
  ink: string;
  inkMuted: string;
  rubric: string;
};

const MARKER_RGBA: Record<Marker, { light: string; dark: string }> = {
  yellow: { light: "rgba(242, 196, 56, 0.44)", dark: "rgba(240, 196, 70, 0.28)" },
  green: { light: "rgba(124, 198, 111, 0.40)", dark: "rgba(124, 198, 111, 0.26)" },
  blue: { light: "rgba(106, 168, 240, 0.38)", dark: "rgba(106, 168, 240, 0.26)" },
  pink: { light: "rgba(240, 132, 172, 0.40)", dark: "rgba(240, 132, 172, 0.26)" },
};

const LEADING_MAP: Record<Settings["leading"], number> = {
  tight: 1.46,
  normal: 1.58,
  loose: 1.72,
};

/** Resolve live computed fonts & palette from the document so book pages match Gloss settings. */
export function resolveBookTypography(settings: Settings, dark: boolean): BookTypography {
  const cs = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const rawSerif = cs?.getPropertyValue("--font-serif").trim();
  const rawBook = cs?.getPropertyValue("--font-book").trim();
  const rawSans = cs?.getPropertyValue("--font-sans").trim();
  const rawLegible = cs?.getPropertyValue("--font-legible").trim();

  const fallbackSerif = '"Iowan Old Style", Georgia, "Songti SC", "Noto Serif SC", serif';
  const fallbackSans = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

  const serif =
    settings.face === "book"
      ? rawBook || fallbackSerif
      : settings.face === "sans"
        ? rawSans || fallbackSans
        : settings.face === "legible"
          ? rawLegible || fallbackSans
          : rawSerif || fallbackSerif;
  const sans = rawSans || fallbackSans;

  const rubric = cs?.getPropertyValue("--rubric").trim() || (dark ? "#ef7a50" : "#c1401b");
  const size = Math.round(24 + (settings.size - 20) * 1.15);

  return {
    serif,
    sans,
    size: Math.max(19, Math.min(34, size)),
    leading: LEADING_MAP[settings.leading] ?? 1.58,
    dark,
    paperBg: dark ? "#1f1d1a" : settings.theme === "sepia" ? "#efe3c9" : settings.theme === "snow" ? "#fbfaf7" : "#f4efe4",
    ink: dark ? "#e5dfd2" : "#1c1915",
    inkMuted: dark ? "#9a9284" : "#6f675b",
    rubric,
  };
}

/** Tokenize text into wrappable segments (Latin words + individual CJK characters). */
function tokenize(text: string): { tok: string; start: number; end: number; space: boolean }[] {
  const out: { tok: string; start: number; end: number; space: boolean }[] = [];
  let i = 0;
  const n = text.length;
  const isCJK = (ch: string) => /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch);
  const noBreakStart = /^[，。、；：！？）》】」』”’.,;:!?)\]]$/;

  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      const s = i;
      while (i < n && /\s/.test(text[i])) i++;
      out.push({ tok: " ", start: s, end: i, space: true });
      continue;
    }
    if (isCJK(ch)) {
      let end = i + 1;
      // Keep closing CJK punctuation attached to the preceding glyph.
      while (end < n && noBreakStart.test(text[end])) end++;
      out.push({ tok: text.slice(i, end), start: i, end, space: false });
      i = end;
      continue;
    }
    const s = i;
    while (i < n && !/\s/.test(text[i]) && !isCJK(text[i])) i++;
    out.push({ tok: text.slice(s, i), start: s, end: i, space: false });
  }
  return out;
}

type WrappedLine = { text: string; start: number; end: number; isLast: boolean };

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number, firstIndent = 0): WrappedLine[] {
  const tokens = tokenize(text);
  if (!tokens.length) return [];

  const lines: WrappedLine[] = [];
  let cur = "";
  let lineStart = tokens[0].start;
  let lineEnd = tokens[0].start;
  let limit = maxW - firstIndent;

  for (const t of tokens) {
    if (!cur && t.space) {
      lineStart = t.end;
      continue;
    }
    const next = cur + t.tok;
    if (cur && ctx.measureText(next.trimEnd()).width > limit) {
      lines.push({ text: cur.trimEnd(), start: lineStart, end: lineEnd, isLast: false });
      cur = t.space ? "" : t.tok;
      lineStart = t.space ? t.end : t.start;
      lineEnd = t.end;
      limit = maxW;
    } else {
      if (!cur) lineStart = t.start;
      cur = next;
      lineEnd = t.end;
    }
  }
  if (cur.trim().length > 0) {
    lines.push({ text: cur.trimEnd(), start: lineStart, end: lineEnd, isLast: true });
  }
  if (lines.length) lines[lines.length - 1].isLast = true;
  return lines;
}

/**
 * Paginate an entire Gloss article into fine-press book pages with exact line/character hitboxes.
 */
export function paginateArticle(
  article: Article,
  ix: DocIndex,
  typo: BookTypography,
  translation?: Record<number, string> | null
): BookPage[] {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;

  const marginTop = 148;
  const marginBottom = 1142;
  const marginInner = 98;
  const marginOuter = 94;
  const contentW = PAGE_W - marginInner - marginOuter;

  const bodySize = typo.size;
  const bodyLH = Math.round(bodySize * typo.leading);
  const bodyFont = `400 ${bodySize}px ${typo.serif}`;
  const quoteFont = `italic 400 ${Math.round(bodySize * 0.94)}px ${typo.serif}`;
  const h2Size = Math.round(bodySize * 1.32);
  const h2LH = Math.round(h2Size * 1.24);
  const h2Font = `italic 400 ${h2Size}px ${typo.serif}`;
  const h3Size = Math.round(bodySize * 1.08);
  const h3LH = Math.round(h3Size * 1.3);
  const h3Font = `500 ${h3Size}px ${typo.serif}`;
  const codeFont = `400 ${Math.round(bodySize * 0.78)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const titleSize = Math.min(46, Math.max(30, article.title.length > 52 ? 32 : article.title.length > 28 ? 38 : 44));
  const titleFont = `italic 400 ${titleSize}px ${typo.serif}`;
  const dekFont = `italic 400 ${Math.round(bodySize * 0.96)}px ${typo.serif}`;
  const byFont = `400 ${Math.round(bodySize * 0.76)}px ${typo.sans}`;

  const pages: BookPage[] = [];
  let currentSection = undash(article.author || article.title);
  let y = marginTop;

  const leftMarginOf = (pageNum: number) => (pageNum % 2 === 1 ? marginOuter : marginInner);

  const startPage = (): BookPage => {
    const num = pages.length + 1;
    const page: BookPage = {
      num,
      header: num % 2 === 1 ? undash(article.title) : currentSection || undash(article.title),
      firstBlockId: null,
      blockIds: [],
      lines: [],
    };
    pages.push(page);
    y = marginTop;
    return page;
  };

  let curPage = startPage();

  const ensureSpace = (needed: number) => {
    if (y + needed > marginBottom && curPage.lines.length > 0) {
      curPage = startPage();
    }
  };

  const trackBlock = (page: BookPage, blockId: string) => {
    if (!page.firstBlockId) page.firstBlockId = blockId;
    if (!page.blockIds.includes(blockId)) page.blockIds.push(blockId);
  };

  // --- Classic Book Chapter / Title Opener on Page 1 ---
  y = 205;
  ctx.font = titleFont;
  const titleLines = wrapText(ctx, undash(article.title), contentW - 24);
  for (const tl of titleLines) {
    const x = leftMarginOf(curPage.num);
    curPage.lines.push({
      blockId: "__title__",
      blockType: "h2",
      start: 0,
      end: 0,
      text: tl.text,
      x,
      y,
      w: contentW,
      h: Math.round(titleSize * 1.18),
      font: titleFont,
      align: "center",
      italic: true,
    });
    y += Math.round(titleSize * 1.18);
  }

  if (article.author || article.published) {
    y += 14;
    ctx.font = byFont;
    const byLine = undash(
      [article.author, article.published, `${readingMinutes(ix.words)} min`].filter(Boolean).join("  ·  ")
    );
    curPage.lines.push({
      blockId: "__byline__",
      blockType: "note",
      start: 0,
      end: 0,
      text: byLine,
      x: leftMarginOf(curPage.num),
      y,
      w: contentW,
      h: Math.round(bodySize * 1.1),
      font: byFont,
      align: "center",
      muted: true,
    });
    y += Math.round(bodySize * 1.4);
  }

  if (article.dek) {
    y += 8;
    ctx.font = dekFont;
    const dekLines = wrapText(ctx, undash(article.dek), contentW - 40);
    for (const dl of dekLines) {
      curPage.lines.push({
        blockId: "__dek__",
        blockType: "note",
        start: 0,
        end: 0,
        text: dl.text,
        x: leftMarginOf(curPage.num) + 20,
        y,
        w: contentW - 40,
        h: Math.round(bodySize * 1.4),
        font: dekFont,
        align: "center",
        italic: true,
        muted: true,
      });
      y += Math.round(bodySize * 1.4);
    }
  }

  y += 18;
  curPage.ruleY = y;
  y += 42;

  // --- Body Blocks ---
  let prevType: Block["type"] | null = null;
  for (const block of article.blocks) {
    const raw = undash(ix.texts.get(block.id) ?? "");
    if (!raw.trim()) continue;

    if (block.type === "h2" || block.type === "h3") {
      currentSection = raw.trim();
      const font = block.type === "h2" ? h2Font : h3Font;
      const lh = block.type === "h2" ? h2LH : h3LH;
      ctx.font = font;
      const wrapped = wrapText(ctx, raw, contentW - 16);
      // Avoid orphan headings at the foot of a page.
      ensureSpace(wrapped.length * lh + bodyLH * 2 + 24);
      if (y > marginTop + 8) y += Math.round(bodyLH * 0.72);
      for (const wl of wrapped) {
        const x = leftMarginOf(curPage.num);
        trackBlock(curPage, block.id);
        curPage.lines.push({
          blockId: block.id,
          blockType: block.type,
          start: wl.start,
          end: wl.end,
          text: wl.text,
          x,
          y,
          w: contentW,
          h: lh,
          font,
          align: block.type === "h2" ? "center" : "left",
          italic: block.type === "h2",
        });
        y += lh;
      }
      y += Math.round(bodyLH * 0.42);
      prevType = block.type;
      continue;
    }

    const isQuote = block.type === "quote";
    const isPre = block.type === "pre";
    const isList = block.type === "li";
    const font = isPre ? codeFont : isQuote ? quoteFont : bodyFont;
    const lh = isPre ? Math.round(bodyLH * 0.84) : isQuote ? Math.round(bodyLH * 0.96) : bodyLH;
    const indentLeft = isQuote ? 34 : isList ? 26 : 0;
    const indentRight = isQuote ? 24 : 0;
    const firstIndent = block.type === "p" && prevType === "p" ? Math.round(bodySize * 1.5) : 0;

    if (prevType && prevType !== "p" && block.type === "p") {
      y += Math.round(bodyLH * 0.25);
    } else if (isQuote || isPre) {
      y += Math.round(bodyLH * 0.35);
    }

    ctx.font = font;
    const maxLineW = contentW - indentLeft - indentRight;
    const wrapped = wrapText(ctx, isList ? `•  ${raw}` : raw, maxLineW, firstIndent);

    for (let li = 0; li < wrapped.length; li++) {
      const wl = wrapped[li];
      ensureSpace(lh);
      const baseX = leftMarginOf(curPage.num) + indentLeft;
      const lineIndent = li === 0 ? firstIndent : 0;
      trackBlock(curPage, block.id);
      curPage.lines.push({
        blockId: block.id,
        blockType: block.type,
        start: Math.max(0, wl.start - (isList ? 3 : 0)),
        end: Math.max(0, wl.end - (isList ? 3 : 0)),
        text: wl.text,
        x: baseX + lineIndent,
        y,
        w: maxLineW - lineIndent,
        h: lh,
        font,
        align: isPre || isList || wl.isLast ? "left" : "justify",
        italic: isQuote,
        muted: block.type === "note",
      });
      y += lh;
    }

    // Optional inline translation underneath the paragraph.
    const n = ix.numbers.get(block.id);
    const tr = n !== undefined && translation ? translation[n] : undefined;
    if (tr) {
      const trFont = `400 ${Math.round(bodySize * 0.88)}px ${typo.serif}`;
      const trLH = Math.round(bodyLH * 0.92);
      ctx.font = trFont;
      const trWrapped = wrapText(ctx, undash(tr), contentW - 22);
      y += 4;
      for (const tw of trWrapped) {
        ensureSpace(trLH);
        curPage.lines.push({
          blockId: block.id,
          blockType: "note",
          start: 0,
          end: 0,
          text: tw.text,
          x: leftMarginOf(curPage.num) + 18,
          y,
          w: contentW - 22,
          h: trLH,
          font: trFont,
          align: "left",
          muted: true,
        });
        y += trLH;
      }
      y += Math.round(bodyLH * 0.35);
    }

    if (isQuote || isPre) {
      y += Math.round(bodyLH * 0.35);
    } else if (block.type !== "p") {
      y += Math.round(bodyLH * 0.18);
    }
    prevType = block.type;
  }

  // Final ornament colophon
  if (y + 52 <= marginBottom) {
    curPage.colophonY = y + 36;
  }

  return pages;
}

/** Draw justified text cleanly onto a canvas line (classic fine-press typography). */
function drawJustified(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number) {
  const words = text.split(" ");
  if (words.length <= 1) {
    // CJK line justification: distribute slight extra space between glyphs if close to full width.
    const natural = ctx.measureText(text).width;
    if (text.length > 8 && natural > maxW * 0.78 && natural < maxW) {
      const extra = (maxW - natural) / (text.length - 1);
      let cx = x;
      for (const ch of text) {
        ctx.fillText(ch, cx, y);
        cx += ctx.measureText(ch).width + extra;
      }
      return;
    }
    ctx.fillText(text, x, y);
    return;
  }
  const wordsW = words.reduce((acc, w) => acc + ctx.measureText(w).width, 0);
  const gap = (maxW - wordsW) / (words.length - 1);
  // Don't stretch weirdly sparse lines.
  if (gap > ctx.measureText(" ").width * 3.2 || gap < 0) {
    ctx.fillText(text, x, y);
    return;
  }
  let cx = x;
  for (let i = 0; i < words.length; i++) {
    ctx.fillText(words[i], cx, y);
    cx += ctx.measureText(words[i]).width + gap;
  }
}

/** Subtle seeded paper tooth texture (cached once per light/dark paper tint). */
const grainCache = new Map<string, HTMLCanvasElement>();
function getPaperGrain(baseColor: string, dark: boolean): HTMLCanvasElement {
  const key = `${baseColor}|${dark ? 1 : 0}`;
  const hit = grainCache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(256, 256);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rand();
    const shade = dark ? (v > 0.5 ? 255 : 0) : v > 0.5 ? 110 : 60;
    img.data[i] = shade;
    img.data[i + 1] = shade;
    img.data[i + 2] = Math.max(0, shade - 8);
    img.data[i + 3] = Math.round((dark ? 7 : 10) * Math.abs(v - 0.5) * 2);
  }
  ctx.putImageData(img, 0, 0);
  grainCache.set(key, c);
  return c;
}

/**
 * Render one paginated BookPage onto a crisp high-DPI HTMLCanvasElement,
 * including subtle verso shine-through, highlights, vermilion gloss underlines,
 * fine-press running headers, and oldstyle page numbers.
 */
export function renderBookPageCanvas(
  page: BookPage | null,
  versoPage: BookPage | null,
  typo: BookTypography,
  ix: DocIndex,
  highlights: Highlight[],
  glosses: Gloss[],
  activeGlossId: string | null,
  side: "left" | "right"
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(PAGE_W * PAGE_SCALE);
  canvas.height = Math.round(PAGE_H * PAGE_SCALE);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(PAGE_SCALE, PAGE_SCALE);

  // 1. Paper ground + subtle warm edge ageing
  ctx.fillStyle = typo.paperBg;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // Subtle paper tooth
  const pat = ctx.createPattern(getPaperGrain(typo.paperBg, typo.dark), "repeat");
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  }

  // Subtle organic edge toning (Folio antique/wove feel)
  const edgeGrad = ctx.createRadialGradient(
    PAGE_W * (side === "left" ? 0.55 : 0.45),
    PAGE_H * 0.46,
    PAGE_W * 0.25,
    PAGE_W * 0.5,
    PAGE_H * 0.5,
    PAGE_H * 0.72
  );
  edgeGrad.addColorStop(0, "rgba(255,255,255,0)");
  edgeGrad.addColorStop(1, typo.dark ? "rgba(0,0,0,0.22)" : "rgba(128,106,72,0.08)");
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // 2. Subtle reversed verso shine-through (like real 100g book paper!)
  if (versoPage && versoPage.lines.length > 0) {
    ctx.save();
    ctx.translate(PAGE_W, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = typo.dark ? 0.025 : 0.036;
    ctx.fillStyle = typo.ink;
    ctx.textBaseline = "alphabetic";
    for (const line of versoPage.lines) {
      ctx.font = line.font;
      if (line.align === "center") {
        ctx.textAlign = "center";
        ctx.fillText(line.text, line.x + line.w / 2, line.y + line.h * 0.76);
      } else {
        ctx.textAlign = "left";
        ctx.fillText(line.text, line.x, line.y + line.h * 0.76);
      }
    }
    ctx.restore();
  }

  if (!page) return canvas;

  // 3. Running header (small-caps tracked uppercase, Folio style)
  ctx.save();
  ctx.font = `400 15px ${typo.serif}`;
  ctx.fillStyle = typo.inkMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const headerText = page.header.toUpperCase().slice(0, 48);
  const headX = side === "left" ? PAGE_W * 0.49 : PAGE_W * 0.51;
  // Manual letter spacing for classical small-caps header
  const spaced = headerText.split("").join("\u200A");
  ctx.fillText(spaced, headX, 94);
  ctx.restore();

  // 4. Opener divider rule if present
  if (page.ruleY) {
    ctx.save();
    ctx.strokeStyle = typo.dark ? "rgba(255,255,255,0.16)" : "rgba(40,32,22,0.22)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(PAGE_W / 2 - 44, page.ruleY);
    ctx.lineTo(PAGE_W / 2 + 44, page.ruleY);
    ctx.stroke();
    ctx.restore();
  }

  // Build quick per-block mark lookup for highlights & glosses
  const hlByBlock = new Map<string, { from: number; to: number; color: Marker }[]>();
  for (const h of highlights) {
    const si = ix.order.get(h.anchor.start.b) ?? 0;
    const ei = ix.order.get(h.anchor.end.b) ?? si;
    for (let i = si; i <= ei; i++) {
      const b = ix.article.blocks[i];
      if (!b) continue;
      const sp = spanIn(h.anchor, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
      if (sp) {
        const list = hlByBlock.get(b.id) ?? [];
        list.push({ from: sp[0], to: sp[1], color: h.color ?? "yellow" });
        hlByBlock.set(b.id, list);
      }
    }
  }

  const glossByBlock = new Map<string, { from: number; to: number; id: string }[]>();
  for (const g of glosses) {
    if (!g.anchor) continue;
    const si = ix.order.get(g.anchor.start.b) ?? 0;
    const ei = ix.order.get(g.anchor.end.b) ?? si;
    for (let i = si; i <= ei; i++) {
      const b = ix.article.blocks[i];
      if (!b) continue;
      const sp = spanIn(g.anchor, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
      if (sp) {
        const list = glossByBlock.get(b.id) ?? [];
        list.push({ from: sp[0], to: sp[1], id: g.id });
        glossByBlock.set(b.id, list);
      }
    }
  }

  // 5. Render highlights & gloss underlines UNDER the crisp printed ink
  for (const line of page.lines) {
    if (line.end <= line.start) continue;
    const lineHls = hlByBlock.get(line.blockId);
    const lineGlosses = glossByBlock.get(line.blockId);
    if (!lineHls && !lineGlosses) continue;

    ctx.font = line.font;
    const lineLen = Math.max(1, line.end - line.start);

    if (lineHls) {
      for (const m of lineHls) {
        const a = Math.max(line.start, m.from);
        const b = Math.min(line.end, m.to);
        if (b <= a) continue;
        const r0 = (a - line.start) / lineLen;
        const r1 = (b - line.start) / lineLen;
        const x0 = line.x + r0 * line.w;
        const mw = Math.max(8, (r1 - r0) * line.w);
        ctx.fillStyle = typo.dark ? MARKER_RGBA[m.color].dark : MARKER_RGBA[m.color].light;
        ctx.beginPath();
        ctx.roundRect(x0 - 2, line.y + line.h * 0.12, mw + 4, line.h * 0.82, 4);
        ctx.fill();
      }
    }

    if (lineGlosses) {
      for (const g of lineGlosses) {
        const a = Math.max(line.start, g.from);
        const b = Math.min(line.end, g.to);
        if (b <= a) continue;
        const r0 = (a - line.start) / lineLen;
        const r1 = (b - line.start) / lineLen;
        const x0 = line.x + r0 * line.w;
        const mw = Math.max(8, (r1 - r0) * line.w);
        if (g.id === activeGlossId) {
          ctx.fillStyle = typo.dark ? "rgba(239, 122, 80, 0.22)" : "rgba(193, 64, 27, 0.13)";
          ctx.fillRect(x0 - 2, line.y + line.h * 0.14, mw + 4, line.h * 0.78);
        }
        ctx.strokeStyle = typo.rubric;
        ctx.lineWidth = g.id === activeGlossId ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.moveTo(x0, line.y + line.h * 0.88);
        ctx.lineTo(x0 + mw, line.y + line.h * 0.88);
        ctx.stroke();
      }
    }
  }

  // 6. Render crisp printed text
  ctx.textBaseline = "alphabetic";
  for (const line of page.lines) {
    ctx.font = line.font;
    ctx.fillStyle = line.muted ? typo.inkMuted : typo.ink;
    const baseline = line.y + line.h * 0.76;
    if (line.align === "center") {
      ctx.textAlign = "center";
      ctx.fillText(line.text, line.x + line.w / 2, baseline);
    } else if (line.align === "justify") {
      ctx.textAlign = "left";
      drawJustified(ctx, line.text, line.x, baseline, line.w);
    } else {
      ctx.textAlign = "left";
      ctx.fillText(line.text, line.x, baseline);
    }
  }

  // 7. Colophon ornament on final page
  if (page.colophonY) {
    ctx.save();
    ctx.font = `400 30px ${typo.serif}`;
    ctx.fillStyle = typo.rubric;
    ctx.textAlign = "center";
    ctx.fillText("❦", PAGE_W / 2, page.colophonY);
    ctx.restore();
  }

  // 8. Folio page number at bottom
  ctx.save();
  ctx.font = `400 18px ${typo.serif}`;
  ctx.fillStyle = typo.inkMuted;
  ctx.textAlign = "center";
  ctx.fillText(String(page.num), headX, 1206);
  ctx.restore();

  return canvas;
}

/**
 * Render one paginated BookPage onto a pure-white crisp canvas at arbitrary Folio texH
 * dimensions (e.g. 1600–3072px high). Folio's own GPU shader (bookmats.js + papermaps.js)
 * then applies authentic cotton-wove/antique/laid paper tint, fibre normal relief, GPU
 * verso shine-through, dark-pages inversion, and 4-bounce radiosity lighting!
 */
export function renderBookPageForFolio(
  page: BookPage | null,
  typo: BookTypography,
  ix: DocIndex,
  highlights: Highlight[],
  glosses: Gloss[],
  activeGlossId: string | null,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext("2d")!;

  // Pure white paper ground so Folio's GPU shader handles all paper colour, tooth & dark inversion.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (!page) return canvas;

  const scaleX = canvas.width / PAGE_W;
  const scaleY = canvas.height / PAGE_H;
  ctx.scale(scaleX, scaleY);

  const side: "left" | "right" = page.num % 2 === 0 ? "left" : "right";
  const ink = "#141311";
  const inkMuted = "#5d5850";
  const rubric = "#b83a18";

  // 1. Running header (classical tracked small-caps)
  ctx.save();
  ctx.font = `400 15px ${typo.serif}`;
  ctx.fillStyle = inkMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const headerText = page.header.toUpperCase().slice(0, 48);
  const headX = side === "left" ? PAGE_W * 0.49 : PAGE_W * 0.51;
  ctx.fillText(headerText.split("").join("\u200A"), headX, 94);
  ctx.restore();

  // 2. Opener divider rule if present
  if (page.ruleY) {
    ctx.save();
    ctx.strokeStyle = "rgba(30,26,22,0.28)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(PAGE_W / 2 - 44, page.ruleY);
    ctx.lineTo(PAGE_W / 2 + 44, page.ruleY);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Gloss highlights & vermilion gloss underlines
  const hlByBlock = new Map<string, { from: number; to: number; color: Marker }[]>();
  for (const h of highlights) {
    const si = ix.order.get(h.anchor.start.b) ?? 0;
    const ei = ix.order.get(h.anchor.end.b) ?? si;
    for (let i = si; i <= ei; i++) {
      const b = ix.article.blocks[i];
      if (!b) continue;
      const sp = spanIn(h.anchor, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
      if (sp) {
        const list = hlByBlock.get(b.id) ?? [];
        list.push({ from: sp[0], to: sp[1], color: h.color ?? "yellow" });
        hlByBlock.set(b.id, list);
      }
    }
  }

  const glossByBlock = new Map<string, { from: number; to: number; id: string }[]>();
  for (const g of glosses) {
    if (!g.anchor) continue;
    const si = ix.order.get(g.anchor.start.b) ?? 0;
    const ei = ix.order.get(g.anchor.end.b) ?? si;
    for (let i = si; i <= ei; i++) {
      const b = ix.article.blocks[i];
      if (!b) continue;
      const sp = spanIn(g.anchor, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
      if (sp) {
        const list = glossByBlock.get(b.id) ?? [];
        list.push({ from: sp[0], to: sp[1], id: g.id });
        glossByBlock.set(b.id, list);
      }
    }
  }

  for (const line of page.lines) {
    if (line.end <= line.start) continue;
    const lineHls = hlByBlock.get(line.blockId);
    const lineGlosses = glossByBlock.get(line.blockId);
    if (!lineHls && !lineGlosses) continue;

    ctx.font = line.font;
    const lineLen = Math.max(1, line.end - line.start);
    if (lineHls) {
      for (const m of lineHls) {
        const a = Math.max(line.start, m.from);
        const b = Math.min(line.end, m.to);
        if (b <= a) continue;
        const r0 = (a - line.start) / lineLen;
        const r1 = (b - line.start) / lineLen;
        const x0 = line.x + r0 * line.w;
        const mw = Math.max(8, (r1 - r0) * line.w);
        ctx.fillStyle = MARKER_RGBA[m.color].light;
        ctx.beginPath();
        ctx.roundRect(x0 - 2, line.y + line.h * 0.12, mw + 4, line.h * 0.82, 4);
        ctx.fill();
      }
    }
    if (lineGlosses) {
      for (const g of lineGlosses) {
        const a = Math.max(line.start, g.from);
        const b = Math.min(line.end, g.to);
        if (b <= a) continue;
        const r0 = (a - line.start) / lineLen;
        const r1 = (b - line.start) / lineLen;
        const x0 = line.x + r0 * line.w;
        const mw = Math.max(8, (r1 - r0) * line.w);
        if (g.id === activeGlossId) {
          ctx.fillStyle = "rgba(193, 64, 27, 0.13)";
          ctx.fillRect(x0 - 2, line.y + line.h * 0.14, mw + 4, line.h * 0.78);
        }
        ctx.strokeStyle = rubric;
        ctx.lineWidth = g.id === activeGlossId ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.moveTo(x0, line.y + line.h * 0.88);
        ctx.lineTo(x0 + mw, line.y + line.h * 0.88);
        ctx.stroke();
      }
    }
  }

  // 4. Crisp jet-black printed serif typography
  ctx.textBaseline = "alphabetic";
  for (const line of page.lines) {
    ctx.font = line.font;
    ctx.fillStyle = line.muted ? inkMuted : ink;
    const baseline = line.y + line.h * 0.76;
    if (line.align === "center") {
      ctx.textAlign = "center";
      ctx.fillText(line.text, line.x + line.w / 2, baseline);
    } else if (line.align === "justify") {
      ctx.textAlign = "left";
      drawJustified(ctx, line.text, line.x, baseline, line.w);
    } else {
      ctx.textAlign = "left";
      ctx.fillText(line.text, line.x, baseline);
    }
  }

  // 5. Colophon & folio page number
  if (page.colophonY) {
    ctx.save();
    ctx.font = `400 30px ${typo.serif}`;
    ctx.fillStyle = rubric;
    ctx.textAlign = "center";
    ctx.fillText("❦", PAGE_W / 2, page.colophonY);
    ctx.restore();
  }
  ctx.save();
  ctx.font = `400 18px ${typo.serif}`;
  ctx.fillStyle = inkMuted;
  ctx.textAlign = "center";
  ctx.fillText(String(page.num), headX, 1206);
  ctx.restore();

  return canvas;
}

/** Hit-test a normalized page UV (u, v in 0..1, v=0 at top) against a BookPage's lines. */
export function hitTestPageUV(page: BookPage | null, u: number, v: number): LineBox | null {
  if (!page) return null;
  const px = u * PAGE_W;
  const py = v * PAGE_H;
  for (const line of page.lines) {
    if (line.blockId.startsWith("__")) continue;
    if (py >= line.y - 4 && py <= line.y + line.h + 4 && px >= line.x - 16 && px <= line.x + line.w + 16) {
      return line;
    }
  }
  return null;
}
