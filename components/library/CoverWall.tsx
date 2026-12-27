"use client";

import { memo, useLayoutEffect, useMemo, useRef, useState, ViewTransition } from "react";
import { fmtMinutes, lookOf, type Book } from "@/lib/library";
import { useRibbonBookmark } from "@/lib/bookmarks";
import { Cover } from "./Book";

/**
 * SOOTY-authentic tactile book cover card:
 * - Zero cluttered text below the book: pure clean 2:3 cover standing on a minimal shelf ledge.
 * - On hover, ONLY the front cover swings open all the way around its left spine hinge
 *   (passing 90deg and tucking cleanly behind the spine lip so it never overlaps neighbours),
 *   revealing a crisp formatted white interior page framed by stepped layered page edges.
 * - Books in progress (or carrying a Book-mode ribbon bookmark) display a delicate crimson
 *   ribbon tucked into the top edge slightly right of centre, staying visible when flipped open.
 */
export const BookCoverCard = memo(function BookCoverCard({
  book,
  index = 0,
  fresh = false,
  morph = false,
  onOpen,
}: {
  book: Book;
  index?: number;
  fresh?: boolean;
  morph?: boolean;
  onOpen: (b: Book, el: HTMLElement) => void;
}) {
  const ribbon = useRibbonBookmark(book.id);
  const look = lookOf(book);
  const reading = book.pct > 0 && book.pct < 1;
  const hasRibbon = reading || ribbon !== null;
  const pctNum = ribbon ? Math.round(Math.max(1, Math.min(99, ribbon.pct * 100))) : Math.round(book.pct * 100);
  // Subtle position along top edge right of centre (~22%–36% from right edge).
  const ribbonRight = Math.round(20 + (1 - Math.min(1, Math.max(0, pctNum / 100))) * 18);

  const coverFace = (
    <div className="cw-leaf face-cover">
      <div className="cw-leaf-front">
        <Cover book={book} look={look} />
      </div>
      {/* Inside of the front hardcover board visible mid-swing as the cover flips past 90deg */}
      <div className="cw-leaf-back" style={{ background: look.color }} aria-hidden />
    </div>
  );

  return (
    <div className={`cw-card ${fresh ? "is-fresh" : ""}`} style={{ ["--i" as string]: Math.min(index, 18) }}>
      <button
        type="button"
        data-book={book.id}
        className="cw-btn"
        aria-label={`${book.title}, ${book.author}`}
        onClick={(e) => onOpen(book, e.currentTarget.querySelector(".cw-leaf") as HTMLElement)}
      >
        <div className="cw-book" style={{ ["--bind" as string]: look.color }}>
          {/* Delicate crimson ribbon tucked into the top edge (persists when open!) */}
          {hasRibbon && <span className="cw-ribbon" style={{ right: `${ribbonRight}%` }} aria-hidden />}

          {/* Back cover rim & stepped stacked page block */}
          <div className="cw-block" aria-hidden>
            <div className="cw-page">
              <div className="cw-page-in">
                <p className="cw-page-head">{book.author || book.topicName}</p>
                <p className="cw-page-title">{book.title}</p>
                <span className="cw-page-rule" />
                {book.dek ? (
                  <p className="cw-page-body">{book.dek}</p>
                ) : (
                  <div className="cw-page-lines">
                    <span style={{ width: "94%" }} />
                    <span style={{ width: "88%" }} />
                    <span style={{ width: "96%" }} />
                    <span style={{ width: "82%" }} />
                    <span style={{ width: "90%" }} />
                    <span style={{ width: "68%" }} />
                  </div>
                )}
                <div className="cw-page-foot">
                  <span className="tabular-nums">{hasRibbon ? `${pctNum}%` : fmtMinutes(book.minutes)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Hinged front hardcover leaf that swings full-open on hover */}
          {morph ? (
            <ViewTransition name={`book-${book.id}`} share="lib-morph" default="none">
              {coverFace}
            </ViewTransition>
          ) : (
            coverFace
          )}
        </div>
      </button>
    </div>
  );
});

const ROW_GAP = 26;
const CARD_GAP = 22;

/**
 * SOOTY-inspired minimal gallery cover shelf with row virtualization for 1,000+ books.
 */
export function CoverWall({
  books,
  shown,
  openId,
  fresh,
  onOpen,
}: {
  books: Book[];
  shown: Set<string>;
  openId: string | null;
  fresh: Set<string>;
  onOpen: (b: Book, el: HTMLElement) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [rowsOnScreen, setRowsOnScreen] = useState<[number, number]>([0, 9]);

  const visible = useMemo(() => books.filter((b) => shown.has(b.id)), [books, shown]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const innerW = Math.max(200, width - 48);
  const cols = width > 0 ? Math.max(2, Math.min(6, Math.floor((innerW + CARD_GAP) / 184))) : 5;
  const cardW = (innerW - CARD_GAP * (cols - 1)) / cols;
  const rowPitch = Math.round(cardW * 1.48) + 28 + ROW_GAP;

  const rows = useMemo(() => {
    const out: Book[][] = [];
    for (let i = 0; i < visible.length; i += cols) out.push(visible.slice(i, i + cols));
    return out;
  }, [visible, cols]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const top = el.getBoundingClientRect().top;
      const h = window.innerHeight || 800;
      const first = Math.max(0, Math.floor(-top / rowPitch) - 2);
      const last = Math.ceil((h - top) / rowPitch) + 2;
      setRowsOnScreen((cur) => (cur[0] === first && cur[1] === last ? cur : [first, last]));
    };
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [rowPitch]);

  const openRow = openId ? rows.findIndex((r) => r.some((b) => b.id === openId)) : -1;
  const firstRow = Math.max(0, Math.min(rowsOnScreen[0], rows.length));
  const lastRow = Math.min(rows.length - 1, rowsOnScreen[1]);
  const topPad = firstRow * rowPitch;
  const bottomPad = Math.max(0, rows.length - 1 - lastRow) * rowPitch;

  return (
    <div ref={ref} className="cw-wall" style={{ ["--cw-cols" as string]: cols }}>
      {topPad > 0 && <div style={{ height: topPad }} aria-hidden />}
      {rows.map((row, ri) => {
        const inWindow = (ri >= firstRow && ri <= lastRow) || ri === openRow;
        if (!inWindow) return null;
        return (
          <div key={ri} className="cw-shelf-row">
            <div className="cw-grid">
              {row.map((b, ci) => (
                <BookCoverCard key={b.id} book={b} index={ci} fresh={fresh.has(b.id)} onOpen={onOpen} />
              ))}
            </div>
            <div className="cw-ledge" aria-hidden />
          </div>
        );
      })}
      {bottomPad > 0 && <div style={{ height: bottomPad }} aria-hidden />}
    </div>
  );
}
