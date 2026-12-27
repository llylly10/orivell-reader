"use client";

import { SignInLink } from "@/components/account/SignInLink";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, RotateCcw } from "lucide-react";
import { ensureBriefLang, fetchBrief, openKeyMenu } from "@/lib/ask";
import { briefInLang, briefLangs, resolveBriefLang, type BriefLang } from "@/lib/brief";
import type { DocIndex } from "@/lib/doc";
import { translate } from "@/lib/i18n";
import { MODELS, modelOf } from "@/lib/models";
import { useStore } from "@/lib/store";
import { useLang } from "@/lib/lang-context";
import { Answer } from "./Answer";
import { fmtCost, useReader } from "./context";

/**
 * The brief: a two-sentence gist, the load-bearing claims with citations,
 * what to keep in mind before relying on them, and a map of the text's movements. The map also labels the rail and the top bar.
 */
export function Brief() {
  const { ix, jumpTo } = useReader();
  const { lang, t } = useLang();
  const brief = useStore((s) => s.briefs[ix.article.id]);
  const open = useStore((s) => s.briefOpen);
  const briefLang = useStore((s) => s.briefLang);
  const setUI = useStore((s) => s.setUI);
  const hydrated = useStore((s) => s.hydrated);

  const [translatingTo, setTranslatingTo] = useState<BriefLang | null>(null);
  const [transErr, setTransErr] = useState<{ error: string; needKey?: boolean } | null>(null);

  // Follow the global interface language whenever the reader changes it in Settings.
  const prevLang = useRef(lang);
  useEffect(() => {
    if (prevLang.current !== lang) {
      prevLang.current = lang;
      setUI({ briefLang: null });
    }
  }, [lang, setUI]);

  useEffect(() => {
    setTranslatingTo(null);
    setTransErr(null);
  }, [ix.article.id]);

  if (!hydrated) return <div className="mt-6 h-[72px]" />;

  if (!brief) {
    return (
      <button
        type="button"
        onClick={() => fetchBrief(ix)}
        className="group mt-6 flex w-full items-center gap-5 rounded-[16px] border border-rule bg-raised/60 py-4 pl-5 pr-4 text-left transition-[border-color,background-color,transform,box-shadow] duration-200 hover:border-rule-strong hover:bg-raised hover:shadow-card active:scale-[0.995]"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-serif text-[19px] leading-none tracking-[-0.01em] text-ink [font-variation-settings:'opsz'_24]">
            {t("brief.title")}
            <ArrowRight size={15} strokeWidth={2} className="translate-y-px text-ink-4 transition-[transform,color] duration-300 ease-[var(--ease-out)] group-hover:translate-x-1 group-hover:text-rubric-text" aria-hidden />
          </span>
          <span className="mt-1.5 block truncate text-[13px] leading-snug text-ink-3">{t("read.hintKeys")}</span>
        </span>
        <kbd className="hidden sm:inline">B</kbd>
      </button>
    );
  }

  if (brief.status === "loading") return <BriefLoading ix={ix} t={t} />;

  if (brief.status === "error") {
    return (
      <div className="mt-6 flex flex-wrap items-center gap-3 rounded-[16px] border border-rule px-4 py-3.5 text-[13.5px]">
        <p className="text-rubric-text">{brief.error}</p>
        {brief.needKey && (
          <>
            <button type="button" onClick={openKeyMenu} className="font-medium text-ink underline decoration-rule-strong underline-offset-4">
              {t("topbar.addKey")}
            </button>
            <SignInLink className="font-medium text-ink underline decoration-rule-strong underline-offset-4" />
          </>
        )}
        <button type="button" onClick={() => fetchBrief(ix)} className="font-medium text-ink underline decoration-rule-strong underline-offset-4">
          {t("common.retry")}
        </button>
      </div>
    );
  }

  const { data, usage, modelKey } = brief;
  const avail = briefLangs(data);
  const desired: BriefLang = briefLang ?? lang;
  const activeLang: BriefLang = resolveBriefLang(data, desired);
  const view = briefInLang(data, activeLang);
  const caveats = view.caveats ?? [];
  const tb = (key: string) => translate(key, activeLang);

  const onSwitchLang = async (next: BriefLang) => {
    setTransErr(null);
    setUI({ briefLang: next, ...(open ? {} : { briefOpen: true }) });
    if (avail[next]) return;
    setTranslatingTo(next);
    const res = await ensureBriefLang(ix.article.id, next);
    setTranslatingTo(null);
    if (!res.ok && res.error) setTransErr({ error: res.error, needKey: res.needKey });
  };

  return (
    <section aria-label="Gloss" className="mt-6 rounded-[16px] border border-rule bg-raised/60 px-5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setUI({ briefOpen: !open })}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2.5 py-3.5 text-left"
        >
          <span className="shrink-0 text-[13.5px] font-medium text-ink">{tb("brief.title")}</span>
          <span className="truncate text-[13px] text-ink-3">
            {view.sections.length} {tb("brief.map")} {"\u00b7"} {view.claims.length} {tb("brief.claims")}
            {caveats.length > 0 && ` \u00b7 ${caveats.length} ${tb("brief.caveats")}`}
          </span>
        </button>

        <div
          role="radiogroup"
          aria-label={t("brief.langSwitch")}
          className="inline-flex shrink-0 items-center rounded-[9px] bg-sunk p-[2.5px] text-[12px] font-medium"
        >
          {(["zh", "en"] as const).map((code) => {
            const selected = (translatingTo ?? activeLang) === code;
            const busy = translatingTo === code;
            return (
              <button
                key={code}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={translatingTo !== null}
                onClick={() => void onSwitchLang(code)}
                className={`rounded-[7px] px-2.5 py-1 leading-none transition-colors ${
                  selected ? "bg-pill text-ink shadow-[0_1px_2px_rgb(0_0_0/0.1)]" : "text-ink-3 hover:text-ink"
                } disabled:cursor-wait`}
              >
                {busy ? (code === "zh" ? "中文…" : "EN…") : code === "zh" ? "中文" : "EN"}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setUI({ briefOpen: !open })}
          aria-label={tb("brief.title")}
          aria-expanded={open}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-sunk hover:text-ink"
        >
          <ChevronDown size={16} className={`transition-transform duration-300 ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {open && (
        <div className="rise border-t border-rule pb-5 pt-4" style={{ animationDuration: "0.45s" }}>
          {transErr && (
            <div className="mb-3.5 flex flex-wrap items-center gap-2.5 rounded-[10px] border border-rule px-3 py-2 text-[12.5px]">
              <p className="text-rubric-text">{transErr.error}</p>
              {transErr.needKey && (
                <>
                  <button type="button" onClick={openKeyMenu} className="font-medium text-ink underline decoration-rule-strong underline-offset-4">
                    {t("topbar.addKey")}
                  </button>
                  <SignInLink className="font-medium text-ink underline decoration-rule-strong underline-offset-4" />
                </>
              )}
              <button
                type="button"
                onClick={() => void onSwitchLang(briefLang ?? (activeLang === "en" ? "zh" : "en"))}
                className="font-medium text-ink underline decoration-rule-strong underline-offset-4"
              >
                {t("common.retry")}
              </button>
            </div>
          )}

          <div className="gloss-body !text-[16px] !leading-[1.6] text-pretty">
            <Answer text={view.gist} />
          </div>

          {view.claims.length > 0 && (
            <>
              <h3 className="mb-2.5 mt-6 text-[12.5px] font-medium text-ink-3">{tb("brief.claims")}</h3>
              <ol className="space-y-2.5">
                {view.claims.map((c, i) => (
                  <li key={i} className="rise grid grid-cols-[1.4rem_minmax(0,1fr)] text-[14.5px] leading-[1.5] text-ink" style={{ animationDuration: "0.5s", animationDelay: `${120 + i * 60}ms` }}>
                    <span className="font-serif text-[14px] leading-[1.55] tabular-nums text-ink-4">{i + 1}</span>
                    <span className="gloss-body !text-[14.5px]">
                      <Answer text={c.cite ? `${c.text} [¶${c.cite}]` : c.text} />
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}

          {caveats.length > 0 && (
            <>
              <h3 className="mb-2.5 mt-6 text-[12.5px] font-medium text-ink-3">{tb("brief.caveats")}</h3>
              <ul className="space-y-2.5">
                {caveats.map((c, i) => (
                  <li key={i} className="rise grid grid-cols-[1.4rem_minmax(0,1fr)] text-[14.5px] leading-[1.5] text-ink-2" style={{ animationDuration: "0.5s", animationDelay: `${200 + i * 60}ms` }}>
                    <span aria-hidden className="mt-[0.6em] size-[5px] rounded-full bg-rubric/70" />
                    <span className="gloss-body !text-[14.5px]">
                      <Answer text={c.cite ? `${c.text} [¶${c.cite}]` : c.text} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {view.sections.length > 0 && (
            <>
              <h3 className="mb-2 mt-6 text-[12.5px] font-medium text-ink-3">{tb("brief.map")}</h3>
              <ol className="grid gap-x-6 sm:grid-cols-2">
                {view.sections.map((s, i) => {
                  const next = view.sections[i + 1]?.start;
                  const end = next ? next - 1 : ix.byNumber.size;
                  return (
                    <li key={i} className="rise" style={{ animationDuration: "0.45s", animationDelay: `${260 + i * 40}ms` }}>
                      <button
                        type="button"
                        onClick={() => jumpTo(s.start)}
                        className="group flex w-full items-baseline gap-3 border-b border-rule py-2 text-left text-[14px] text-ink transition-colors hover:text-rubric-text"
                      >
                        <span className="w-4 shrink-0 font-serif text-[14px] tabular-nums text-ink-4">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{s.title}</span>
                        <span className="shrink-0 text-[12px] tabular-nums text-ink-4 group-hover:text-rubric-text">
                          ¶{s.start}
                          {end > s.start ? `-${end}` : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}

          <div className="mt-5 flex items-center gap-3 text-[11.5px] tabular-nums text-ink-4">
            <span>
              {modelKey ? MODELS[modelOf(modelKey)].label : ""}
              {usage ? ` / ${usage.promptTokens.toLocaleString()} in, ${usage.completionTokens} out / ${fmtCost(usage.costUsd)}` : ""}
            </span>
            {translatingTo && <span className="text-rubric-text">{t("brief.translating")}</span>}
            <button type="button" onClick={() => fetchBrief(ix)} className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-1 hover:bg-sunk hover:text-ink">
              <RotateCcw size={11} /> {t("common.retry")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The text in miniature: a few lines, each as long as a stretch of its
 * paragraphs, so every text has its own shape. While the brief is written,
 * the pen runs down them.
 */
function TextShape({ ix, scanning = false, className = "" }: { ix: DocIndex; scanning?: boolean; className?: string }) {
  const lines = useMemo(() => {
    const lens = [...ix.byNumber.values()].map((id) => (ix.texts.get(id) ?? "").split(/\s+/).length);
    const n = Math.min(6, lens.length);
    if (!n) return [];
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = Math.floor((i * lens.length) / n);
      const b = Math.max(a + 1, Math.floor(((i + 1) * lens.length) / n));
      let sum = 0;
      for (let j = a; j < b; j++) sum += lens[j];
      out.push(sum / (b - a));
    }
    const max = Math.max(...out, 1);
    return out.map((v) => 0.38 + 0.62 * Math.sqrt(v / max));
  }, [ix]);
  return (
    <span aria-hidden className={`text-shape ${scanning ? "is-scan" : ""} ${className}`}>
      {lines.map((w, i) => (
        <span key={i} style={{ width: `${Math.round(w * 100)}%`, ["--i" as string]: i }} />
      ))}
    </span>
  );
}

/** The brief takes a few seconds: say what is happening, and sketch the shape that is coming. */
function BriefLoading({ ix, t }: { ix: DocIndex; t: (key: string, vars?: Record<string, string | number>) => string }) {
  const steps = [
    t("brief.building"),
    t("brief.step2"),
    t("brief.step3"),
    t("brief.step4"),
  ];
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep((i) => Math.min(i + 1, steps.length - 1)), 2600);
    return () => clearInterval(t);
  }, [steps.length]);
  return (
    <section aria-busy aria-live="polite" className="mt-6 rounded-[16px] border border-rule bg-raised/60 px-5 py-5">
      <div className="mb-5 flex items-center gap-3">
        <p key={step} className="text-[12.5px] font-medium text-rubric-text" style={{ animation: "rise 0.4s var(--ease-out) both" }}>
          {steps[step]}
        </p>
        <TextShape ix={ix} scanning className="ml-auto" />
      </div>
      <div className="space-y-2.5" aria-hidden>
        <div className="shimmer h-3.5 w-[94%]" />
        <div className="shimmer h-3.5 w-[86%]" />
        <div className="shimmer h-3.5 w-[52%]" />
      </div>
      <div className="mt-6 space-y-2.5" aria-hidden>
        {[78, 64, 70].map((w, i) => (
          <div key={i} className="flex items-center gap-3">
            <div className="shimmer h-3 w-3 rounded-full" style={{ animationDelay: `${i * 0.1}s` }} />
            <div className="shimmer h-3" style={{ width: `${w}%`, animationDelay: `${i * 0.1}s` }} />
          </div>
        ))}
      </div>
    </section>
  );
}
