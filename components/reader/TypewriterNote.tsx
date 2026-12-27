"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type WheelEvent,
} from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Lamp,
  PenLine,
  SlidersHorizontal,
  Trash2,
  Type,
  Volume2,
  VolumeX,
} from "lucide-react";
import { undash } from "@/lib/article";
import { MARKERS, resolveTheme, type Marker } from "@/lib/settings";
import { useLang, useT } from "@/lib/lang-context";
import { useStore, type Anchor } from "@/lib/store";
import {
  setTypewriterPrefs,
  TW_BORDERS,
  TW_CAPSULE_FINISHES,
  TW_CAPSULE_SHAPES,
  TW_CHARMS,
  TW_CRESTS,
  TW_FONTS,
  TW_INK_WEARS,
  TW_PAPER_STOCKS,
  TW_RAIL_FINISHES,
  useTypewriterPrefs,
  type TwCharm,
  type TwCrest,
  type TwInkWear,
} from "@/lib/typewriter-prefs";
import {
  playBackspace,
  playCarriageReturn,
  playImeBurst,
  playKeyStrike,
  playLeverClick,
  playSpaceBar,
} from "@/lib/typewriter-sound";
import "./typewriter-note.css";

export type TypewriterNoteTarget = {
  anchor: Anchor;
  highlightId?: string;
  initialDraft: string;
  paragraphNumber?: number;
  markerColor?: Marker;
};

type Props = {
  target: TypewriterNoteTarget;
  onSave: (note: string) => void;
  onClose: () => void;
  onSwitchToClassic: (draft: string) => void;
};

const MAX_CHARS = 3000;
const RAIL_FROM_BOTTOM = 106;
/** Active line baseline rests ~54px above rail bottom (= right above the T-bar head). */
const ACTIVE_LINE_FROM_BOTTOM = RAIL_FROM_BOTTOM + 58;

/** Deterministic fast hash so every character keeps a stable ink personality without flickering. */
function charHash(index: number, code: number): number {
  let h = (Math.imul(index + 1, 2654435761) ^ Math.imul(code + 17, 2246822519)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489917) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function inkStyleFor(index: number, ch: string, wear: TwInkWear): CSSProperties | undefined {
  if (wear === "clean" || ch === " " || ch === "\t") return undefined;
  const h = charHash(index, ch.codePointAt(0) ?? 0);
  const n1 = ((h & 0xff) / 255) * 2 - 1; // -1..1
  const n2 = (((h >>> 8) & 0xff) / 255) * 2 - 1;
  const n3 = ((h >>> 16) & 0xff) / 255; // 0..1

  if (wear === "fresh") {
    const dy = Number((n1 * 0.32).toFixed(2));
    const op = Number((0.91 + n3 * 0.09).toFixed(2));
    return {
      transform: `translateY(${dy}px)`,
      opacity: op,
      ["--ch-dy" as string]: `${dy}px`,
      ["--ch-rot" as string]: "0deg",
      ["--ch-op" as string]: op,
    };
  }
  if (wear === "seasoned") {
    const dy = Number((n1 * 0.62).toFixed(2));
    const rot = Number((n2 * 0.42).toFixed(2));
    const op = Number((0.79 + n3 * 0.21).toFixed(2));
    return {
      transform: `translateY(${dy}px) rotate(${rot}deg)`,
      opacity: op,
      ["--ch-dy" as string]: `${dy}px`,
      ["--ch-rot" as string]: `${rot}deg`,
      ["--ch-op" as string]: op,
    };
  }
  // worn vintage ribbon
  const dy = Number((n1 * 0.95).toFixed(2));
  const rot = Number((n2 * 0.72).toFixed(2));
  const op = Number((0.58 + n3 * 0.38).toFixed(2));
  return {
    transform: `translateY(${dy}px) rotate(${rot}deg)`,
    opacity: op,
    filter: n3 < 0.24 ? "contrast(0.86)" : undefined,
    ["--ch-dy" as string]: `${dy}px`,
    ["--ch-rot" as string]: `${rot}deg`,
    ["--ch-op" as string]: op,
  };
}

/** Map warmth 0..1 to warm lamp spotlight RGB (moonlit ivory -> tungsten -> deep candle amber). */
function lampRgbFor(warmth: number): string {
  const w = Math.max(0, Math.min(1, warmth));
  const r = 255;
  const g = Math.round(240 - w * 70);
  const b = Math.round(212 - w * 130);
  return `${r}, ${g}, ${b}`;
}

/** Blind-embossed SVG paper crest using multi-stage light/shadow relief filter (Letterfield + Platen). */
function EmbossedCrest({ kind, id }: { kind: TwCrest; id: string }) {
  if (kind === "none") return null;
  const fid = `tw-emboss-${id}`;
  return (
    <svg className="tw-crest" viewBox="0 0 120 138" aria-hidden>
      <defs>
        <filter id={fid} x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur in="SourceAlpha" stdDeviation="1.15" result="blur" />
          <feOffset in="blur" dx="-1.4" dy="-1.4" result="hiOff" />
          <feOffset in="blur" dx="1.7" dy="1.9" result="shOff" />
          <feFlood floodColor="var(--tw-emboss-light)" result="hiColor" />
          <feFlood floodColor="var(--tw-emboss-shadow)" result="shColor" />
          <feComposite in="hiColor" in2="hiOff" operator="in" result="hi" />
          <feComposite in="shColor" in2="shOff" operator="in" result="sh" />
          <feMerge>
            <feMergeNode in="sh" />
            <feMergeNode in="hi" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g
        filter={`url(#${fid})`}
        fill="none"
        stroke="var(--tw-paper-bg)"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.96"
      >
        {kind === "lily" && (
          <g strokeWidth="3.2">
            <path d="M58 124 C59 92 61 68 62 34" />
            <path d="M60 98 C42 86 30 70 22 50 C38 56 50 70 59 86" />
            <path d="M61 90 C78 76 92 60 100 40 C84 48 72 62 61 78" />
            <path d="M62 46 C47 36 42 20 50 10 C57 18 61 30 62 44" />
            <path d="M62 46 C77 36 82 20 74 10 C67 18 63 30 62 44" />
            <path d="M62 38 C56 26 57 14 62 7 C67 14 68 26 62 38" />
            <circle cx="57" cy="22" r="2.2" fill="var(--tw-paper-bg)" />
            <circle cx="67" cy="22" r="2.2" fill="var(--tw-paper-bg)" />
          </g>
        )}
        {kind === "olive" && (
          <g strokeWidth="3.1">
            <path d="M26 118 C46 92 68 62 96 22" />
            <path d="M44 96 C26 90 20 76 28 66 C38 72 44 82 46 94" />
            <path d="M56 80 C74 84 86 76 86 64 C74 62 64 68 56 78" />
            <path d="M68 62 C50 56 44 42 52 32 C62 38 68 48 70 60" />
            <path d="M80 44 C96 46 106 38 104 26 C92 26 84 32 80 42" />
            <ellipse cx="48" cy="70" rx="5.5" ry="7.5" transform="rotate(-24 48 70)" />
            <ellipse cx="76" cy="60" rx="5.2" ry="7.2" transform="rotate(20 76 60)" />
          </g>
        )}
        {kind === "seal" && (
          <g strokeWidth="2.8">
            <circle cx="62" cy="66" r="42" />
            <circle cx="62" cy="66" r="34" strokeDasharray="3 5" strokeWidth="2" />
            <path d="M62 92 C62 74 62 58 62 40" />
            <path d="M62 76 C48 70 42 60 44 50 C54 54 60 62 62 72" />
            <path d="M62 70 C76 64 82 54 80 44 C70 48 64 56 62 66" />
            <path d="M62 56 C55 47 56 38 62 32 C68 38 69 47 62 56" />
          </g>
        )}
      </g>
    </svg>
  );
}

/** Delicate Platen-inspired painted botanical margin border framing left & right paper edges. */
function MeadowBorder() {
  return (
    <svg className="tw-border-meadow" viewBox="0 0 640 640" preserveAspectRatio="none" aria-hidden>
      {/* Left climbing botanical stems & moss */}
      <g fill="none" stroke="#5b754f" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 620 C16 530 8 440 18 340 C26 260 12 180 20 96 C23 64 34 38 50 22" strokeWidth="1.9" opacity="0.72" />
        <path d="M15 510 C28 494 34 476 30 462 C20 470 14 486 15 510 Z" fill="#6b885b" opacity="0.58" />
        <path d="M16 420 C29 406 38 394 36 378 C24 386 17 400 16 420 Z" fill="#59744d" opacity="0.52" />
        <path d="M19 318 C32 304 40 288 34 274 C24 282 18 298 19 318 Z" fill="#738f62" opacity="0.55" />
        <path d="M17 216 C28 202 36 188 32 174 C22 182 16 198 17 216 Z" fill="#5d7850" opacity="0.5" />
        <path d="M22 126 C34 114 40 100 36 88 C26 94 21 108 22 126 Z" fill="#6f8b5e" opacity="0.54" />
        {/* Tiny meadow blossoms */}
        <circle cx="33" cy="366" r="3.4" fill="#d9876c" stroke="none" opacity="0.72" />
        <circle cx="29" cy="252" r="2.8" fill="#dfb95c" stroke="none" opacity="0.74" />
        <circle cx="32" cy="144" r="3" fill="#b485a8" stroke="none" opacity="0.65" />
      </g>
      {/* Right climbing botanical stems & moss */}
      <g fill="none" stroke="#5b754f" strokeLinecap="round" strokeLinejoin="round">
        <path d="M630 620 C624 530 632 440 622 340 C614 260 628 180 620 96 C617 64 606 38 590 22" strokeWidth="1.9" opacity="0.72" />
        <path d="M625 504 C612 488 606 470 610 456 C620 464 626 480 625 504 Z" fill="#6b885b" opacity="0.58" />
        <path d="M624 410 C611 396 602 384 604 368 C616 376 623 390 624 410 Z" fill="#59744d" opacity="0.52" />
        <path d="M621 306 C608 292 600 276 606 262 C616 270 622 286 621 306 Z" fill="#738f62" opacity="0.55" />
        <path d="M623 206 C612 192 604 178 608 164 C618 172 624 188 623 206 Z" fill="#5d7850" opacity="0.5" />
        <path d="M618 118 C606 106 600 92 604 80 C614 86 619 100 618 118 Z" fill="#6f8b5e" opacity="0.54" />
        <circle cx="607" cy="356" r="3.4" fill="#d9876c" stroke="none" opacity="0.72" />
        <circle cx="611" cy="242" r="2.8" fill="#dfb95c" stroke="none" opacity="0.74" />
        <circle cx="608" cy="134" r="3" fill="#b485a8" stroke="none" opacity="0.65" />
      </g>
    </svg>
  );
}

/** Miniature Platen-style hanging charm suspended from a tiny metallic clasp on the rail. */
function RailCharm({ kind, swaying }: { kind: TwCharm; swaying: boolean }) {
  if (kind === "none") return null;
  return (
    <div className={`tw-charm-wrap${swaying ? " is-swaying" : ""}`} aria-hidden>
      <svg viewBox="0 0 32 54" width="28" height="48">
        {/* Split ring clasping the rail */}
        <circle cx="16" cy="7" r="5" fill="none" stroke="#c3c8cc" strokeWidth="2.1" />
        <line x1="16" y1="12" x2="16" y2="18" stroke="#aeb4b8" strokeWidth="1.6" />
        {kind === "mushroom" && (
          <g>
            {/* Platen iconic red-spotted toadstool charm */}
            <path d="M12.5 32 C12.5 38 11.5 43 13 45.5 C14.5 47 17.5 47 19 45.5 C20.5 43 19.5 38 19.5 32 Z" fill="#ebe2cf" stroke="#b9ab90" strokeWidth="0.8" />
            <path d="M5 32.5 C5 22.5 10 17.5 16 17.5 C22 17.5 27 22.5 27 32.5 C23 34.2 9 34.2 5 32.5 Z" fill="#c73d2c" stroke="#8a2317" strokeWidth="0.9" />
            <circle cx="12" cy="24.5" r="2.2" fill="#f7f1e3" />
            <circle cx="20.5" cy="25.8" r="1.9" fill="#f7f1e3" />
            <circle cx="16.2" cy="21" r="1.4" fill="#f7f1e3" />
            <circle cx="9.2" cy="29.6" r="1.3" fill="#f7f1e3" />
            <circle cx="22.8" cy="30" r="1.3" fill="#f7f1e3" />
          </g>
        )}
        {kind === "leaf" && (
          <g>
            <path d="M16 18 C8 22 6 33 13 40 C15 41.5 16 36 16 34 C16 36 17 41.5 19 40 C26 33 24 22 16 18 Z" fill="#cfa44b" stroke="#8d6b24" strokeWidth="0.9" />
            <path d="M16 18 L16 35 M16 25 L11 31 M16 25 L21 31" stroke="#8d6b24" strokeWidth="0.8" fill="none" />
          </g>
        )}
        {kind === "moon" && (
          <g>
            <path d="M20.5 20 C13.5 20.5 9.5 26.5 10 33.5 C10.6 40.5 16.5 45 23.5 43.2 C18.2 42 15.2 37.5 15.5 32 C15.8 26.5 18.2 22.8 20.5 20 Z" fill="#dcd9cf" stroke="#8f8c82" strokeWidth="0.9" />
            <circle cx="23" cy="27" r="1.4" fill="#f3d485" />
          </g>
        )}
        {kind === "key" && (
          <g fill="none" stroke="#c29c4c" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="16" cy="24" r="5" fill="#d8b567" />
            <circle cx="16" cy="24" r="2" fill="#5e471a" stroke="none" />
            <line x1="16" y1="29" x2="16" y2="45" />
            <line x1="16" y1="39" x2="21" y2="39" />
            <line x1="16" y1="43" x2="20" y2="43" />
          </g>
        )}
      </svg>
    </div>
  );
}

export function TypewriterNote({ target, onSave, onClose, onSwitchToClassic }: Props) {
  const t = useT();
  const { lang } = useLang();
  const siteTheme = useStore((s) => s.settings.theme);
  const prefs = useTypewriterPrefs();
  const crestUid = useId();

  const [draft, setDraft] = useState(() => undash(target.initialDraft));
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [caretIdx, setCaretIdx] = useState(() => undash(target.initialDraft).length);
  const [hasRangeSelection, setHasRangeSelection] = useState(false);
  const [focused, setFocused] = useState(true);
  const [idle, setIdle] = useState(true);
  const [copied, setCopied] = useState(false);
  const [openPop, setOpenPop] = useState<null | "desk" | "lamp" | "sound">(null);
  const [deskTab, setDeskTab] = useState<"paper" | "machine" | "type">("paper");

  // Physical animation states
  const [carriageX, setCarriageX] = useState(110);
  const [lampX, setLampX] = useState(96);
  const [feedY, setFeedY] = useState(120);
  const [manualScroll, setManualScroll] = useState(0);
  const [returning, setReturning] = useState(false);
  const [striking, setStriking] = useState(false);
  const [swaying, setSwaying] = useState(false);
  const [stampInfo, setStampInfo] = useState<{ idx: number; tick: number }>({ idx: -1, tick: 0 });

  // CJK IME composition range tracking
  const [compRange, setCompRange] = useState<{ start: number; end: number } | null>(null);
  const composingRef = useRef(false);
  const compStartRef = useRef(0);

  const paperRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const prevCaretXRef = useRef<number | null>(null);
  const strikeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const returnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);

  // Determine effective Day / Night lamplight mode
  const isSiteDark = resolveTheme(siteTheme) === "night" || resolveTheme(siteTheme) === "ink";
  const isNight = prefs.lampMode === "night" || (prefs.lampMode === "auto" && isSiteDark);

  const triggerStrikeAnim = useCallback(() => {
    setStriking(true);
    setIdle(false);
    if (strikeTimerRef.current) clearTimeout(strikeTimerRef.current);
    strikeTimerRef.current = setTimeout(() => setStriking(false), 75);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => setIdle(true), 680);
  }, []);

  const triggerReturnAnim = useCallback(() => {
    setReturning(true);
    setSwaying(true);
    if (returnTimerRef.current) clearTimeout(returnTimerRef.current);
    returnTimerRef.current = setTimeout(() => setReturning(false), 320);
    if (swayTimerRef.current) clearTimeout(swayTimerRef.current);
    swayTimerRef.current = setTimeout(() => setSwaying(false), 920);
  }, []);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (strikeTimerRef.current) clearTimeout(strikeTimerRef.current);
      if (returnTimerRef.current) clearTimeout(returnTimerRef.current);
      if (swayTimerRef.current) clearTimeout(swayTimerRef.current);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (longPressRef.current) clearTimeout(longPressRef.current);
    };
  }, []);

  // Auto-focus textarea at end of existing text when mounted
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(end, end);
    setCaretIdx(end);
  }, []);

  // Measure exact pixel coordinates of the inline caret to drive rail capsule, spotlight & paper feed
  const measureCaret = useCallback(() => {
    const paper = paperRef.current;
    const flow = flowRef.current;
    const caret = caretRef.current;
    if (!paper || !flow || !caret) return;

    const paperRect = paper.getBoundingClientRect();
    const flowRect = flow.getBoundingClientRect();
    const caretRect = caret.getBoundingClientRect();

    // Un-transformed coordinates inside flow (zero feedback loop with translate3d!)
    const xInPaper = caretRect.left - flowRect.left;
    const yInFlow = caretRect.bottom - flowRect.top;

    const mechWidth = paperRect.width + 28;
    const targetCarriageX = Math.max(66, Math.min(mechWidth - 66, xInPaper + 14));
    const targetLampX = Math.max(40, Math.min(paperRect.width - 40, xInPaper));

    // Detect carriage sweep left (e.g. newline or word wrap)
    if (prevCaretXRef.current !== null && prevCaretXRef.current - xInPaper > 52) {
      triggerReturnAnim();
    }
    prevCaretXRef.current = xInPaper;

    const targetCaretY = paperRect.height - ACTIVE_LINE_FROM_BOTTOM;
    const baseFeedY = targetCaretY - yInFlow;

    setCarriageX(targetCarriageX);
    setLampX(targetLampX);
    setFeedY(baseFeedY);
  }, [triggerReturnAnim]);

  useLayoutEffect(() => {
    measureCaret();
  }, [draft, caretIdx, prefs.font, prefs.fontSize, prefs.border, prefs.paperShape, measureCaret]);

  useEffect(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const ro = new ResizeObserver(() => measureCaret());
    ro.observe(paper);
    const onResize = () => measureCaret();
    window.addEventListener("resize", onResize);
    document.fonts?.ready.then(() => measureCaret()).catch(() => {});
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [measureCaret]);

  const syncSelectionFromTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    setCaretIdx(ta.selectionStart ?? ta.value.length);
    setHasRangeSelection((ta.selectionStart ?? 0) !== (ta.selectionEnd ?? 0));
  }, []);

  const commitAndClose = useCallback(() => {
    onSave(undash(draftRef.current));
    onClose();
  }, [onSave, onClose]);

  const switchClassic = useCallback(() => {
    if (prefs.sound) playLeverClick(prefs.volume);
    onSwitchToClassic(undash(draftRef.current));
  }, [onSwitchToClassic, prefs.sound, prefs.volume]);

  // Global Escape handler (popover first, then save & close)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (openPop) {
          setOpenPop(null);
          textareaRef.current?.focus();
        } else {
          commitAndClose();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openPop, commitAndClose]);

  const toggleLamp = useCallback(() => {
    if (prefs.sound) playLeverClick(prefs.volume);
    setTypewriterPrefs({ lampMode: isNight ? "day" : "night" });
  }, [isNight, prefs.sound, prefs.volume]);

  const handleCapsulePointerDown = () => {
    longPressedRef.current = false;
    if (longPressRef.current) clearTimeout(longPressRef.current);
    longPressRef.current = setTimeout(() => {
      longPressedRef.current = true;
      toggleLamp();
    }, 380);
  };

  const handleCapsulePointerUp = () => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
    if (!longPressedRef.current) {
      // Quick click on capsule focuses the paper (or opens lamp controls if already night)
      textareaRef.current?.focus();
    }
  };

  const insertReturnFromLever = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart ?? draft.length;
    const end = ta.selectionEnd ?? draft.length;
    if (draft.length >= MAX_CHARS) return;
    const next = draft.slice(0, start) + "\n" + draft.slice(end);
    setDraft(next);
    setManualScroll(0);
    if (prefs.sound) playCarriageReturn(prefs.volume);
    triggerReturnAnim();
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + 1, start + 1);
      setCaretIdx(start + 1);
    });
  };

  const handleChange = (nextRaw: string) => {
    const next = nextRaw.length > MAX_CHARS ? nextRaw.slice(0, MAX_CHARS) : nextRaw;
    const prev = draftRef.current;
    const ta = textareaRef.current;
    const pos = ta?.selectionStart ?? next.length;

    setDraft(next);
    setCaretIdx(pos);
    setHasRangeSelection(false);
    setManualScroll(0);

    if (composingRef.current) {
      setCompRange({ start: compStartRef.current, end: pos });
      return;
    }

    const delta = next.length - prev.length;
    if (delta > 0) {
      const inserted = next.slice(Math.max(0, pos - delta), pos);
      triggerStrikeAnim();
      setStampInfo((s) => ({ idx: Math.max(0, pos - 1), tick: s.tick + 1 }));
      if (prefs.sound) {
        if (inserted.includes("\n")) {
          playCarriageReturn(prefs.volume);
          triggerReturnAnim();
        } else if (inserted === " ") {
          playSpaceBar(prefs.volume);
        } else {
          playKeyStrike(prefs.volume);
        }
      }
    } else if (delta < 0) {
      setIdle(false);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => setIdle(true), 680);
      if (prefs.sound) playBackspace(prefs.volume);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      commitAndClose();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (openPop) setOpenPop(null);
      else commitAndClose();
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
      setManualScroll(0);
      requestAnimationFrame(syncSelectionFromTextarea);
    }
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    // Allow gently peeking up at earlier lines on long notes; snaps back automatically when typing
    setManualScroll((prev) => {
      const next = prev - e.deltaY * 0.55;
      const maxDown = Math.max(0, -feedY + 120);
      return Math.max(-140, Math.min(maxDown, next));
    });
  };

  // Split characters safely by code points so emojis & CJK stay intact, and insert inline caret at caretIdx
  const renderedInk = useMemo(() => {
    const cleanText = undash(draft);
    const chars = Array.from(cleanText);
    // Map UTF-16 selection index to code-point array index
    let cpCaret = chars.length;
    if (caretIdx < cleanText.length) {
      let utf16 = 0;
      cpCaret = 0;
      for (const ch of chars) {
        if (utf16 >= caretIdx) break;
        utf16 += ch.length;
        cpCaret++;
      }
    }

    const caretEl = (
      <span
        key="__caret__"
        ref={caretRef}
        className={`tw-caret${idle ? " is-idle" : ""}${!focused || hasRangeSelection ? " is-hidden" : ""}`}
        aria-hidden
      />
    );

    if (chars.length === 0) {
      return (
        <>
          {caretEl}
          <span className="tw-placeholder">{t("tw.placeholder")}</span>
        </>
      );
    }

    const isCjkOrBreakable = (ch: string) => /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch);
    const isSpace = (ch: string) => ch === " " || ch === "\t" || ch === "\n";

    // Build character tokens with UTF-16 offsets, then group contiguous non-CJK word tokens
    // in <span className="tw-word"> so line-wrapping matches native <textarea> pixel-for-pixel.
    type Tok = { ch: string; idx: number; utf16: number };
    const tokens: Tok[] = [];
    let utf16Pos = 0;
    for (let i = 0; i < chars.length; i++) {
      tokens.push({ ch: chars[i], idx: i, utf16: utf16Pos });
      utf16Pos += chars[i].length;
    }

    const renderChar = (tok: Tok) => {
      const inComp = compRange !== null && tok.utf16 >= compRange.start && tok.utf16 < compRange.end;
      const isFresh = !inComp && tok.utf16 === stampInfo.idx;
      const style = inComp ? undefined : inkStyleFor(tok.idx, tok.ch, prefs.inkWear);
      return (
        <span
          key={isFresh ? `${tok.idx}-${stampInfo.tick}` : tok.idx}
          className={`tw-ch${isFresh ? " is-fresh-strike" : ""}${inComp ? " is-composing" : ""}`}
          style={style}
        >
          {tok.ch}
        </span>
      );
    };

    const nodes: React.ReactNode[] = [];
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (isSpace(tok.ch)) {
        if (i === cpCaret) nodes.push(caretEl);
        nodes.push(tok.ch);
        i++;
        continue;
      }
      if (isCjkOrBreakable(tok.ch)) {
        if (i === cpCaret) nodes.push(caretEl);
        nodes.push(renderChar(tok));
        i++;
        continue;
      }
      // Contiguous Latin/symbol word run (keep unbroken like native textarea unless excessively long)
      const start = i;
      while (i < tokens.length && !isSpace(tokens[i].ch) && !isCjkOrBreakable(tokens[i].ch)) {
        i++;
      }
      const run = tokens.slice(start, i);
      if (run.length > 1 && run.length <= 26) {
        const inner: React.ReactNode[] = [];
        for (const r of run) {
          if (r.idx === cpCaret) inner.push(caretEl);
          inner.push(renderChar(r));
        }
        nodes.push(
          <span key={`w-${start}`} className="tw-word">
            {inner}
          </span>
        );
      } else {
        for (const r of run) {
          if (r.idx === cpCaret) nodes.push(caretEl);
          nodes.push(renderChar(r));
        }
      }
    }
    if (cpCaret >= chars.length) nodes.push(caretEl);
    // Keep empty trailing newline at exact line height so caret sits cleanly on the new line
    if (cleanText.endsWith("\n")) nodes.push("\u200b");
    return nodes;
  }, [draft, caretIdx, idle, focused, hasRangeSelection, compRange, stampInfo, prefs.inkWear, t]);

  const dateLabel = useMemo(() => {
    const now = new Date();
    if (lang === "zh") {
      return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
    }
    return now.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }, [lang]);

  const accentColor = MARKERS.find((m) => m.key === (target.markerColor ?? "yellow"))?.color ?? "#f2c438";
  const stageStyle = {
    ["--tw-lamp-x" as string]: `${lampX}px`,
    ["--tw-carriage-x" as string]: `${carriageX}px`,
    ["--tw-lamp-rgb" as string]: lampRgbFor(prefs.lampWarmth),
    ["--tw-lamp-intensity" as string]: String(prefs.lampIntensity),
    ["--tw-lamp-beam" as string]: String(prefs.lampBeam),
    ["--tw-font-size" as string]: `${prefs.fontSize}px`,
    ["--tw-quote-accent" as string]: accentColor,
  } as CSSProperties;

  const totalFeedY = feedY + manualScroll;

  return (
    <div
      className="tw-backdrop"
      data-night={isNight ? "true" : "false"}
      role="dialog"
      aria-modal="true"
      aria-label={t("tw.title")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          if (openPop) setOpenPop(null);
          else commitAndClose();
        }
      }}
    >
      <div className="tw-shell" onMouseDown={(e) => e.stopPropagation()}>
        {/* Top Floating Controls: Back + Classic/Typewriter switch | Counter + Copy + Delete + Finish */}
        <header className="tw-topbar">
          <div className="tw-pill">
            <button type="button" className="tw-icon-btn" onClick={commitAndClose} aria-label={t("common.close")} data-tip={t("common.close")} data-tip-kbd="Esc">
              <ArrowLeft size={15} strokeWidth={2} />
            </button>
            <div className="tw-mode-seg" role="group" aria-label={t("note.modeSwitch")}>
              <button type="button" aria-pressed="false" onClick={switchClassic} title={t("note.toClassic")}>
                <PenLine size={12} />
                <span>{t("note.modeClassic")}</span>
              </button>
              <button type="button" aria-pressed="true" onClick={() => textareaRef.current?.focus()}>
                <Type size={12} />
                <span>{t("note.modeTypewriter")}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="tw-pill">
              <span className="tw-counter">
                {draft.length.toLocaleString()} / {MAX_CHARS.toLocaleString()}
              </span>
              <button
                type="button"
                className="tw-icon-btn"
                aria-label={copied ? t("common.copied") : t("common.copy")}
                data-tip={copied ? t("common.copied") : t("common.copy")}
                disabled={!draft.trim()}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(undash(draft));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  } catch {}
                }}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
              {draft.trim().length > 0 && (
                <button
                  type="button"
                  className="tw-icon-btn is-danger"
                  aria-label={t("tw.clearNote")}
                  data-tip={t("tw.clearNote")}
                  onClick={() => {
                    setDraft("");
                    setCaretIdx(0);
                    setManualScroll(0);
                    if (prefs.sound) playCarriageReturn(prefs.volume);
                    textareaRef.current?.focus();
                  }}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            <button
              type="button"
              className="tw-finish-btn"
              onClick={commitAndClose}
              data-tip={t("tw.finish")}
              data-tip-kbd="⌘↵"
            >
              <Check size={15} strokeWidth={2.3} />
              <span>{t("tw.finish")}</span>
            </button>
          </div>
        </header>

        {/* Main Tactile Paper + Platen Rail + Sliding Capsule Stage */}
        <div
          className="tw-stage"
          style={stageStyle}
          data-paper={prefs.paper}
          data-shape={prefs.paperShape}
          data-border={prefs.border}
          data-capsule-shape={prefs.capsuleShape}
          data-capsule-color={prefs.capsuleColor}
          data-rail={prefs.rail}
          data-font={prefs.font}
          data-night={isNight ? "true" : "false"}
        >
          <div ref={paperRef} className="tw-paper">
            <div className="tw-paper-clip">
              {/* Speckled paper fibers + tactile grain */}
              <div className="tw-paper-grain" aria-hidden />

              {/* Optional Platen Meadow or Letterfield Airmail margin borders */}
              {prefs.border === "meadow" && <MeadowBorder />}
              {prefs.border === "airmail" && <div className="tw-border-airmail" aria-hidden />}

              {/* Upward-feeding stationery viewport */}
              <div
                className="tw-paper-window"
                onWheel={handleWheel}
                onClick={() => {
                  if (openPop) setOpenPop(null);
                  textareaRef.current?.focus();
                }}
              >
                <div ref={flowRef} className="tw-paper-flow" style={{ transform: `translate3d(0, ${totalFeedY}px, 0)` }}>
                  {/* Blind-embossed botanical crest (scrolls naturally up with paper feed) */}
                  <EmbossedCrest kind={prefs.crest} id={crestUid} />

                  {/* Selected passage excerpt header */}
                  {target.anchor.quote && (
                    <div className="tw-quote-box">
                      <div className="tw-quote-meta">
                        {target.paragraphNumber !== undefined && <span>¶{target.paragraphNumber}</span>}
                        <span>{t("tw.quoteContext")}</span>
                      </div>
                      <p className="tw-quote-text">“{undash(target.anchor.quote)}”</p>
                    </div>
                  )}

                  {/* Date line + delicate rule */}
                  <div className="tw-date-row">
                    <span>{dateLabel}</span>
                    <span className="tw-date-rule" aria-hidden />
                  </div>

                  {/* Pixel-locked Dual-Layer Ink + Native Textarea */}
                  <div className="tw-editor-wrap">
                    <div className="tw-ink-layer" aria-hidden>
                      {renderedInk}
                    </div>
                    <textarea
                      ref={textareaRef}
                      value={draft}
                      spellCheck={false}
                      aria-label={t("card.yourNote")}
                      className="tw-textarea"
                      onChange={(e) => handleChange(e.target.value)}
                      onKeyDown={handleKeyDown}
                      onKeyUp={syncSelectionFromTextarea}
                      onClick={syncSelectionFromTextarea}
                      onSelect={syncSelectionFromTextarea}
                      onFocus={() => {
                        setFocused(true);
                        syncSelectionFromTextarea();
                      }}
                      onBlur={() => setFocused(false)}
                      onCompositionStart={(e) => {
                        composingRef.current = true;
                        const start = e.currentTarget.selectionStart ?? draft.length;
                        compStartRef.current = start;
                        setCompRange({ start, end: start });
                      }}
                      onCompositionUpdate={(e) => {
                        const start = compStartRef.current;
                        const len = e.data?.length ?? 0;
                        setCompRange({ start, end: start + len });
                      }}
                      onCompositionEnd={(e) => {
                        composingRef.current = false;
                        setCompRange(null);
                        const committed = e.data ?? "";
                        const endPos = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
                        setCaretIdx(endPos);
                        if (committed.length > 0) {
                          triggerStrikeAnim();
                          setStampInfo((s) => ({ idx: Math.max(0, endPos - 1), tick: s.tick + 1 }));
                          if (prefs.sound) playImeBurst(Array.from(committed).length, prefs.volume);
                        }
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Night Lamplight Spotlight System (tracks --lamp-x smoothly) */}
              <div className="tw-lamp-layer" aria-hidden>
                <div className="tw-lamp-vignette" />
                <div className="tw-lamp-beam" />
                <div className="tw-lamp-halo" />
              </div>

              {/* Bottom Control Dock (Desk/Machine, Lamp, Sound) */}
              <div className="tw-dock" role="toolbar" aria-label={t("tw.desk")}>
                <button
                  type="button"
                  className="tw-dock-btn"
                  aria-pressed={openPop === "desk"}
                  onClick={() => {
                    if (prefs.sound) playLeverClick(prefs.volume);
                    setOpenPop((v) => (v === "desk" ? null : "desk"));
                  }}
                >
                  <SlidersHorizontal size={16} strokeWidth={1.8} />
                  <span>{t("tw.desk")}</span>
                </button>

                <button
                  type="button"
                  className={`tw-dock-btn${isNight ? " is-lamp-on" : ""}`}
                  aria-pressed={openPop === "lamp" || isNight}
                  title={t("tw.lampHint")}
                  onClick={() => {
                    if (!isNight) {
                      toggleLamp();
                      setOpenPop("lamp");
                    } else if (openPop === "lamp") {
                      toggleLamp();
                      setOpenPop(null);
                    } else {
                      if (prefs.sound) playLeverClick(prefs.volume);
                      setOpenPop("lamp");
                    }
                  }}
                >
                  <Lamp size={16} strokeWidth={1.8} />
                  <span>{t("tw.lamp")}</span>
                </button>

                <button
                  type="button"
                  className="tw-dock-btn"
                  aria-pressed={openPop === "sound"}
                  onClick={() => {
                    if (prefs.sound) playLeverClick(prefs.volume);
                    setOpenPop((v) => (v === "sound" ? null : "sound"));
                  }}
                >
                  {prefs.sound ? <Volume2 size={16} strokeWidth={1.8} /> : <VolumeX size={16} strokeWidth={1.8} />}
                  <span>{t("tw.sound")}</span>
                </button>
              </div>
            </div>

            {/* Fixed Metallic Platen Rail, Knobs, Return Lever, Charm, Capsule & T-Bar Striker */}
            <div className="tw-mechanism">
              <div className="tw-rod" />
              <div className="tw-knob tw-knob-left" />
              <div className="tw-knob tw-knob-right" />
              <button
                type="button"
                className="tw-return-lever"
                aria-label={t("tw.returnLever")}
                title={t("tw.returnLever")}
                onClick={insertReturnFromLever}
              />
              <RailCharm kind={prefs.charm} swaying={swaying} />

              <div
                className="tw-carriage"
                data-returning={returning ? "true" : "false"}
                title={t("tw.lampHint")}
                onPointerDown={handleCapsulePointerDown}
                onPointerUp={handleCapsulePointerUp}
                onPointerCancel={handleCapsulePointerUp}
                onPointerLeave={() => {
                  if (longPressRef.current) {
                    clearTimeout(longPressRef.current);
                    longPressRef.current = null;
                  }
                }}
              >
                <div className={`tw-striker${striking ? " is-striking" : ""}`}>
                  <div className="tw-striker-head" />
                  <div className="tw-striker-shaft" />
                  <div className="tw-striker-saddle" />
                </div>
                <div className="tw-capsule">
                  <div className="tw-capsule-face">
                    <span className="tw-head-ticks" aria-hidden>
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="tw-head-lens" aria-hidden />
                    <span className="tw-head-bearing" aria-hidden />
                  </div>
                </div>
              </div>
            </div>

            {/* Customization Popover: Paper / Capsule & Rail / Ink & Type */}
            {openPop === "desk" && (
              <div className="tw-popover" onMouseDown={(e) => e.stopPropagation()}>
                <div className="tw-pop-tabs" role="tablist">
                  <button type="button" role="tab" aria-selected={deskTab === "paper"} onClick={() => setDeskTab("paper")}>
                    {t("tw.tabPaper")}
                  </button>
                  <button type="button" role="tab" aria-selected={deskTab === "machine"} onClick={() => setDeskTab("machine")}>
                    {t("tw.tabMachine")}
                  </button>
                  <button type="button" role="tab" aria-selected={deskTab === "type"} onClick={() => setDeskTab("type")}>
                    {t("tw.tabType")}
                  </button>
                </div>

                {deskTab === "paper" && (
                  <div className="space-y-3">
                    <div>
                      <p className="tw-pop-label">{t("tw.paperStock")}</p>
                      <div className="tw-pop-chips">
                        {TW_PAPER_STOCKS.map((p) => (
                          <button
                            key={p.key}
                            type="button"
                            className="tw-chip inline-flex items-center gap-1.5"
                            aria-pressed={prefs.paper === p.key}
                            onClick={() => setTypewriterPrefs({ paper: p.key })}
                          >
                            <span className="size-3 rounded-full border border-black/15" style={{ background: p.swatch }} />
                            {t(p.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.paperShape")}</p>
                      <div className="tw-pop-chips">
                        <button type="button" className="tw-chip" aria-pressed={prefs.paperShape === "curved"} onClick={() => setTypewriterPrefs({ paperShape: "curved" })}>
                          {t("tw.shapeCurved")}
                        </button>
                        <button type="button" className="tw-chip" aria-pressed={prefs.paperShape === "flat"} onClick={() => setTypewriterPrefs({ paperShape: "flat" })}>
                          {t("tw.shapeFlat")}
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.paperMark")}</p>
                      <div className="tw-pop-chips">
                        {TW_CRESTS.map((c) => (
                          <button key={c.key} type="button" className="tw-chip" aria-pressed={prefs.crest === c.key} onClick={() => setTypewriterPrefs({ crest: c.key })}>
                            {t(c.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.border")}</p>
                      <div className="tw-pop-chips">
                        {TW_BORDERS.map((b) => (
                          <button key={b.key} type="button" className="tw-chip" aria-pressed={prefs.border === b.key} onClick={() => setTypewriterPrefs({ border: b.key })}>
                            {t(b.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {deskTab === "machine" && (
                  <div className="space-y-3">
                    {/* Live Platen-style mini capsule & rail preview */}
                    <div className="tw-mini-preview" aria-hidden>
                      <div className="tw-mini-rail" data-rail={prefs.rail} />
                      <div className="tw-mini-capsule" data-capsule-color={prefs.capsuleColor} data-shape={prefs.capsuleShape} />
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.capsuleShape")}</p>
                      <div className="tw-pop-chips">
                        {TW_CAPSULE_SHAPES.map((s) => (
                          <button key={s.key} type="button" className="tw-chip" aria-pressed={prefs.capsuleShape === s.key} onClick={() => setTypewriterPrefs({ capsuleShape: s.key })}>
                            {t(s.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.capsuleFinish")}</p>
                      <div className="tw-swatch-grid">
                        {TW_CAPSULE_FINISHES.map((f) => (
                          <button
                            key={f.key}
                            type="button"
                            className="tw-swatch-btn"
                            aria-pressed={prefs.capsuleColor === f.key}
                            aria-label={lang === "zh" ? f.zh : f.en}
                            title={lang === "zh" ? f.zh : f.en}
                            onClick={() => setTypewriterPrefs({ capsuleColor: f.key })}
                          >
                            <span className="tw-swatch-dot" style={{ background: f.swatch }} />
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.railFinish")}</p>
                      <div className="tw-pop-chips">
                        {TW_RAIL_FINISHES.map((r) => (
                          <button
                            key={r.key}
                            type="button"
                            className="tw-chip inline-flex items-center gap-1.5"
                            aria-pressed={prefs.rail === r.key}
                            onClick={() => setTypewriterPrefs({ rail: r.key })}
                          >
                            <span className="size-2.5 rounded-full" style={{ background: r.swatch }} />
                            {t(r.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.charm")}</p>
                      <div className="tw-pop-chips">
                        {TW_CHARMS.map((c) => (
                          <button
                            key={c.key}
                            type="button"
                            className="tw-chip"
                            aria-pressed={prefs.charm === c.key}
                            onClick={() => {
                              setTypewriterPrefs({ charm: c.key });
                              triggerReturnAnim();
                            }}
                          >
                            {t(c.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {deskTab === "type" && (
                  <div className="space-y-3">
                    <div>
                      <p className="tw-pop-label">{t("tw.inkWear")}</p>
                      <div className="tw-pop-chips">
                        {TW_INK_WEARS.map((w) => (
                          <button key={w.key} type="button" className="tw-chip" aria-pressed={prefs.inkWear === w.key} onClick={() => setTypewriterPrefs({ inkWear: w.key })}>
                            {t(w.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="tw-pop-label">{t("tw.typeface")}</p>
                      <div className="tw-pop-chips">
                        {TW_FONTS.map((f) => (
                          <button key={f.key} type="button" className="tw-chip" aria-pressed={prefs.font === f.key} onClick={() => setTypewriterPrefs({ font: f.key })}>
                            {t(f.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="tw-slider-row pt-1">
                      <span className="opacity-70">{t("tw.size")}</span>
                      <input
                        type="range"
                        min={16}
                        max={24}
                        step={1}
                        value={prefs.fontSize}
                        onChange={(e) => setTypewriterPrefs({ fontSize: Number(e.target.value) })}
                      />
                      <span className="tw-slider-val">{prefs.fontSize}px</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Platen-style Night Lamplight Sliders Popover */}
            {openPop === "lamp" && (
              <div className="tw-popover" onMouseDown={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-medium">{isNight ? t("tw.lampOn") : t("tw.lampOff")}</span>
                  <button type="button" className="tw-chip" aria-pressed={isNight} onClick={toggleLamp}>
                    {isNight ? t("tw.lampOff") : t("tw.lamp")}
                  </button>
                </div>
                <div className={`space-y-2.5 transition-opacity ${isNight ? "opacity-100" : "pointer-events-none opacity-40"}`}>
                  <label className="tw-slider-row">
                    <span>{t("tw.lampWarmth")}</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={prefs.lampWarmth}
                      onChange={(e) => setTypewriterPrefs({ lampWarmth: Number(e.target.value) })}
                    />
                    <span className="tw-slider-val">{Math.round(prefs.lampWarmth * 100)}%</span>
                  </label>
                  <label className="tw-slider-row">
                    <span>{t("tw.lampIntensity")}</span>
                    <input
                      type="range"
                      min={0.35}
                      max={1.35}
                      step={0.05}
                      value={prefs.lampIntensity}
                      onChange={(e) => setTypewriterPrefs({ lampIntensity: Number(e.target.value) })}
                    />
                    <span className="tw-slider-val">{Math.round(prefs.lampIntensity * 100)}%</span>
                  </label>
                  <label className="tw-slider-row">
                    <span>{t("tw.lampBeam")}</span>
                    <input
                      type="range"
                      min={0.6}
                      max={1.45}
                      step={0.05}
                      value={prefs.lampBeam}
                      onChange={(e) => setTypewriterPrefs({ lampBeam: Number(e.target.value) })}
                    />
                    <span className="tw-slider-val">{Math.round(prefs.lampBeam * 100)}%</span>
                  </label>
                </div>
                <p className="mt-2.5 text-[11px] opacity-55">{t("tw.lampHint")}</p>
              </div>
            )}

            {/* Sound Popover */}
            {openPop === "sound" && (
              <div className="tw-popover" onMouseDown={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-medium">{prefs.sound ? t("tw.soundOn") : t("tw.soundOff")}</span>
                  <button
                    type="button"
                    className="tw-chip"
                    aria-pressed={prefs.sound}
                    onClick={() => {
                      const next = !prefs.sound;
                      setTypewriterPrefs({ sound: next });
                      if (next) playKeyStrike(prefs.volume);
                    }}
                  >
                    {prefs.sound ? t("tw.soundOff") : t("tw.soundOn")}
                  </button>
                </div>
                <label className={`tw-slider-row transition-opacity ${prefs.sound ? "opacity-100" : "pointer-events-none opacity-40"}`}>
                  <span>{t("tw.volume")}</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={prefs.volume}
                    onChange={(e) => {
                      const vol = Number(e.target.value);
                      setTypewriterPrefs({ volume: vol });
                      playKeyStrike(vol);
                    }}
                  />
                  <span className="tw-slider-val">{Math.round(prefs.volume * 100)}%</span>
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
