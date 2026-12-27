/**
 * Bilingual brief model and normalizers.
 *
 * Kept dependency-free so server routes, client components, and `node --test`
 * can all import it directly.
 */

export type BriefLang = "en" | "zh";

export type BriefCopy = {
  gist: string;
  claims: { text: string; cite: number }[];
  /** What to keep in mind before relying on it. Briefs written before caveats existed have none. */
  caveats?: { text: string; cite: number }[];
  sections: { title: string; start: number }[];
};

export type BriefData = BriefCopy & {
  /** English and Simplified Chinese copies generated together for instant switching. */
  en?: BriefCopy;
  zh?: BriefCopy;
};

const CJK_RE = /[\u4e00-\u9fff]/;

/** Normalize dashes (matching article.ts undash, including Chinese double em-dashes) and strip ==markers==. */
export function cleanBriefText(v: unknown): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/(\d)\s*[\u2013\u2014]+\s*(\d)/g, "$1-$2")
    .replace(/\s*\u2014+\s*/g, " - ")
    .replace(/\s+\u2013\s+/g, " - ")
    .replace(/\u2013/g, "-")
    .replace(/==/g, "")
    .trim();
}

/** Which languages a brief already carries (supports both bilingual and legacy single-language briefs). */
export function briefLangs(data: BriefData): { en: boolean; zh: boolean } {
  const hasEn = Boolean(data.en?.gist?.trim());
  const hasZh = Boolean(data.zh?.gist?.trim());
  if (hasEn || hasZh) return { en: hasEn, zh: hasZh };
  const isZh = CJK_RE.test(data.gist ?? "");
  return { en: !isZh, zh: isZh };
}

/** Resolve which language to display right now given a preferred language and what the brief holds. */
export function resolveBriefLang(data: BriefData, preferred: BriefLang): BriefLang {
  const avail = briefLangs(data);
  if (avail[preferred]) return preferred;
  return avail.zh ? "zh" : "en";
}

/** Return the brief copy in the requested language, falling back to top-level fields if needed. */
export function briefInLang(data: BriefData, lang: BriefLang): BriefCopy {
  if (lang === "zh" && data.zh?.gist?.trim()) return data.zh;
  if (lang === "en" && data.en?.gist?.trim()) return data.en;
  return {
    gist: data.gist,
    claims: data.claims,
    caveats: data.caveats,
    sections: data.sections,
  };
}

type RawRec = Record<string, unknown>;
const asObj = (v: unknown): RawRec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as RawRec) : null);

function extractPair(v: unknown, fallbackKey?: string): { en: string; zh: string; flat: string } {
  if (typeof v === "string") return { en: "", zh: "", flat: cleanBriefText(v) };
  const o = asObj(v);
  if (!o) return { en: "", zh: "", flat: "" };
  const en = cleanBriefText(o.en);
  const zh = cleanBriefText(o.zh);
  const flatVal = fallbackKey ? o[fallbackKey] : undefined;
  if (typeof flatVal === "string") return { en, zh, flat: cleanBriefText(flatVal) };
  const nested = asObj(flatVal);
  if (nested) {
    return {
      en: en || cleanBriefText(nested.en),
      zh: zh || cleanBriefText(nested.zh),
      flat: "",
    };
  }
  return { en, zh, flat: "" };
}

function parseSingleCopy(raw: RawRec, valid: Set<number>): BriefCopy {
  const gist = cleanBriefText(raw.gist);
  const parseCited = (list: unknown, max: number) =>
    (Array.isArray(list) ? list : [])
      .map((item) => {
        const o = asObj(item);
        if (!o) return null;
        const text = cleanBriefText(o.text ?? o.en ?? o.zh);
        if (!text) return null;
        const n = Number(o.cite);
        return { text, cite: valid.has(n) ? n : 0 };
      })
      .filter((x): x is { text: string; cite: number } => Boolean(x))
      .slice(0, max);

  const sections = (Array.isArray(raw.sections) ? raw.sections : [])
    .map((item) => {
      const o = asObj(item);
      if (!o) return null;
      const start = Number(o.start);
      const title = cleanBriefText(o.title ?? o.en ?? o.zh);
      if (!title || !valid.has(start)) return null;
      return { title, start };
    })
    .filter((x): x is { title: string; start: number } => Boolean(x))
    .sort((a, b) => a.start - b.start)
    .slice(0, 10);

  return {
    gist,
    claims: parseCited(raw.claims, 6),
    caveats: parseCited(raw.caveats, 4),
    sections,
  };
}

/**
 * Normalize a model's JSON response into a backwards-compatible BriefData.
 * Accepts paired `{ en, zh }` items, nested `{ en: {...}, zh: {...} }`, or flat single-language JSON.
 */
export function normalizeBriefData(raw: unknown, valid: Set<number>): BriefData {
  const d = asObj(raw) ?? {};

  // Case 1: Model nested full copies at top-level `{ en: { gist, ... }, zh: { gist, ... } }`
  const topEn = asObj(d.en);
  const topZh = asObj(d.zh);
  if ((topEn && "gist" in topEn) || (topZh && "gist" in topZh)) {
    const enCopy = topEn ? parseSingleCopy(topEn, valid) : null;
    const zhCopy = topZh ? parseSingleCopy(topZh, valid) : null;
    const base = (enCopy?.gist ? enCopy : zhCopy) ?? { gist: "", claims: [], caveats: [], sections: [] };
    return {
      ...base,
      ...(enCopy?.gist ? { en: enCopy } : {}),
      ...(zhCopy?.gist ? { zh: zhCopy } : {}),
    };
  }

  // Case 2: Paired per-item fields `{ gist: { en, zh }, claims: [{ en, zh, cite }], ... }` or flat strings
  const gistPair = extractPair(d.gist);

  const parsePairedCited = (list: unknown, max: number) => {
    const enOut: { text: string; cite: number }[] = [];
    const zhOut: { text: string; cite: number }[] = [];
    const flatOut: { text: string; cite: number }[] = [];
    let sawEn = false;
    let sawZh = false;
    for (const item of Array.isArray(list) ? list : []) {
      const o = asObj(item);
      if (!o) continue;
      const p = extractPair(o, "text");
      const n = Number(o.cite);
      const cite = valid.has(n) ? n : 0;
      if (p.en || p.zh) {
        if (p.en) sawEn = true;
        if (p.zh) sawZh = true;
        const enText = p.en || p.zh;
        const zhText = p.zh || p.en;
        if (enText && enOut.length < max) enOut.push({ text: enText, cite });
        if (zhText && zhOut.length < max) zhOut.push({ text: zhText, cite });
      } else if (p.flat && flatOut.length < max) {
        flatOut.push({ text: p.flat, cite });
      }
    }
    return { enOut, zhOut, flatOut, sawEn, sawZh };
  };

  const claims = parsePairedCited(d.claims, 6);
  const caveats = parsePairedCited(d.caveats, 4);

  const enSections: { title: string; start: number }[] = [];
  const zhSections: { title: string; start: number }[] = [];
  const flatSections: { title: string; start: number }[] = [];
  let sawSecEn = false;
  let sawSecZh = false;
  const rawSections = (Array.isArray(d.sections) ? d.sections : [])
    .map((s) => asObj(s))
    .filter((o): o is RawRec => o !== null && valid.has(Number(o.start)))
    .sort((a, b) => Number(a.start) - Number(b.start))
    .slice(0, 10);

  for (const o of rawSections) {
    const start = Number(o.start);
    const p = extractPair(o, "title");
    if (p.en || p.zh) {
      if (p.en) sawSecEn = true;
      if (p.zh) sawSecZh = true;
      const enTitle = p.en || p.zh;
      const zhTitle = p.zh || p.en;
      if (enTitle) enSections.push({ title: enTitle, start });
      if (zhTitle) zhSections.push({ title: zhTitle, start });
    } else if (p.flat) {
      flatSections.push({ title: p.flat, start });
    }
  }

  const hasEn = Boolean(gistPair.en || claims.sawEn || caveats.sawEn || sawSecEn);
  const hasZh = Boolean(gistPair.zh || claims.sawZh || caveats.sawZh || sawSecZh);

  if (hasEn || hasZh) {
    const enCopy: BriefCopy = {
      gist: gistPair.en || gistPair.flat || gistPair.zh,
      claims: claims.enOut.length ? claims.enOut : claims.flatOut,
      caveats: caveats.enOut.length ? caveats.enOut : caveats.flatOut,
      sections: enSections.length ? enSections : flatSections,
    };
    const zhCopy: BriefCopy = {
      gist: gistPair.zh || gistPair.flat || gistPair.en,
      claims: claims.zhOut.length ? claims.zhOut : claims.flatOut,
      caveats: caveats.zhOut.length ? caveats.zhOut : caveats.flatOut,
      sections: zhSections.length ? zhSections : flatSections,
    };
    const base = hasEn && enCopy.gist ? enCopy : zhCopy;
    return {
      ...base,
      ...(hasEn && enCopy.gist ? { en: enCopy } : {}),
      ...(hasZh && zhCopy.gist ? { zh: zhCopy } : {}),
    };
  }

  // Case 3: Pure legacy flat single-language response
  const flatCopy: BriefCopy = {
    gist: gistPair.flat,
    claims: claims.flatOut,
    caveats: caveats.flatOut,
    sections: flatSections,
  };
  const isZh = CJK_RE.test([flatCopy.gist, ...flatCopy.claims.map((c) => c.text)].join(" "));
  return {
    ...flatCopy,
    ...(flatCopy.gist ? (isZh ? { zh: flatCopy } : { en: flatCopy }) : {}),
  };
}

/**
 * Merge a translated BriefCopy into an existing single-language BriefData,
 * preserving the original paragraph citations (`cite`) and section `start` numbers by index.
 */
export function mergeBriefTranslation(existing: BriefData, rawTranslated: unknown, targetLang: BriefLang): BriefData {
  const sourceLang: BriefLang = targetLang === "zh" ? "en" : "zh";
  const source = briefInLang(existing, sourceLang);
  const t = asObj(rawTranslated) ?? {};

  const gist = cleanBriefText(t.gist) || source.gist;

  const rawClaims = Array.isArray(t.claims) ? t.claims : [];
  const claims = source.claims.map((orig, i) => {
    const item = rawClaims[i];
    const text = typeof item === "string" ? cleanBriefText(item) : cleanBriefText(asObj(item)?.text ?? asObj(item)?.[targetLang]);
    return { text: text || orig.text, cite: orig.cite };
  });

  const srcCaveats = source.caveats ?? [];
  const rawCaveats = Array.isArray(t.caveats) ? t.caveats : [];
  const caveats = srcCaveats.map((orig, i) => {
    const item = rawCaveats[i];
    const text = typeof item === "string" ? cleanBriefText(item) : cleanBriefText(asObj(item)?.text ?? asObj(item)?.[targetLang]);
    return { text: text || orig.text, cite: orig.cite };
  });

  const rawSections = Array.isArray(t.sections) ? t.sections : [];
  const sections = source.sections.map((orig, i) => {
    const item = rawSections[i];
    const title = typeof item === "string" ? cleanBriefText(item) : cleanBriefText(asObj(item)?.title ?? asObj(item)?.[targetLang]);
    return { title: title || orig.title, start: orig.start };
  });

  const translatedCopy: BriefCopy = { gist, claims, caveats, sections };
  const enCopy = targetLang === "en" ? translatedCopy : source;
  const zhCopy = targetLang === "zh" ? translatedCopy : source;

  return {
    ...enCopy,
    en: enCopy,
    zh: zhCopy,
  };
}
