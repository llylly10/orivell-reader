"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, Languages, Type, X } from "lucide-react";
import { blockEl, selectBlock, spanIn } from "@/lib/anchor";
import { displayArticle, isHeading, readingMinutes, titleClass, undash, type Article } from "@/lib/article";
import { ARTICLE_QUESTIONS } from "@/lib/actions";
import { SAMPLE_QUESTIONS } from "@/lib/samples";
import { fetchBrief, loadTranslation, translateArticle, type ArticleTranslation } from "@/lib/ask";
import { indexArticle } from "@/lib/doc";
import { fetchText } from "@/lib/sync";
import { loadDoc, uid, useGlosses, useHighlights, useStore, type Anchor } from "@/lib/store";
import { applySettings } from "@/lib/settings";
import { useT } from "@/lib/lang-context";
import { GlossWordmark } from "@/components/brand/Gloss";
import { Block, type Mark } from "./Block";
import { BookReader } from "./BookReader";
import { Brief } from "./Brief";
import { CarefulRead } from "./CarefulRead";
import { Composer, type ComposerHandle } from "./Composer";
import { ReaderContext, useMedia, useReader, type NoteEditRequest, type ReaderApi } from "./context";
import { GlossCard } from "./GlossCard";
import { Lens, type OpenHighlight } from "./Lens";
import { ListenBar } from "./Listen";
import { SignInNudge } from "@/components/account/SignInNudge";
import { Margin } from "./Margin";
import { Notebook } from "./Notebook";
import { Peek, Shortcuts, Toast } from "./Overlays";
import { Rail } from "./Rail";
import { TopBar } from "./TopBar";
import { TypewriterNote, type TypewriterNoteTarget } from "./TypewriterNote";

export function Reader({ id, initial }: { id: string; initial: Article | null }) {
  const t = useT();
  const [article, setArticle] = useState<Article | null>(initial);
  const [missing, setMissing] = useState(false);
  const hydrate = useStore((s) => s.hydrate);
  // A text renamed on the shelf keeps its new name here too.
  const renamed = useStore((s) => s.library.find((x) => x.id === id)?.title);
  const shown = useMemo(() => (article ? displayArticle(renamed && renamed !== article.title ? { ...article, title: renamed } : article) : null), [article, renamed]);

  useEffect(() => {
    hydrate();
    applySettings(useStore.getState().settings);
    if (!initial) {
      // Not on this device: it may be in the reader's account, fetched now that it is opened.
      void loadDoc(id)
        .then((a) => a ?? fetchText(id))
        .then((a) => (a ? setArticle(a) : setMissing(true)));
    }
  }, [hydrate, id, initial]);

  // The text was read again (more carefully, or a page in the background): show the new reading in
  // place. Scroll anchoring alone did not hold when a page above the reader was swapped, so the
  // first block on screen that survives the swap is kept exactly where it was.
  const keep = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const replaced = (e: Event) => {
      const next = (e as CustomEvent<Article>).detail;
      if (next?.id !== id) return;
      const survives = new Set(next.blocks.map((b) => b.id));
      const el = Array.from(document.querySelectorAll<HTMLElement>(".prose-read [data-block]")).find(
        (x) => x.getBoundingClientRect().bottom > 0 && survives.has(x.dataset.block ?? "")
      );
      keep.current = el ? { id: el.dataset.block!, top: el.getBoundingClientRect().top } : null;
      setArticle(next);
    };
    window.addEventListener("gloss:text-replaced", replaced);
    return () => window.removeEventListener("gloss:text-replaced", replaced);
  }, [id]);
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (!k) return;
    const el = document.querySelector<HTMLElement>(`.prose-read [data-block="${CSS.escape(k.id)}"]`);
    if (el) window.scrollBy({ top: el.getBoundingClientRect().top - k.top, behavior: "instant" });
  }, [article]);

  if (missing)
    return (
      <main className="grid min-h-dvh place-items-center px-6 text-center">
        <div>
          <GlossWordmark />
          <p className="mt-6 font-serif text-[26px] text-ink">{t("err.notFound")}</p>
          <p className="mt-2 text-[14px] text-ink-3">{t("land.sub")}</p>
          <Link href="/" className="mt-6 inline-flex h-10 items-center rounded-full bg-ink px-5 text-[14px] font-medium text-bg">
            {t("topbar.library")}
          </Link>
        </div>
      </main>
    );
  if (!shown)
    return (
      <main aria-busy className="mx-auto max-w-[44rem] px-6 pt-[calc(var(--topbar-h)+64px)]" style={{ animation: "fade 0.4s 0.15s var(--ease-out) both" }}>
        <div className="shimmer h-12 w-[78%] rounded-[10px]" />
        <div className="shimmer mt-4 h-12 w-[46%] rounded-[10px]" />
        <div className="shimmer mt-8 h-4 w-[60%]" />
        <div className="mt-14 space-y-3">
          {[96, 92, 98, 88, 94, 60].map((w, i) => (
            <div key={i} className="shimmer h-4" style={{ width: `${w}%`, animationDelay: `${i * 0.06}s` }} />
          ))}
        </div>
      </main>
    );
  return <ReaderInner article={shown} />;
}

const GUTTER_WIDE = 64;
const GUTTER_MID = 52;

function ReaderInner({ article }: { article: Article }) {
  const t = useT();
  const ix = useMemo(() => indexArticle(article), [article]);
  const articleId = article.id;
  const [articleEl, setArticleEl] = useState<HTMLDivElement | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const [peek, setPeekState] = useState<{ n: number; rect: DOMRect } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [pastTitle, setPastTitle] = useState(false);
  const [openHl, setOpenHl] = useState<OpenHighlight | null>(null);
  const [twNote, setTwNote] = useState<TypewriterNoteTarget | null>(null);
  const [classicFallbackNote, setClassicFallbackNote] = useState<TypewriterNoteTarget | null>(null);
  const [toast, setToast] = useState<null | { kind: "resume"; n: number } | { kind: "hint" }>(null);
  const [trans, setTrans] = useState<ArticleTranslation | null>(null);
  const [showTrans, setShowTrans] = useState(false);
  const [transBusy, setTransBusy] = useState(false);
  const [transError, setTransError] = useState<string | null>(null);

  useEffect(() => {
    setTrans(loadTranslation(articleId));
    setShowTrans(false);
    setTransError(null);
  }, [articleId]);

  const toggleTranslate = async () => {
    if (transBusy) return;
    if (showTrans) {
      setShowTrans(false);
      return;
    }
    if (trans) {
      setShowTrans(true);
      return;
    }
    setTransBusy(true);
    setTransError(null);
    try {
      const r = await translateArticle(ix);
      setTrans(r);
      setShowTrans(true);
    } catch (e) {
      setTransError(e instanceof Error ? e.message : String(e));
    } finally {
      setTransBusy(false);
    }
  };

  const glosses = useGlosses(articleId);
  const highlights = useHighlights(articleId);
  const activeGloss = useStore((s) => s.activeGloss);
  const hoverGloss = useStore((s) => s.hoverGloss);
  const activeHighlight = useStore((s) => s.activeHighlight);
  const enteringGloss = useStore((s) => s.enteringGloss);
  const enteringHighlight = useStore((s) => s.enteringHighlight);
  const pending = useStore((s) => s.pending);
  const cursor = useStore((s) => s.cursor);
  const focusMode = useStore((s) => s.focusMode);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const showNumbers = useStore((s) => s.settings.numbers);
  const showRail = useStore((s) => s.settings.rail);
  const transLayout = useStore((s) => s.settings.transLayout);
  const readMode = useStore((s) => s.settings.readMode);
  const isBook = readMode === "book";
  /** Side-by-side only makes sense once there is a translation to put beside the text. */
  const sideBySide = transLayout === "columns" && showTrans && !!trans;
  const hydrated = useStore((s) => s.hydrated);
  const setUI = useStore((s) => s.setUI);
  const setSettings = useStore((s) => s.setSettings);
  const setProgress = useStore((s) => s.setProgress);
  const bookJumpRef = useRef<((blockId: string, opts?: { flash?: boolean }) => void) | null>(null);
  const prevReadMode = useRef(readMode);

  const toggleReadMode = useCallback(() => {
    const next = useStore.getState().settings.readMode === "book" ? "scroll" : "book";
    setSettings({ readMode: next });
    applySettings(useStore.getState().settings);
  }, [setSettings]);

  const wide = useMedia("(min-width: 1080px)", true);
  const withRail = useMedia("(min-width: 1260px)", true);

  // Reset per-article UI when the article changes.
  useEffect(() => {
    setUI({ activeGloss: null, hoverGloss: null, activeHighlight: null, pending: null, cursor: null, notebookOpen: false });
    setTwNote(null);
    setClassicFallbackNote(null);
  }, [articleId, setUI]);

  const saveHighlightNote = useCallback(
    (target: TypewriterNoteTarget, rawNote: string) => {
      const note = undash(rawNote).trim() || undefined;
      const st = useStore.getState();
      const existing = target.highlightId ? st.highlights[articleId]?.find((h) => h.id === target.highlightId) : undefined;
      if (existing) {
        if ((existing.note ?? undefined) !== note) st.updateHighlight(articleId, existing.id, { note });
      } else if (note) {
        st.addHighlight({
          id: uid(),
          articleId,
          anchor: target.anchor,
          createdAt: Date.now(),
          color: target.markerColor ?? st.settings.marker,
          note,
        });
      }
    },
    [articleId]
  );

  const openNoteEditor = useCallback(
    (req: NoteEditRequest) => {
      const st = useStore.getState();
      const mode = req.forceMode ?? st.settings.noteMode;
      const existing = req.highlightId ? st.highlights[articleId]?.find((h) => h.id === req.highlightId) : undefined;
      const initialDraft = req.initialDraft ?? existing?.note ?? "";
      const target: TypewriterNoteTarget = {
        anchor: req.anchor,
        highlightId: req.highlightId,
        initialDraft,
        paragraphNumber: ix.numbers.get(req.anchor.start.b),
        markerColor: existing?.color ?? st.settings.marker,
      };
      if (mode === "typewriter") {
        setOpenHl(null);
        setClassicFallbackNote(null);
        setTwNote(target);
      } else if (!isBook && articleEl) {
        setTwNote(null);
        setClassicFallbackNote(null);
        setOpenHl({ id: req.highlightId, anchor: req.anchor, at: Date.now(), note: true, draft: initialDraft, forceClassic: true });
      } else {
        setTwNote(null);
        setOpenHl(null);
        setClassicFallbackNote(target);
      }
    },
    [articleId, ix, isBook, articleEl]
  );

  /* ---------------- navigation ---------------- */

  const jumpToBlock = useCallback((blockId: string, opts?: { flash?: boolean }) => {
    if (bookJumpRef.current) {
      bookJumpRef.current(blockId, opts);
      return;
    }
    const el = blockEl(blockId);
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28;
    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    if (opts?.flash !== false) {
      el.classList.remove("is-flash");
      void el.offsetWidth;
      el.classList.add("is-flash");
      setTimeout(() => el.classList.remove("is-flash"), 1900);
    }
  }, []);

  const api = useMemo<ReaderApi>(
    () => ({
      ix,
      jumpToBlock,
      jumpTo: (n, opts) => {
        const id = ix.byNumber.get(n);
        if (id) jumpToBlock(id, opts);
      },
      peek: (n, rect) => {
        if (peekTimer.current) clearTimeout(peekTimer.current);
        if (n === null || !rect) {
          setPeekState(null);
          return;
        }
        peekTimer.current = setTimeout(() => setPeekState({ n, rect }), 220);
      },
      openNoteEditor,
    }),
    [ix, jumpToBlock, openNoteEditor]
  );

  /* ---------------- marks per block ---------------- */

  const marksByBlock = useMemo(() => {
    const map = new Map<string, Mark[]>();
    const add = (blockId: string, m: Mark) => {
      const list = map.get(blockId) ?? [];
      list.push(m);
      map.set(blockId, list);
    };
    const place = (a: Anchor, kind: Mark["kind"], id: string, color?: string, note?: boolean) => {
      const si = ix.order.get(a.start.b) ?? 0;
      const ei = ix.order.get(a.end.b) ?? si;
      for (let i = si; i <= ei; i++) {
        const b = article.blocks[i];
        const span = spanIn(a, b.id, ix.texts.get(b.id)?.length ?? 0, ix.order);
        if (span) add(b.id, { from: span[0], to: span[1], kind, id, color, ...(note && b.id === a.end.b ? { note } : {}) });
      }
    };
    for (const h of highlights) place(h.anchor, "hl", h.id, h.color, Boolean(h.note));
    for (const g of glosses) if (g.anchor) place(g.anchor, "gloss", g.id);
    if (pending) place(pending, "pending", "pending");
    return map;
  }, [glosses, highlights, pending, ix, article.blocks]);

  const notes = useMemo(() => highlights.filter((h) => h.note), [highlights]);
  const openNote = useCallback((h: { id: string; anchor: Anchor }) => openNoteEditor({ anchor: h.anchor, highlightId: h.id }), [openNoteEditor]);
  const atBlocks = useMemo(() => new Set(glosses.filter((g) => !g.anchor && g.at).map((g) => g.at!)), [glosses]);
  // The drop cap goes on the first real paragraph, not a one-line caption or credit.
  const firstPara = useMemo(() => article.blocks.find((b) => b.type === "p" && (ix.texts.get(b.id)?.length ?? 0) >= 180)?.id, [article.blocks, ix]);

  const onAskBlock = useCallback(
    (blockId: string) => {
      setUI({ cursor: blockId });
      selectBlock(blockId);
    },
    [setUI]
  );

  /* ---------------- reading position ---------------- */

  const currentRef = useRef<string | null>(null);
  // Whole-text answers sit beside the first paragraph that starts on screen, so they open in view.
  const askAnchor = useCallback(() => {
    if (articleEl) {
      for (const el of Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]:not([data-type=h2]):not([data-type=h3])"))) {
        const top = el.getBoundingClientRect().top;
        if (top >= 72 && top < window.innerHeight * 0.7) return el.dataset.block ?? null;
      }
    }
    return currentRef.current;
  }, [articleEl]);

  const onBookCurrentChange = useCallback(
    (blockId: string, pct: number) => {
      currentRef.current = blockId;
      setCurrent(blockId);
      setProgress(articleId, { block: blockId, pct, at: Date.now() });
    },
    [articleId, setProgress]
  );

  // Returning from book mode to scroll mode lands on the exact paragraph you were reading.
  useEffect(() => {
    const prev = prevReadMode.current;
    prevReadMode.current = readMode;
    if (prev === "book" && readMode === "scroll" && currentRef.current) {
      const target = currentRef.current;
      requestAnimationFrame(() => {
        const el = blockEl(target);
        if (el) window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28), behavior: "instant" });
      });
    }
  }, [readMode]);

  useEffect(() => {
    if (!articleEl || isBook) return;
    let raf = 0;
    let saveT: ReturnType<typeof setTimeout> | null = null;
    const blocks = () => Array.from(articleEl.querySelectorAll<HTMLElement>("[data-block]"));
    const measure = () => {
      raf = 0;
      const line = window.innerHeight * 0.32;
      // Focus mode keeps the whole screen in full ink and lets a paragraph recede once it is
      // read: once its last line has scrolled up into the top fifth of the window.
      const readLine = focusMode ? window.innerHeight * 0.2 : -Infinity;
      const all = blocks();
      let cur: HTMLElement | null = null;
      for (const el of all) {
        const r = el.getBoundingClientRect();
        if (r.top <= line) cur = el;
        // A data attribute rather than a class, so a re-render of the block leaves it alone.
        if (r.bottom < readLine) el.dataset.read = "";
        else delete el.dataset.read;
        if (r.top > window.innerHeight) {
          if (focusMode) continue;
          break;
        }
      }
      const id = (cur ?? all[0])?.dataset.block ?? null;
      setPastTitle(articleEl.getBoundingClientRect().top < 120);
      if (id !== currentRef.current) {
        currentRef.current = id;
        setCurrent(id);
        if (useStore.getState().focusMode && id) setUI({ cursor: id });
      }
      if (saveT) clearTimeout(saveT);
      saveT = setTimeout(() => {
        const id2 = currentRef.current;
        if (!id2) return;
        const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 40;
        const pct = window.scrollY < 160 ? 0 : atEnd ? 1 : ((ix.order.get(id2) ?? 0) + 1) / article.blocks.length;
        setProgress(articleId, { block: id2, pct, at: Date.now() });
      }, 800);
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      if (raf) cancelAnimationFrame(raf);
      if (saveT) clearTimeout(saveT);
    };
  }, [articleEl, articleId, setProgress, setUI, ix, article.blocks.length, focusMode, isBook]);

  // Pick up where you left off, once, after hydration.
  const resumed = useRef(false);
  useEffect(() => {
    if (!hydrated || !articleEl || resumed.current) return;
    resumed.current = true;
    // Opened from a link to one highlight (the home page's daily one): go there, not to where you left off.
    const hlId = new URLSearchParams(window.location.search).get("hl");
    const hl = hlId ? (useStore.getState().highlights[articleId] ?? []).find((h) => h.id === hlId) : undefined;
    if (hlId) window.history.replaceState(null, "", window.location.pathname);
    if (hl) {
      requestAnimationFrame(() => {
        jumpToBlock(hl.anchor.start.b, { flash: false });
        setUI({ activeHighlight: hl.id });
      });
      return;
    }
    const p = useStore.getState().progress[articleId];
    const n = p ? ix.numbers.get(p.block) : undefined;
    if (p && n && n > 2 && p.pct < 0.98) {
      requestAnimationFrame(() => {
        if (bookJumpRef.current) {
          bookJumpRef.current(p.block, { flash: false });
        } else {
          const el = blockEl(p.block);
          if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.28, behavior: "instant" });
        }
        setToast({ kind: "resume", n });
      });
    } else {
      try {
        // Wide screens already carry the hint in the empty margin.
        if (!localStorage.getItem("gloss:hinted") && !window.matchMedia("(min-width: 1080px)").matches)
          setTimeout(() => setToast((t) => t ?? { kind: "hint" }), 1400);
      } catch {}
    }
  }, [hydrated, articleEl, articleId, ix, jumpToBlock, setUI]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.kind === "hint" ? 9000 : 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const dismissHint = () => {
    try {
      localStorage.setItem("gloss:hinted", "1");
    } catch {}
    setToast(null);
  };

  /* ---------------- pointer: marks in the text ---------------- */

  const onTextClick = (e: React.MouseEvent) => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const el = e.target as HTMLElement;
    const g = el.closest<HTMLElement>("[data-g]");
    if (g?.dataset.g) {
      const ids = g.dataset.g.split(" ");
      const next = ids.includes(activeGloss ?? "") && ids.length > 1 ? ids[(ids.indexOf(activeGloss!) + 1) % ids.length] : ids[ids.length - 1];
      setUI({ activeGloss: next, activeHighlight: null });
      return;
    }
    const h = el.closest<HTMLElement>("[data-h]");
    if (h?.dataset.h) {
      const id = h.dataset.h.split(" ").pop()!;
      const hl = highlights.find((x) => x.id === id);
      if (hl) setOpenHl({ id, anchor: hl.anchor, at: Date.now() });
    }
  };

  const onTextOver = (e: React.MouseEvent) => {
    const g = (e.target as HTMLElement).closest<HTMLElement>("[data-g]");
    const id = g?.dataset.g?.split(" ").pop() ?? null;
    if (id !== useStore.getState().hoverGloss) setUI({ hoverGloss: id });
  };

  // Clicking empty paper puts the active gloss down.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest(".gloss, [data-g], .lens, .pop, header, aside, [role=dialog], .cite, .sheet, .tw-backdrop")) return;
      if (useStore.getState().activeGloss) setUI({ activeGloss: null });
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [setUI]);

  /* ---------------- keyboard ---------------- */

  useEffect(() => {
    const paraIds = article.blocks.filter((b) => ix.numbers.has(b.id)).map((b) => b.id);
    const orderedGlosses = () =>
      [...useStore.getState().glosses[articleId] ?? []].sort((a, b) => {
        const pa = ix.order.get(a.anchor?.start.b ?? a.at ?? "") ?? 0;
        const pb = ix.order.get(b.anchor?.start.b ?? b.at ?? "") ?? 0;
        return pa - pb || (a.anchor?.start.o ?? 0) - (b.anchor?.start.o ?? 0);
      });

    const moveCursor = (dir: 1 | -1) => {
      const st = useStore.getState();
      const from = st.cursor ?? currentRef.current;
      let i = from ? paraIds.indexOf(from) : -1;
      if (i < 0) i = dir === 1 ? -1 : paraIds.length;
      const next = paraIds[Math.max(0, Math.min(paraIds.length - 1, i + dir))];
      setUI({ cursor: next });
      const el = blockEl(next);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.top < 90 || r.bottom > window.innerHeight - 110) jumpToBlock(next, { flash: false });
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (twNote || classicFallbackNote) return;
      if (e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          composerRef.current?.focus();
        }
        return;
      }
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable]")) return;
      const sel = window.getSelection();
      const hasSel = sel && !sel.isCollapsed;
      const st = useStore.getState();
      switch (e.key) {
        case "j":
          e.preventDefault();
          moveCursor(1);
          break;
        case "k":
          e.preventDefault();
          moveCursor(-1);
          break;
        case "Enter":
          if (!hasSel && st.cursor) {
            e.preventDefault();
            selectBlock(st.cursor);
          }
          break;
        case "/":
          e.preventDefault();
          composerRef.current?.focus();
          break;
        case "b":
        case "B": {
          const b = st.briefs[articleId];
          if (!b || b.status === "error") fetchBrief(ix);
          else setUI({ briefOpen: !st.briefOpen });
          if (window.scrollY > 400) window.scrollTo({ top: 0, behavior: "smooth" });
          break;
        }
        case "n":
          setUI({ notebookOpen: !st.notebookOpen });
          break;
        case "f":
          if (!isBook) setUI({ focusMode: !st.focusMode, cursor: st.cursor ?? currentRef.current });
          break;
        case "m":
        case "M":
          e.preventDefault();
          toggleReadMode();
          break;
        case "?":
          setUI({ shortcutsOpen: true });
          break;
        case "[":
        case "]": {
          const list = orderedGlosses();
          if (!list.length) break;
          const i = list.findIndex((g) => g.id === st.activeGloss);
          const next = e.key === "]" ? list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)] : list[i < 0 ? list.length - 1 : Math.max(0, i - 1)];
          setUI({ activeGloss: next.id });
          const bid = next.anchor?.start.b ?? next.at;
          if (bid) jumpToBlock(bid, { flash: false });
          break;
        }
        case "Escape":
          if (st.shortcutsOpen) setUI({ shortcutsOpen: false });
          else if (st.activeGloss) setUI({ activeGloss: null });
          else if (st.notebookOpen) setUI({ notebookOpen: false });
          else if (st.focusMode) setUI({ focusMode: false });
          else if (st.cursor) setUI({ cursor: null });
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [article.blocks, articleId, ix, jumpToBlock, setUI, isBook, toggleReadMode, twNote, classicFallbackNote]);

  /* ---------------- layout ---------------- */

  const gutter = withRail ? GUTTER_WIDE : GUTTER_MID;

  const paraCount = ix.byNumber.size;
  // A short line above the title: where this came from.
  const kicker = article.source ? article.source.split(/,|\(/)[0].trim() : article.origin === "paste" ? t("byline.pasted") : undefined;

  return (
    <ReaderContext.Provider value={api}>
      <title>{`${article.title}, glossed`}</title>
      <div className={`${focusMode && !isBook ? "focus-mode" : ""} ${showNumbers ? "" : "hide-nums"} ${notebookOpen ? "nb-open" : ""}`}>
        {isBook ? (
          <BookReader
            article={article}
            ix={ix}
            marksByBlock={marksByBlock}
            firstPara={firstPara}
            activeGloss={activeGloss}
            hoverGloss={hoverGloss}
            activeHighlight={activeHighlight}
            fresh={enteringHighlight ?? enteringGloss}
            cursor={cursor}
            atBlocks={atBlocks}
            showTrans={showTrans}
            trans={trans}
            transBusy={transBusy}
            onToggleTranslate={toggleTranslate}
            onAskBlock={onAskBlock}
            onTextClick={onTextClick}
            onTextOver={onTextOver}
            onTextLeave={() => setUI({ hoverGloss: null })}
            setArticleEl={setArticleEl}
            initialBlockId={currentRef.current ?? useStore.getState().progress[articleId]?.block ?? null}
            jumpRef={bookJumpRef}
            onCurrentChange={onBookCurrentChange}
            onSwitchToScroll={toggleReadMode}
          />
        ) : (
          <>
        <TopBar currentN={current ? ix.numbers.get(current) ?? null : null} pastTitle={pastTitle} listenFrom={askAnchor} />

        <main className="relative z-[1] px-4 pb-10 pt-[calc(var(--topbar-h)+64px)] sm:px-6">
          <div className="reader-grid">
            <div className="rg-rail relative">
              <div className="sticky top-[calc(var(--topbar-h)+28px)] h-[calc(100dvh-var(--topbar-h)-64px)]">{withRail && showRail && <Rail articleEl={articleEl} />}</div>
            </div>
            <div className="rg-numgap" aria-hidden />

            <div className="min-w-0">
              <header className="mb-14">
                {kicker && (
                  <p className="focus-hide rise mb-6 flex items-center gap-2 text-[13px] font-medium text-ink-3">
                    <span aria-hidden className="size-1.5 rounded-full bg-[var(--rubric)]" />
                    <span className="truncate">{kicker}</span>
                  </p>
                )}
                <h1 className={`rise font-serif font-[380] tracking-[-0.022em] text-ink text-balance [font-variation-settings:'opsz'_72] ${titleClass(article.title)}`} style={{ animationDelay: "40ms" }}>
                  {article.title}
                </h1>
                {article.dek && (
                  <p className="focus-hide rise mt-5 max-w-[38rem] text-[clamp(1.05rem,1.7vw,1.19rem)] leading-[1.55] text-ink-2 text-pretty" style={{ animationDelay: "90ms" }}>
                    {article.dek}
                  </p>
                )}

                {/* Byline: who and when on one line, how long underneath, the original on the right. */}
                <div className="focus-hide rise mt-8 flex items-center gap-4 border-t border-rule pt-5" style={{ animationDelay: "140ms" }}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] leading-snug text-ink">
                      {article.author ? <span className="font-medium">{article.author}</span> : <span className="font-medium">{kicker ?? "Untitled source"}</span>}
                      {article.published && <span className="text-ink-3">{`  \u00b7  ${article.published}`}</span>}
                    </p>
                    <p className="mt-1 text-[13px] leading-snug text-ink-3">
                      {article.bookmark ? t("read.savedLinkTooShort") : (
                        <>
                          {readingMinutes(ix.words)} {t("sheet.reading")} <span className="text-ink-4">{"\u00b7"}</span> {paraCount} {t("settings.paragraphs")}
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={toggleTranslate}
                    disabled={transBusy}
                    aria-pressed={showTrans}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-rule px-3.5 text-[13px] font-medium text-ink-2 transition-[border-color,color,transform] hover:border-rule-strong hover:text-ink active:scale-[0.97] disabled:opacity-50"
                  >
                    <Languages size={14} strokeWidth={2} />
                    {transBusy ? t("read.translating") : showTrans ? t("read.translateHide") : t("read.translateAll")}
                  </button>
                  {article.sourceUrl && (
                    <a
                      href={article.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-rule px-3.5 text-[13px] font-medium text-ink-2 transition-[border-color,color,transform] hover:border-rule-strong hover:text-ink active:scale-[0.97]"
                    >
                      {t("read.original")} <ArrowUpRight size={14} strokeWidth={2} />
                    </a>
                  )}
                </div>
                {transError && (
                  <p className="focus-hide mt-3 text-[12.5px] text-[var(--rubric)]">{transError}</p>
                )}
                {article.bookmark ? (
                  <div className="focus-hide rise mt-6 rounded-[14px] border border-rule bg-bg-raised p-4 text-[14px] leading-relaxed text-ink-2" style={{ animationDelay: "180ms" }} role="note">
                    <p className="font-medium text-ink">{t("read.savedAsLinkTitle")}</p>
                    <p className="mt-1">{t("read.savedAsLinkBody")}</p>
                    {article.sourceUrl && (
                      <a href={article.sourceUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-medium text-bg">
                        {t("read.openOriginal")} <ArrowUpRight size={14} />
                      </a>
                    )}
                  </div>
                ) : (
                  <>
                    <CarefulRead article={article} />
                    <div className="focus-hide rise" style={{ animationDelay: "200ms" }}>
                      <Brief />
                    </div>
                  </>
                )}
              </header>

              <div ref={setArticleEl} className="prose-read" onClick={onTextClick} onMouseOver={onTextOver} onMouseLeave={() => setUI({ hoverGloss: null })}>
                {article.blocks.map((b) => {
                  const tr = showTrans && trans ? trans.paras[ix.numbers.get(b.id) ?? -1] : undefined;
                  const block = (
                    <Block
                      key={b.id}
                      block={b}
                      n={ix.numbers.get(b.id)}
                      translation={transLayout === "inline" ? tr : undefined}
                      first={b.id === firstPara}
                      marks={marksByBlock.get(b.id) ?? EMPTY}
                      activeGloss={activeGloss}
                      hoverGloss={hoverGloss}
                      activeHighlight={activeHighlight}
                      fresh={enteringHighlight ?? enteringGloss}
                      cursor={cursor === b.id}
                      hasAt={atBlocks.has(b.id)}
                      onAsk={onAskBlock}
                    />
                  );
                  if (!sideBySide) return block;
                  // Headings, tables and figures have no translation: let them span both columns.
                  const full = b.type === "h2" || b.type === "h3" || b.type === "table" || b.type === "figure";
                  return (
                    <div key={b.id} className={`trans-pair${full ? " is-full" : ""}`}>
                      {block}
                      {!full && <div className="trans-side">{tr ?? null}</div>}
                    </div>
                  );
                })}
                {transLayout === "end" && showTrans && trans && (
                  <section className="trans-foot mt-10 border-t border-rule pt-8" aria-label={t("read.translationTitle")}>
                    <h2 className="mb-6 font-serif text-[1.15em] leading-tight text-ink">{t("read.translationTitle")}</h2>
                    {Object.entries(trans.paras)
                      .sort((a, b) => Number(a[0]) - Number(b[0]))
                      .map(([k, text]) => (
                        <p key={k} className="mb-4 text-[0.95em] leading-[1.66] text-ink-2">
                          {text}
                        </p>
                      ))}
                  </section>
                )}
              </div>

              <footer className="focus-hide mt-16 border-t border-rule pt-10 text-[13.5px] leading-relaxed text-ink-3">
                <p aria-hidden className="mb-8 text-center font-serif text-[26px] leading-none text-[var(--rubric)]">
                  ❦
                </p>
                {article.source && <p>From {article.source}.</p>}
                <div className="mt-6 flex flex-wrap gap-2">
                  <button type="button" onClick={() => setUI({ notebookOpen: true })} className="h-9 rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink">
                    {t("nb.title")}
                  </button>
                  <Link href="/" className="inline-flex h-9 items-center rounded-full border border-rule px-4 text-[13px] font-medium text-ink-2 hover:border-rule-strong hover:text-ink">
                    {t("topbar.library")}
                  </Link>
                </div>
              </footer>

              <Composer ref={composerRef} currentBlock={askAnchor} suggestions={SAMPLE_QUESTIONS[article.id] ?? ARTICLE_QUESTIONS} />
            </div>

            <div className="rg-gutter" aria-hidden />
            <div className="rg-margin min-w-0">{wide && <Margin glosses={glosses} notes={notes} articleEl={articleEl} gutter={gutter} onOpenNote={openNote} />}</div>
          </div>
        </main>

        {focusMode && !isBook && (
          <p
            role="status"
            className="focus-hint pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom)+32px)] left-1/2 z-40 whitespace-nowrap rounded-full bg-lens px-4 py-2 text-[13px] text-lens-fg shadow-pop"
          >
            {t("keys.focus")} · {window.matchMedia("(pointer: coarse)").matches ? t("read.startOver") : t("keys.close")}
          </p>
        )}
          </>
        )}

        <Lens rootEl={articleEl} openHighlight={openHl} />
        {twNote && (
          <TypewriterNote
            target={twNote}
            onSave={(note) => saveHighlightNote(twNote, note)}
            onClose={() => setTwNote(null)}
            onSwitchToClassic={(draft) => {
              setSettings({ noteMode: "classic" });
              applySettings(useStore.getState().settings);
              const nextTarget = { ...twNote, initialDraft: draft };
              setTwNote(null);
              openNoteEditor({
                anchor: nextTarget.anchor,
                highlightId: nextTarget.highlightId,
                initialDraft: draft,
                forceMode: "classic",
              });
            }}
          />
        )}
        {classicFallbackNote && (
          <ClassicNoteModal
            target={classicFallbackNote}
            onSave={(note) => saveHighlightNote(classicFallbackNote, note)}
            onClose={() => setClassicFallbackNote(null)}
            onSwitchToTypewriter={(draft) => {
              setSettings({ noteMode: "typewriter" });
              applySettings(useStore.getState().settings);
              const nextTarget = { ...classicFallbackNote, initialDraft: draft };
              setClassicFallbackNote(null);
              setTwNote(nextTarget);
            }}
          />
        )}
        <ListenBar />
        <SignInNudge />
        <Notebook />
        <Peek peek={peek} />
        <Shortcuts />
        {(!wide || isBook) && <GlossSheet />}

        {toast?.kind === "resume" && (
          <Toast onClose={() => setToast(null)}>
            <span>{t("read.pickUp", { n: toast.n })}</span>
            <button
              type="button"
              onClick={() => {
                window.scrollTo({ top: 0, behavior: "smooth" });
                setToast(null);
              }}
              className="font-medium underline decoration-lens-mute underline-offset-4"
            >
              {t("read.startOver")}
            </button>
          </Toast>
        )}
        {toast?.kind === "hint" && (
          <Toast onClose={dismissHint}>
            {window.matchMedia("(pointer: coarse)").matches ? (
              <span>{t("read.marginEmptyHint")}</span>
            ) : (
              <span>
                {t("read.hintKeys")}
              </span>
            )}
          </Toast>
        )}
      </div>
    </ReaderContext.Provider>
  );
}

const EMPTY: Mark[] = [];

/** Under 1080px there is no margin, so the active gloss rises as a sheet. */
function GlossSheet() {
  const { ix } = useReader();
  const t = useT();
  const glosses = useGlosses(ix.article.id);
  const active = useStore((s) => s.activeGloss);
  const notebookOpen = useStore((s) => s.notebookOpen);
  const setUI = useStore((s) => s.setUI);
  const g = glosses.find((x) => x.id === active);
  if (!g || notebookOpen) return null;
  return (
    <div
      className="sheet scroll-thin fixed inset-x-0 bottom-0 z-[52] mx-auto max-h-[64dvh] max-w-[680px] overflow-y-auto rounded-t-[20px] border border-b-0 border-rule bg-raised pb-[max(12px,env(safe-area-inset-bottom))] shadow-pop"
      style={{ animation: "sheet-up 0.38s var(--ease-out)" }}
    >
      <div className="sticky top-0 z-10 flex items-center justify-center bg-raised/95 pb-1 pt-2.5 backdrop-blur">
        <span className="h-1 w-9 rounded-full bg-rule-strong" aria-hidden />
        <button type="button" aria-label={t("common.close")} onClick={() => setUI({ activeGloss: null })} className="absolute right-3 top-2 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-sunk">
          <X size={16} />
        </button>
      </div>
      <div className="px-3">
        <GlossCard gloss={g} variant="sheet" active hover={false} entering={false} onActivate={() => {}} />
      </div>
    </div>
  );
}

/** Compact classic note dialog used when taking a classic note in 3D Book mode (no DOM text anchor). */
function ClassicNoteModal({
  target,
  onSave,
  onClose,
  onSwitchToTypewriter,
}: {
  target: TypewriterNoteTarget;
  onSave: (note: string) => void;
  onClose: () => void;
  onSwitchToTypewriter: (draft: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(() => undash(target.initialDraft));
  const taRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onSave(draft);
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [draft, onSave, onClose]);

  return (
    <div
      className="fixed inset-0 z-[72] grid place-items-center bg-ink/25 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={t("card.yourNote")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onSave(draft);
          onClose();
        }
      }}
    >
      <form
        className="w-full max-w-[440px] rounded-[16px] bg-lens p-2 text-lens-fg shadow-pop ring-1 ring-black/10"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(draft);
          onClose();
        }}
      >
        {target.anchor.quote && (
          <p className="mb-1.5 line-clamp-2 border-l-2 border-[var(--rubric)] pl-2.5 pr-2 pt-1 font-serif text-[13.5px] italic leading-snug text-lens-mute">
            {undash(target.anchor.quote)}
          </p>
        )}
        <textarea
          ref={taRef}
          value={draft}
          rows={4}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSave(draft);
              onClose();
            }
          }}
          placeholder={t("card.notePlaceholder")}
          aria-label={t("card.yourNote")}
          className="block max-h-[220px] min-h-[84px] w-full resize-none bg-transparent px-2.5 pt-1.5 font-serif text-[15px] leading-[1.5] text-lens-fg outline-none placeholder:text-lens-mute"
        />
        <div className="flex items-center justify-between gap-2 pt-1.5 pl-2.5 pr-0.5">
          <span className="text-[11.5px] text-lens-mute">
            {"\u21b5"} {t("common.done")} <span className="opacity-60">{"\u00b7"}</span> Shift {"\u21b5"} {t("lens.newLine")}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSwitchToTypewriter(draft)}
              aria-label={t("note.toTypewriter")}
              data-tip={t("note.toTypewriter")}
              className="inline-flex h-7 items-center gap-1 rounded-[9px] px-2 text-[11.5px] font-medium text-lens-fg/80 transition-colors hover:bg-lens-hover hover:text-lens-fg"
            >
              <Type size={13} />
              <span>{t("note.modeTypewriter")}</span>
            </button>
            <button
              type="submit"
              aria-label={t("common.done")}
              data-tip={t("common.done")}
              data-tip-kbd={"\u21b5"}
              className="grid size-7 shrink-0 place-items-center rounded-[9px] bg-[var(--rubric)] text-white transition-transform active:scale-90"
            >
              <Check size={15} strokeWidth={2.4} />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

