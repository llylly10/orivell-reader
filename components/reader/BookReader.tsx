"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Lamp,
  Languages,
  Moon,
  NotebookPen,
  PenLine,
  Redo2,
  ScrollText,
  Search,
  Sparkles,
  Undo2,
} from "lucide-react";
import { readingMinutes, undash, type Article } from "@/lib/article";
import type { ArticleTranslation } from "@/lib/ask";
import { setRibbonBookmark, useRibbonBookmark } from "@/lib/bookmarks";
import { SAMPLE_SHELF } from "@/lib/classics";
import type { DocIndex } from "@/lib/doc";
import { lookOf, topicOf, type Book } from "@/lib/library";
import { useLibraryPrefs } from "@/lib/library-prefs";
import { useLang } from "@/lib/lang-context";
import { resolveTheme } from "@/lib/settings";
import { useGlosses, useHighlights, useStore, type Anchor } from "@/lib/store";
import { SettingsMenu } from "@/components/ui/SettingsMenu";
import { useReader } from "./context";
import {
  hitTestPageUV,
  PAGE_H,
  PAGE_W,
  paginateArticle,
  renderBookPageForFolio,
  resolveBookTypography,
  type BookPage,
} from "@/lib/book-pages";
import type {
  FolioBarState,
  FolioBindingKind,
  FolioFlagTipState,
  FolioHost,
  FolioLightId,
  FolioLightState,
  FolioPaperState,
  FolioPaperType,
  FolioPickedState,
  FolioToolId,
  FolioWallKey,
  GlossDocProvider,
} from "@/vendor/folio/folio-host";
import type { Mark } from "./Block";

type Props = {
  article: Article;
  ix: DocIndex;
  marksByBlock: Map<string, Mark[]>;
  firstPara?: string;
  activeGloss: string | null;
  hoverGloss: string | null;
  activeHighlight: string | null;
  fresh: string | null;
  cursor: string | null;
  atBlocks: Set<string>;
  showTrans: boolean;
  trans: ArticleTranslation | null;
  transBusy: boolean;
  onToggleTranslate: () => void;
  onAskBlock: (blockId: string) => void;
  onTextClick: (e: React.MouseEvent) => void;
  onTextOver: (e: React.MouseEvent) => void;
  onTextLeave: () => void;
  setArticleEl: (el: HTMLDivElement | null) => void;
  initialBlockId: string | null;
  jumpRef: React.MutableRefObject<((blockId: string, opts?: { flash?: boolean }) => void) | null>;
  onCurrentChange: (blockId: string, pct: number) => void;
  onSwitchToScroll: () => void;
};

const LIGHT_ORDER: FolioLightId[] = ["candle", "oil", "desk", "fire", "sun", "rain"];
const PAPER_LIST: FolioPaperType[] = ["wove", "bright", "antique", "laid", "bible", "news", "coated"];
const CANDLE_MINS = [10, 15, 25, 45] as const;

const LIGHT_META: Record<
  FolioLightId,
  {
    en: string;
    zh: string;
    brightEn: string;
    brightZh: string;
    livelyEn?: string;
    livelyZh?: string;
    warmth?: [number, number];
    time?: [number, number];
    brightness: [number, number];
    liveliness?: [number, number];
    timer?: boolean;
  }
> = {
  candle: {
    en: "Candle",
    zh: "烛光",
    brightEn: "Brightness",
    brightZh: "亮度",
    livelyEn: "Flicker",
    livelyZh: "摇曳",
    warmth: [1700, 2100],
    brightness: [0.6, 1.4],
    liveliness: [0, 1.5],
    timer: true,
  },
  oil: {
    en: "Oil lamp",
    zh: "油灯",
    brightEn: "Wick",
    brightZh: "灯芯",
    livelyEn: "Flicker",
    livelyZh: "摇曳",
    warmth: [1800, 2300],
    brightness: [0.6, 1.4],
    liveliness: [0, 1.5],
  },
  desk: {
    en: "Banker's lamp",
    zh: "台灯",
    brightEn: "Dimmer",
    brightZh: "调光",
    warmth: [2400, 3200],
    brightness: [0.45, 1.3],
  },
  fire: {
    en: "Fireside",
    zh: "壁炉",
    brightEn: "Fire",
    brightZh: "火势",
    livelyEn: "Flames",
    livelyZh: "火苗",
    warmth: [1700, 2300],
    brightness: [0.5, 1.4],
    liveliness: [0, 1.5],
  },
  sun: {
    en: "Sunny window",
    zh: "晴窗",
    brightEn: "Sun",
    brightZh: "日照",
    livelyEn: "Breeze",
    livelyZh: "微风",
    time: [7, 20],
    brightness: [0.5, 1.3],
    liveliness: [0, 1.5],
  },
  rain: {
    en: "Rainy window",
    zh: "雨窗",
    brightEn: "Daylight",
    brightZh: "天光",
    livelyEn: "Rain",
    livelyZh: "雨势",
    warmth: [5600, 7500],
    brightness: [0.5, 1.3],
    liveliness: [0, 1.5],
  },
};

const PAPER_META: Record<FolioPaperType, { en: string; zh: string }> = {
  wove: { en: "Book wove", zh: "书纸" },
  bright: { en: "Bright", zh: "亮白" },
  antique: { en: "Antique", zh: "复古" },
  laid: { en: "Laid", zh: "棉纹" },
  bible: { en: "Bible", zh: "圣经纸" },
  news: { en: "Newsprint", zh: "新闻纸" },
  coated: { en: "Coated", zh: "铜版" },
};

const WALL_META: Array<{ key: FolioWallKey; en: string; zh: string; bg: string | null }> = [
  { key: "light", en: "Plaster", zh: "白灰墙", bg: "#e6e3db" },
  { key: "dark", en: "Black", zh: "墨黑墙", bg: "#000000" },
  { key: "color", en: "Book colour", zh: "随封面色", bg: null },
];

const TRAY_TOOLS: Array<{
  id: FolioToolId;
  kind: "pen" | "pencil" | "marker" | "eraser";
  rgb: [number, number, number];
  en: string;
  zh: string;
}> = [
  { id: "pen", kind: "pen", rgb: [30, 28, 52], en: "Pen (P)", zh: "钢笔 (P)" },
  { id: "pencil", kind: "pencil", rgb: [48, 48, 52], en: "Pencil (G)", zh: "铅笔 (G)" },
  { id: "yellow", kind: "marker", rgb: [255, 240, 130], en: "Yellow highlighter (H)", zh: "黄色荧光笔 (H)" },
  { id: "pink", kind: "marker", rgb: [255, 150, 200], en: "Pink highlighter", zh: "粉色荧光笔" },
  { id: "eraser", kind: "eraser", rgb: [0, 0, 0], en: "Eraser (E)", zh: "橡皮 (E)" },
];

function spriteStyle(name: "lights" | "papers", k: number, n: number): CSSProperties {
  const pos = n > 1 ? ((k / (n - 1)) * 100).toFixed(3) : "50";
  return {
    backgroundImage: `url(/folio-assets/ui/${name}.webp)`,
    backgroundSize: `${n * 100}% 100%`,
    backgroundPosition: `${pos}% 0%`,
    backgroundRepeat: "no-repeat",
  };
}

function kelvinCss(T: number): string {
  const t = T / 100;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  return `rgb(${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v)))).join(",")})`;
}

const DAYLONG_GRAD = "linear-gradient(90deg,#f3a77c,#ffe9c4 22%,#fffdf4 46%,#ffe6ae 70%,#ff9c55 88%,#b8567a)";

/** Renders one of Folio's real Blender-rendered tray tools via drawTool() from tray.webp. */
function FolioToolCanvas({ kind, rgb }: { kind: "pen" | "pencil" | "marker" | "eraser"; rgb: [number, number, number] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const r = rgb[0];
  const g = rgb[1];
  const b = rgb[2];
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let alive = true;
    import("@/vendor/folio/folio-host")
      .then((mod) => {
        if (alive && ref.current) mod.drawTool(ref.current, kind, [r, g, b]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kind, r, g, b]);
  return <canvas ref={ref} width={96} height={208} aria-hidden />;
}

/**
 * Genuine 1:1 Folio 3D Book Reading Mode embedded directly into Gloss:
 * - Real proclus381/folio Three.js engine (conical page-turn drag curl, 85-pass turning
 *   shadow, 4-bounce radiosity lightfield, real Blender candle/oil/banker's/fireside/window
 *   lighting, 7 fibre-normal paper stocks, cloth/leather bindings, line-snapping ink tools,
 *   3D red index bookmark flags, and optical brass Loupe reading glass).
 * - Renders Gloss articles, highlights, vermilion AI gloss underlines, and bilingual
 *   translations seamlessly while staying synchronized with Scroll mode and Notebook.
 */
export function BookReader({
  article,
  ix,
  activeGloss,
  showTrans,
  trans,
  transBusy,
  onToggleTranslate,
  onAskBlock,
  setArticleEl,
  initialBlockId,
  jumpRef,
  onCurrentChange,
  onSwitchToScroll,
}: Props) {
  const { lang, t } = useLang();
  const { openNoteEditor } = useReader();
  const isZh = lang === "zh";
  const settings = useStore((s) => s.settings);
  const setUI = useStore((s) => s.setUI);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const libraryItem = useStore((s) => s.library.find((x) => x.id === article.id));
  const glosses = useGlosses(article.id);
  const highlights = useHighlights(article.id);
  const noteCount = glosses.length + highlights.length;
  const prefs = useLibraryPrefs();
  const ribbon = useRibbonBookmark(article.id);

  useEffect(() => {
    setArticleEl(null);
  }, [setArticleEl]);

  const resolvedTheme = resolveTheme(settings.theme);

  const binding = useMemo(() => {
    const topic = topicOf(libraryItem?.topic ?? SAMPLE_SHELF[article.id]?.topic, prefs.customShelves);
    const fakeBook: Book = {
      id: article.id,
      title: article.title,
      author: article.author ?? "",
      topic,
      minutes: readingMinutes(ix.words),
      tags: [],
      favorite: Boolean(libraryItem?.favorite),
      pct: 0,
      highlights: 0,
      added: libraryItem?.addedAt ?? 0,
      agent: false,
      sample: article.origin === "sample",
    };
    return lookOf(fakeBook);
  }, [
    article.id,
    article.title,
    article.author,
    article.origin,
    ix.words,
    libraryItem?.topic,
    libraryItem?.favorite,
    libraryItem?.addedAt,
    prefs.customShelves,
  ]);

  const [fontTick, setFontTick] = useState(0);
  useEffect(() => {
    if (typeof document !== "undefined" && "fonts" in document) {
      document.fonts.ready.then(() => setFontTick((n) => n + 1)).catch(() => {});
    }
  }, []);

  // Always paginate using clean light typography; Folio's own GPU shader handles paper tint & dark pages!
  const typo = useMemo(
    () => resolveBookTypography(settings, false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.face, settings.size, settings.leading, settings.pen, fontTick]
  );

  const pages = useMemo<BookPage[]>(() => {
    if (typeof document === "undefined") return [];
    return paginateArticle(article, ix, typo, showTrans && trans ? trans.paras : null);
  }, [article, ix, typo, showTrans, trans]);

  const [bar, setBar] = useState<FolioBarState>({
    left: null,
    right: 1,
    first: 1,
    pages: Math.max(1, pages.length),
    spread: 0,
    totalLeaves: Math.max(1, Math.ceil(pages.length / 2)),
    tool: null,
    bookmarked: false,
    canPrev: false,
    canNext: pages.length > 1,
    undo: false,
    redo: false,
    finger: null,
  });
  const [lightState, setLightState] = useState<FolioLightState | null>(null);
  const [paperState, setPaperState] = useState<FolioPaperState>({ type: "wove", binding: "cloth" });
  const [magnifierOn, setMagnifierOn] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [openPop, setOpenPop] = useState<"light" | "paper" | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [picked, setPicked] = useState<FolioPickedState | null>(null);
  const [flagTip, setFlagTip] = useState<FolioFlagTipState | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paperWrapRef = useRef<HTMLDivElement>(null);
  const lightWrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<FolioHost | null>(null);
  const openPopRef = useRef<"light" | "paper" | null>(null);
  openPopRef.current = openPop;

  // Close Paper / Light popover on any outside click (header, tray, Aa, canvas) or Escape key.
  useEffect(() => {
    if (!openPop) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      const wrap = openPop === "paper" ? paperWrapRef.current : lightWrapRef.current;
      if (wrap && target && wrap.contains(target)) return;
      setOpenPop(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenPop(null);
        e.stopPropagation();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openPop]);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentBlockRef = useRef<string | null>(initialBlockId);
  const currentPageRef = useRef<number>(1);
  const mountedBookRef = useRef<boolean>(false);

  // Fresh refs for FolioHost callbacks (zero remounts on highlight/gloss/translation changes)
  const liveRef = useRef({
    pages,
    typo,
    ix,
    highlights,
    glosses,
    activeGloss,
    articleId: article.id,
    onCurrentChange,
    setUI,
  });
  liveRef.current = {
    pages,
    typo,
    ix,
    highlights,
    glosses,
    activeGloss,
    articleId: article.id,
    onCurrentChange,
    setUI,
  };

  const makeProvider = useCallback((): GlossDocProvider => {
    return {
      get numPages() {
        return Math.max(1, liveRef.current.pages.length);
      },
      pageW: PAGE_W,
      pageH: PAGE_H,
      getPageData(pageNum: number) {
        return liveRef.current.pages[pageNum - 1] ?? null;
      },
      renderCanvas(pageNum: number, width: number, height: number) {
        const st = liveRef.current;
        const page = st.pages[pageNum - 1] ?? null;
        return renderBookPageForFolio(page, st.typo, st.ix, st.highlights, st.glosses, st.activeGloss, width, height);
      },
      getOutline() {
        const st = liveRef.current;
        const out: Array<{ title: string; page: number }> = [];
        for (const p of st.pages) {
          for (const line of p.lines) {
            if ((line.blockType === "h2" || line.blockType === "h3") && line.start === 0) {
              out.push({ title: line.text, page: p.num });
            }
          }
        }
        return out;
      },
    };
  }, []);

  const pageOfBlock = useCallback(
    (blockId: string | null): number => {
      if (!blockId) return 1;
      const idx = pages.findIndex((p) => p.blockIds.includes(blockId));
      return idx >= 0 ? idx + 1 : 1;
    },
    [pages]
  );

  // Mount FolioHost once per article + binding colour.
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;

    let cancelled = false;
    let host: FolioHost | null = null;
    let ro: ResizeObserver | null = null;

    const showToast = (msg: string, ms = 2400) => {
      setToastMsg(msg);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToastMsg(null), ms);
    };

    import("@/vendor/folio/folio-host")
      .then(async ({ FolioHost }) => {
        if (cancelled || !canvasRef.current || !stageRef.current) return;

        host = new FolioHost(canvasRef.current, {
          onBar(nextBar) {
            if (cancelled) return;
            setBar(nextBar);
            const activePage = nextBar.left ?? nextBar.right ?? 1;
            currentPageRef.current = activePage;
            const st = liveRef.current;
            const pL = nextBar.left ? st.pages[nextBar.left - 1] : null;
            const pR = nextBar.right ? st.pages[nextBar.right - 1] : null;
            const blk = pL?.firstBlockId ?? pR?.firstBlockId ?? currentBlockRef.current;
            if (blk) {
              currentBlockRef.current = blk;
              const pct = Math.min(1, Math.max(0, activePage / Math.max(1, nextBar.pages)));
              st.onCurrentChange(blk, pct);
            }
          },
          onLight(nextLight) {
            if (!cancelled) setLightState(nextLight);
          },
          onPaper(nextPaper) {
            if (!cancelled) setPaperState(nextPaper);
          },
          onMagnifier(on) {
            if (!cancelled) setMagnifierOn(on);
          },
          onChrome(hidden) {
            if (!cancelled) setChromeHidden(hidden);
          },
          onToast(msg, ms) {
            if (!cancelled) showToast(msg, ms);
          },
          onPicked(p) {
            if (!cancelled) setPicked(p);
          },
          onFlagTip(tip) {
            if (!cancelled) setFlagTip(tip);
          },
          onClosePopovers() {
            if (openPopRef.current) {
              setOpenPop(null);
              return true;
            }
            return false;
          },
          onTapPage(hit) {
            const st = liveRef.current;
            const page = st.pages[hit.page - 1] ?? null;
            const line = hitTestPageUV(page, hit.u, hit.v);
            if (!line) return false;
            const matchingGloss = st.glosses.find(
              (g) => g.anchor && g.anchor.start.b === line.blockId && g.anchor.start.o <= line.end && g.anchor.end.o >= line.start
            );
            if (matchingGloss) {
              st.setUI({ activeGloss: matchingGloss.id });
              return true;
            }
            return false;
          },
        });

        hostRef.current = host;

        // If Gloss theme is dark/night on first open and Folio dark pages isn't already saved, respect user's Folio setting.
        const initialPage = pageOfBlock(initialBlockId);
        currentPageRef.current = initialPage;

        await host.openGlossBook({
          id: article.id,
          title: undash(article.title),
          author: article.author ? undash(article.author) : "",
          bindingHex: binding.color,
          initialPage,
          provider: makeProvider(),
        });

        if (cancelled) return;
        mountedBookRef.current = true;

        const fit = () => {
          if (!stageRef.current || !host) return;
          const r = stageRef.current.getBoundingClientRect();
          host.resize(Math.floor(r.width), Math.floor(r.height));
        };
        fit();
        ro = new ResizeObserver(fit);
        ro.observe(stageRef.current);
        window.addEventListener("resize", fit);
        (host as unknown as { _fitCleanup?: () => void })._fitCleanup = () => window.removeEventListener("resize", fit);
      })
      .catch((err) => {
        console.error("FolioHost init failed:", err);
      });

    return () => {
      cancelled = true;
      mountedBookRef.current = false;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      ro?.disconnect();
      const cleanup = (host as unknown as { _fitCleanup?: () => void } | null)?._fitCleanup;
      cleanup?.();
      host?.dispose();
      hostRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article.id, binding.color]);

  // Refresh Folio page textures whenever highlights, glosses, translation, or typography change.
  useEffect(() => {
    if (!mountedBookRef.current || !hostRef.current || !pages.length) return;
    const anchorPage = currentBlockRef.current ? pageOfBlock(currentBlockRef.current) : currentPageRef.current;
    hostRef.current.updateProvider(makeProvider(), { keepPage: anchorPage });
  }, [pages, highlights, glosses, activeGloss, makeProvider, pageOfBlock]);

  // Sync external Gloss jump requests (e.g. clicking a note in Notebook) into Folio's 3D book.
  useEffect(() => {
    jumpRef.current = (blockId: string) => {
      const targetPage = pageOfBlock(blockId);
      currentBlockRef.current = blockId;
      hostRef.current?.jumpToPage(targetPage);
    };
    return () => {
      jumpRef.current = null;
    };
  }, [jumpRef, pageOfBlock]);

  // Sync Gloss's Cover Wall ribbon bookmark whenever user toggles Folio's 3D bookmark flag.
  const handleToggleBookmark = useCallback(() => {
    const host = hostRef.current;
    if (!host) return;
    const wasBookmarked = bar.bookmarked;
    host.toggleBookmark();
    const pageNum = bar.left ?? bar.right ?? 1;
    const blk = pages[pageNum - 1]?.firstBlockId ?? currentBlockRef.current ?? "";
    if (!wasBookmarked) {
      const pct = Math.min(1, Math.max(0, pageNum / Math.max(1, bar.pages)));
      setRibbonBookmark(article.id, { page: pageNum, blockId: blk, pct, at: Date.now() });
    } else if (ribbon && Math.abs(ribbon.page - pageNum) <= 1) {
      setRibbonBookmark(article.id, null);
    }
  }, [article.id, bar.bookmarked, bar.left, bar.right, pages, ribbon]);

  // Ask Gloss AI about currently picked text in Folio.
  const handleAskPicked = useCallback(() => {
    if (!picked) return;
    const activePage = bar.left ?? bar.right ?? 1;
    const blk = pages[activePage - 1]?.firstBlockId ?? currentBlockRef.current;
    hostRef.current?.dropPicked();
    if (blk) onAskBlock(blk);
  }, [picked, bar.left, bar.right, pages, onAskBlock]);

  // Write a note (Typewriter or Classic) attached to the picked passage in 3D Book mode.
  const handleNotePicked = useCallback(() => {
    if (!picked) return;
    const rawQuote = picked.text.replace(/\s+/g, " ").trim();
    const visiblePages = [bar.left, bar.right].filter((p): p is number => typeof p === "number" && p >= 1);
    const candidateBlocks: string[] = [];
    for (const pNum of visiblePages) {
      const pg = pages[pNum - 1];
      if (!pg) continue;
      for (const bid of pg.blockIds) {
        if (!candidateBlocks.includes(bid)) candidateBlocks.push(bid);
      }
    }

    let anchor: Anchor | null = null;
    if (rawQuote) {
      for (const bid of candidateBlocks) {
        const plain = ix.texts.get(bid) ?? "";
        const idx = plain.indexOf(rawQuote);
        if (idx >= 0) {
          anchor = { start: { b: bid, o: idx }, end: { b: bid, o: idx + rawQuote.length }, quote: rawQuote };
          break;
        }
        // Fallback: prefix match when Folio line-breaks insert extra spaces
        const head = rawQuote.slice(0, Math.min(24, rawQuote.length));
        const hIdx = head.length >= 4 ? plain.indexOf(head) : -1;
        if (hIdx >= 0) {
          anchor = {
            start: { b: bid, o: hIdx },
            end: { b: bid, o: Math.min(plain.length, hIdx + rawQuote.length) },
            quote: rawQuote,
          };
          break;
        }
      }
    }
    if (!anchor) {
      const fallbackBid = candidateBlocks[0] ?? currentBlockRef.current ?? ix.article.blocks[0]?.id;
      if (fallbackBid) {
        const plain = ix.texts.get(fallbackBid) ?? "";
        const quote = rawQuote || plain.slice(0, 120);
        anchor = { start: { b: fallbackBid, o: 0 }, end: { b: fallbackBid, o: Math.min(plain.length, Math.max(1, quote.length)) }, quote };
      }
    }
    hostRef.current?.dropPicked();
    if (anchor) openNoteEditor({ anchor });
  }, [picked, bar.left, bar.right, pages, ix, openNoteEditor]);

  // Active light settings for popover: always stays strictly synced with whichever light is actually ON.
  const activeLightId: FolioLightId | null = useMemo(() => {
    if (!lightState) return null;
    if (lightState.lights[lightState.choice]?.on) return lightState.choice;
    if (lightState.candleLit) return "candle";
    if (lightState.room) return lightState.room;
    return null;
  }, [lightState]);
  const activeLightMeta = activeLightId ? LIGHT_META[activeLightId] : null;
  const activeLightVals = activeLightId && lightState ? lightState.lights[activeLightId] : null;
  const anyLightOn = Boolean(lightState && (lightState.room || lightState.candleLit));
  const candleMinBadge = lightState?.candleLit ? `${Math.max(1, Math.ceil(lightState.candleRemaining / 60))}′` : "";

  const pageLabel = useMemo(() => {
    if (bar.left && bar.right) return `${bar.left} - ${bar.right}`;
    if (bar.left) return `${bar.left}`;
    if (bar.right) return `${bar.right}`;
    return `1`;
  }, [bar.left, bar.right]);

  const wallAttr = lightState?.wall ?? (resolvedTheme === "night" || resolvedTheme === "ink" ? "dark" : "light");

  return (
    <div
      className={`book3d-room folio-room${chromeHidden ? " is-chrome-hidden" : ""}${bar.tool ? " is-marking" : ""}`}
      data-folio-wall={wallAttr}
    >
      {/* Genuine Folio Three.js 3D Curved Open Book & Room Stage */}
      <div ref={stageRef} className="book3d-stage">
        <canvas ref={canvasRef} className="book3d-canvas" />
      </div>

      {/* Top Floating Folio Bar (#bar) */}
      <header className="book-chrome book-chrome-top">
        {/* Left Pill: Library · Scroll Mode · Notebook */}
        <div className="book-pill">
          <Link href="/library" className="book-pill-btn" aria-label={t("topbar.library")} title={t("topbar.library")}>
            <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </Link>
          <span className="book-pill-sep" />
          <button
            type="button"
            onClick={onSwitchToScroll}
            className="book-pill-btn is-text"
            aria-label={t("read.scrollModeTip")}
            title={`${t("read.scrollModeTip")} (M)`}
          >
            <ScrollText className="h-[16px] w-[16px]" strokeWidth={1.7} />
            <span className="hidden sm:inline">{t("read.modeScroll")}</span>
          </button>
          <button
            type="button"
            onClick={() => setUI({ notebookOpen: !notebookOpen })}
            aria-pressed={notebookOpen}
            className={`book-pill-btn${notebookOpen ? " is-on" : ""}`}
            aria-label={t("topbar.notebook")}
            title={`${t("topbar.notebook")} (N)`}
          >
            <NotebookPen className="h-[16px] w-[16px]" strokeWidth={1.7} />
            {noteCount > 0 && <span className="text-[11px] font-semibold tabular-nums">{noteCount}</span>}
          </button>
        </div>

        {/* Center Pill: Article Title + Return-to-Finger chip */}
        <div className="book-pill book-pill-title">
          <span className="truncate font-serif text-[17px] leading-none">{undash(article.title)}</span>
          {bar.finger && (
            <button
              type="button"
              onClick={() => hostRef.current?.returnToFinger()}
              className="book-ribbon-jump"
              title={isZh ? `回到第 ${bar.finger} 页` : `Back to p. ${bar.finger}`}
            >
              <span className="book-ribbon-dot" />
              <span>↩ {bar.finger}</span>
            </button>
          )}
        </div>

        {/* Right Pill: 3D Bookmark Flag · Paper & Binding · Aa Typography · Light & Room */}
        <div className="book-pill relative">
          <button
            type="button"
            onClick={handleToggleBookmark}
            aria-pressed={bar.bookmarked}
            className={`book-pill-btn${bar.bookmarked ? " is-ribbon-on" : ""}`}
            aria-label={isZh ? "书签 (B)" : "Bookmark (B)"}
            title={isZh ? "插入/移除 3D 红书签 (B)" : "Toggle 3D bookmark flag (B)"}
          >
            <Bookmark className="h-[17px] w-[17px]" strokeWidth={1.75} fill={bar.bookmarked ? "currentColor" : "none"} />
          </button>

          {/* Paper & Binding selector */}
          <div ref={paperWrapRef} className="relative">
            <button
              type="button"
              onClick={() => setOpenPop((v) => (v === "paper" ? null : "paper"))}
              aria-expanded={openPop === "paper"}
              className={`book-pill-btn${openPop === "paper" ? " is-on" : ""}`}
              aria-label={isZh ? "纸张与装帧" : "Paper & binding"}
              title={isZh ? "纸张与装帧" : "Paper & binding"}
            >
              <BookOpen className="h-[17px] w-[17px]" strokeWidth={1.7} />
            </button>
            {openPop === "paper" && (
              <div className="folio-pop folio-paper-pop" onClick={(e) => e.stopPropagation()}>
                <div className="folio-pop-head">{isZh ? "纸张材质" : "Paper stock"}</div>
                <div className="folio-papers-grid" role="radiogroup" aria-label={isZh ? "纸张材质" : "Paper stock"}>
                  {PAPER_LIST.map((p, idx) => (
                    <button
                      key={p}
                      type="button"
                      role="radio"
                      aria-checked={paperState.type === p}
                      onClick={() => hostRef.current?.setPaperType(p)}
                      className="folio-paper-card"
                    >
                      <span className="folio-pic" style={spriteStyle("papers", idx, PAPER_LIST.length)} />
                      <small>{isZh ? PAPER_META[p].zh : PAPER_META[p].en}</small>
                    </button>
                  ))}
                </div>
                <div className="folio-pop-head mt-3">{isZh ? "封面装帧" : "Binding"}</div>
                <div className="folio-seg" role="radiogroup" aria-label={isZh ? "封面装帧" : "Binding"}>
                  {(["cloth", "leather"] as FolioBindingKind[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      role="radio"
                      aria-checked={paperState.binding === kind}
                      onClick={() => hostRef.current?.setBinding(kind)}
                    >
                      {kind === "cloth" ? (isZh ? "布面精装" : "Cloth") : isZh ? "皮面精装" : "Leather"}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="book-pill-slot" onPointerDownCapture={() => setOpenPop(null)}>
            <SettingsMenu />
          </div>

          {/* Folio Light & Room Popover */}
          <div ref={lightWrapRef} className="relative">
            <button
              type="button"
              onClick={() => setOpenPop((v) => (v === "light" ? null : "light"))}
              aria-expanded={openPop === "light"}
              data-lit={anyLightOn ? "true" : "false"}
              className={`book-pill-btn folio-light-btn${openPop === "light" ? " is-on" : ""}${candleMinBadge ? " is-text" : ""}`}
              aria-label={isZh ? "灯光与房间" : "Light and room"}
              title={isZh ? "灯光与房间" : "Light and room"}
            >
              <Lamp className="h-[17px] w-[17px]" strokeWidth={1.7} />
              {candleMinBadge && <span className="text-[12.5px] font-medium tabular-nums">{candleMinBadge}</span>}
            </button>

            {openPop === "light" && lightState && (
              <div className="folio-pop folio-light-pop" onClick={(e) => e.stopPropagation()}>
                {/* 6 Genuine Folio Photographic Light Cards */}
                <div className="folio-lights-grid">
                  {LIGHT_ORDER.map((id, idx) => {
                    const isOn = Boolean(lightState.lights[id]?.on);
                    const meta = LIGHT_META[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        className="folio-pic folio-light-tile"
                        aria-pressed={isOn}
                        aria-label={isZh ? meta.zh : meta.en}
                        title={isZh ? meta.zh : meta.en}
                        style={spriteStyle("lights", idx, LIGHT_ORDER.length)}
                        onClick={() => hostRef.current?.selectLight(id)}
                      >
                        <span className="folio-light-tag">{isZh ? meta.zh : meta.en}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Active light real physical controls OR Daylight slider */}
                <div className="mt-3 space-y-2">
                  {activeLightId && activeLightMeta && activeLightVals ? (
                    <>
                      {/* Brightness / Wick / Dimmer / Fire / Sun */}
                      <label className="folio-sl">
                        <span>{isZh ? activeLightMeta.brightZh : activeLightMeta.brightEn}</span>
                        <input
                          type="range"
                          min={activeLightMeta.brightness[0]}
                          max={activeLightMeta.brightness[1]}
                          step={0.05}
                          value={activeLightVals.brightness}
                          onChange={(e) => hostRef.current?.setLightSetting(activeLightId, "brightness", parseFloat(e.target.value))}
                        />
                      </label>

                      {/* Warmth (Kelvin gradient) */}
                      {activeLightMeta.warmth && activeLightVals.warmth != null && (
                        <label className="folio-sl">
                          <span>{isZh ? "色温" : "Warmth"}</span>
                          <input
                            type="range"
                            min={activeLightMeta.warmth[0]}
                            max={activeLightMeta.warmth[1]}
                            step={25}
                            value={activeLightVals.warmth}
                            style={{
                              background: `linear-gradient(90deg,${kelvinCss(activeLightMeta.warmth[0])},color-mix(in srgb,${kelvinCss(activeLightMeta.warmth[1])},#fff 45%))`,
                            }}
                            onChange={(e) => hostRef.current?.setLightSetting(activeLightId, "warmth", parseFloat(e.target.value))}
                          />
                        </label>
                      )}

                      {/* Time of day (Sunny window) */}
                      {activeLightMeta.time && activeLightVals.time != null && (
                        <div className="folio-sl">
                          <button
                            type="button"
                            className={`folio-mini-ib${activeLightVals.clock ? " is-on" : ""}`}
                            aria-pressed={Boolean(activeLightVals.clock)}
                            title={isZh ? "跟随当前时间" : "Follow the clock"}
                            onClick={() => hostRef.current?.setLightSetting(activeLightId, "clock", !activeLightVals.clock)}
                          >
                            <Clock className="h-3.5 w-3.5" />
                          </button>
                          <input
                            type="range"
                            min={activeLightMeta.time[0]}
                            max={activeLightMeta.time[1]}
                            step={0.25}
                            disabled={Boolean(activeLightVals.clock)}
                            value={activeLightVals.time}
                            style={{ background: DAYLONG_GRAD }}
                            onChange={(e) => hostRef.current?.setLightSetting(activeLightId, "time", parseFloat(e.target.value))}
                          />
                          <span className="folio-sl-val">
                            {(() => {
                              const now = new Date();
                              const h = activeLightVals.clock ? now.getHours() + now.getMinutes() / 60 : activeLightVals.time!;
                              return `${Math.floor(h)}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;
                            })()}
                          </span>
                        </div>
                      )}

                      {/* Liveliness (Flicker / Flames / Breeze / Rain) */}
                      {activeLightMeta.liveliness && activeLightVals.liveliness != null && (
                        <label className="folio-sl">
                          <span>{isZh ? activeLightMeta.livelyZh : activeLightMeta.livelyEn}</span>
                          <input
                            type="range"
                            min={activeLightMeta.liveliness[0]}
                            max={activeLightMeta.liveliness[1]}
                            step={0.05}
                            value={activeLightVals.liveliness}
                            onChange={(e) => hostRef.current?.setLightSetting(activeLightId, "liveliness", parseFloat(e.target.value))}
                          />
                        </label>
                      )}

                      {/* Candle sitting timer */}
                      {activeLightMeta.timer && (
                        <div className="flex items-center gap-2 pt-1">
                          <div className="folio-seg flex-1" role="radiogroup" aria-label={isZh ? "燃烛时长" : "Minutes"}>
                            {CANDLE_MINS.map((m) => (
                              <button
                                key={m}
                                type="button"
                                role="radio"
                                aria-checked={lightState.candleMinutes === m}
                                onClick={() => hostRef.current?.lightCandle(m)}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                          {lightState.candleLit && (
                            <span className="text-[13px] tabular-nums opacity-70">
                              {`${Math.floor(lightState.candleRemaining / 60)}:${String(Math.floor(lightState.candleRemaining % 60)).padStart(2, "0")}`}
                            </span>
                          )}
                          <button
                            type="button"
                            className="folio-chip-btn"
                            onClick={() => hostRef.current?.addCandleTime(5)}
                            title={isZh ? "延长 5 分钟" : "Add 5 minutes"}
                          >
                            +5
                          </button>
                        </div>
                      )}

                      {/* Left / Right light placement */}
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-[12.5px] opacity-65">{isZh ? "光源方位" : "Side"}</span>
                        <div className="folio-seg w-[112px]" role="radiogroup" aria-label={isZh ? "光源方位" : "Side"}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={activeLightVals.side < 0}
                            onClick={() => hostRef.current?.setLightSetting(activeLightId, "side", -1)}
                          >
                            {isZh ? "左侧" : "Left"}
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={activeLightVals.side >= 0}
                            onClick={() => hostRef.current?.setLightSetting(activeLightId, "side", 1)}
                          >
                            {isZh ? "右侧" : "Right"}
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <label className="folio-sl">
                      <span>{isZh ? "自然光" : "Daylight"}</span>
                      <input
                        type="range"
                        min={0.2}
                        max={1}
                        step={0.02}
                        value={lightState.daylight}
                        onChange={(e) => hostRef.current?.setDaylight(parseFloat(e.target.value))}
                      />
                    </label>
                  )}
                </div>

                {/* Dark pages toggle + 3 Wall swatches */}
                <div className="mt-3.5 flex items-center justify-between border-t border-[color-mix(in_srgb,var(--fg)_10%,transparent)] pt-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={lightState.dark}
                    onClick={() => hostRef.current?.setDarkPages(!lightState.dark)}
                    className={`folio-dark-btn${lightState.dark ? " is-on" : ""}`}
                  >
                    <Moon className="h-3.5 w-3.5" />
                    <span>{isZh ? "深色书页" : "Dark pages"}</span>
                  </button>

                  <div className="flex items-center gap-2" role="radiogroup" aria-label={isZh ? "背景墙面" : "Wall"}>
                    {WALL_META.map((w) => (
                      <button
                        key={w.key}
                        type="button"
                        role="radio"
                        aria-checked={lightState.wall === w.key}
                        aria-label={isZh ? w.zh : w.en}
                        title={isZh ? w.zh : w.en}
                        className="folio-wall-dot"
                        style={{ background: w.bg ?? lightState.wallBookBg }}
                        onClick={() => hostRef.current?.setWall(w.key)}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Folio Long-Press Picked Text Action Pill */}
      {picked && (
        <div
          className="folio-picked-bar"
          style={{
            left: `${Math.max(110, Math.min(typeof window !== "undefined" ? window.innerWidth - 110 : 600, (picked.box.l + picked.box.r) / 2))}px`,
            top: `${Math.max(72, picked.box.t - 52)}px`,
          }}
        >
          <button type="button" onClick={() => hostRef.current?.copyPicked()} title={isZh ? "复制" : "Copy"}>
            <Copy className="h-3.5 w-3.5" />
            <span>{isZh ? "复制" : "Copy"}</span>
          </button>
          <button type="button" onClick={() => hostRef.current?.markPicked("yellow")} title={isZh ? "黄笔高亮" : "Yellow"}>
            <span className="folio-swatch" style={{ background: "#f4e400" }} />
          </button>
          <button type="button" onClick={() => hostRef.current?.markPicked("pink")} title={isZh ? "粉笔高亮" : "Pink"}>
            <span className="folio-swatch" style={{ background: "#ff5fa8" }} />
          </button>
          <button type="button" onClick={handleNotePicked} title={t("note.addNote")}>
            <PenLine className="h-3.5 w-3.5" />
            <span>{t("note.bookNote")}</span>
          </button>
          <button type="button" onClick={handleAskPicked} title={isZh ? "问 AI 批注" : "Ask Gloss"}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>{isZh ? "批注" : "Gloss"}</span>
          </button>
        </div>
      )}

      {/* Folio 3D Red Index Bookmark Flag Tip */}
      {flagTip && (
        <button
          type="button"
          className="folio-flag-tip"
          style={{
            left: `${Math.max(60, Math.min(typeof window !== "undefined" ? window.innerWidth - 80 : 600, (flagTip.box.l + flagTip.box.r) / 2))}px`,
            top: `${Math.max(68, flagTip.box.t - 42)}px`,
          }}
          onClick={() => hostRef.current?.goToFlag()}
        >
          {isZh ? `跳至第 ${flagTip.flag.page} 页` : `Go to p. ${flagTip.flag.page}`}
        </button>
      )}

      {/* Toast Pill */}
      {toastMsg && <div className="folio-toast">{toastMsg}</div>}

      {/* Bottom Floating Folio Tray (#tray: Page controls + Real Blender Stationery + Undo/Redo + Loupe + Translate) */}
      <footer className="book-chrome book-chrome-bottom">
        <div className="book-pill folio-tray">
          {/* Page navigation */}
          <button
            type="button"
            onClick={() => hostRef.current?.prev()}
            disabled={!bar.canPrev}
            className="book-pill-btn"
            aria-label={t("bookMode.prev")}
            title={`${t("bookMode.prev")} (←)`}
          >
            <ChevronLeft className="h-[19px] w-[19px]" strokeWidth={1.8} />
          </button>

          <span className="folio-page-readout" title={`${bar.pages} ${isZh ? "页" : "pages"}`}>
            {pageLabel}
            <small className="ml-1 opacity-50">/ {bar.pages}</small>
          </span>

          <button
            type="button"
            onClick={() => hostRef.current?.next()}
            disabled={!bar.canNext}
            className="book-pill-btn"
            aria-label={t("bookMode.next")}
            title={`${t("bookMode.next")} (→)`}
          >
            <ChevronRight className="h-[19px] w-[19px]" strokeWidth={1.8} />
          </button>

          {/* Real Blender-rendered Stationery Dock (Pen · Pencil · Yellow · Pink · Eraser) */}
          <div className="folio-tray-tools" role="group" aria-label={isZh ? "书写与荧光笔" : "Annotation tools"}>
            {TRAY_TOOLS.map((tool) => {
              const active = bar.tool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  aria-pressed={active}
                  aria-label={isZh ? tool.zh : tool.en}
                  title={isZh ? tool.zh : tool.en}
                  onClick={() => hostRef.current?.setTool(tool.id)}
                >
                  <FolioToolCanvas kind={tool.kind} rgb={tool.rgb} />
                </button>
              );
            })}
          </div>

          {/* Undo / Redo */}
          <button
            type="button"
            onClick={() => hostRef.current?.undo(false)}
            disabled={!bar.undo}
            className="book-pill-btn hidden sm:inline-flex"
            aria-label={isZh ? "撤销" : "Undo"}
            title={isZh ? "撤销 (Ctrl+Z)" : "Undo (Ctrl+Z)"}
          >
            <Undo2 className="h-[16px] w-[16px]" strokeWidth={1.7} />
          </button>
          <button
            type="button"
            onClick={() => hostRef.current?.undo(true)}
            disabled={!bar.redo}
            className="book-pill-btn hidden sm:inline-flex"
            aria-label={isZh ? "重做" : "Redo"}
            title={isZh ? "重做 (Ctrl+Shift+Z)" : "Redo (Ctrl+Shift+Z)"}
          >
            <Redo2 className="h-[16px] w-[16px]" strokeWidth={1.7} />
          </button>

          <span className="book-pill-sep" />

          {/* Folio Brass Reading Glass Loupe */}
          <button
            type="button"
            onClick={() => hostRef.current?.toggleMagnifier()}
            aria-pressed={magnifierOn}
            className={`book-pill-btn${magnifierOn ? " is-on" : ""}`}
            aria-label={isZh ? "光学放大镜 (Z)" : "Reading glass (Z)"}
            title={isZh ? "光学放大镜 (Z)" : "Reading glass (Z)"}
          >
            <Search className="h-[16px] w-[16px]" strokeWidth={1.75} />
          </button>

          {/* Gloss Bilingual Translation Toggle */}
          <button
            type="button"
            onClick={onToggleTranslate}
            disabled={transBusy}
            aria-pressed={showTrans}
            className={`book-pill-btn${showTrans ? " is-on" : ""}`}
            aria-label={isZh ? "双语对照" : "Translate"}
            title={isZh ? "双语对照 (T)" : "Translate (T)"}
          >
            <Languages className={`h-[16px] w-[16px]${transBusy ? " animate-pulse" : ""}`} strokeWidth={1.75} />
          </button>
        </div>
      </footer>
    </div>
  );
}
