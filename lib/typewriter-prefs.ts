"use client";

import { useSyncExternalStore } from "react";

export type TwPaperStock = "vellum" | "ledger" | "fern" | "antique";
export type TwPaperShape = "curved" | "flat";
export type TwCrest = "lily" | "olive" | "seal" | "none";
export type TwBorder = "none" | "meadow" | "airmail";
export type TwCapsuleShape = "round" | "bevel" | "wing";
export type TwCapsuleColor =
  | "porcelain"
  | "walnut"
  | "saddle"
  | "oxblood"
  | "juniper"
  | "cobalt"
  | "bakelite"
  | "terracotta";
export type TwRailFinish = "graphite" | "nickel" | "brass";
export type TwCharm = "mushroom" | "leaf" | "moon" | "key" | "none";
export type TwInkWear = "fresh" | "seasoned" | "worn" | "clean";
export type TwFont = "courier" | "serif" | "sans";
export type TwLampMode = "auto" | "day" | "night";

export type TypewriterPrefs = {
  paper: TwPaperStock;
  paperShape: TwPaperShape;
  crest: TwCrest;
  border: TwBorder;
  capsuleShape: TwCapsuleShape;
  capsuleColor: TwCapsuleColor;
  rail: TwRailFinish;
  charm: TwCharm;
  inkWear: TwInkWear;
  font: TwFont;
  fontSize: number;
  lampMode: TwLampMode;
  lampWarmth: number;
  lampIntensity: number;
  lampBeam: number;
  sound: boolean;
  volume: number;
};

export const DEFAULT_TW_PREFS: TypewriterPrefs = {
  paper: "vellum",
  paperShape: "curved",
  crest: "lily",
  border: "none",
  capsuleShape: "round",
  capsuleColor: "porcelain",
  rail: "graphite",
  charm: "mushroom",
  inkWear: "seasoned",
  font: "courier",
  fontSize: 19,
  lampMode: "auto",
  lampWarmth: 0.64,
  lampIntensity: 0.96,
  lampBeam: 1.0,
  sound: true,
  volume: 0.65,
};

export const TW_PAPER_STOCKS: {
  key: TwPaperStock;
  labelKey: string;
  dayBg: string;
  nightBg: string;
  swatch: string;
}[] = [
  { key: "vellum", labelKey: "tw.paperVellum", dayBg: "#f2ece1", nightBg: "#3d3c36", swatch: "#f0e8da" },
  { key: "ledger", labelKey: "tw.paperLedger", dayBg: "#e9eff2", nightBg: "#33393e", swatch: "#dfe9ef" },
  { key: "fern", labelKey: "tw.paperFern", dayBg: "#e8ede5", nightBg: "#343b35", swatch: "#dce5d8" },
  { key: "antique", labelKey: "tw.paperAntique", dayBg: "#ece0c9", nightBg: "#40382e", swatch: "#e4d4b7" },
];

export const TW_CAPSULE_FINISHES: {
  key: TwCapsuleColor;
  en: string;
  zh: string;
  swatch: string;
}[] = [
  { key: "porcelain", en: "Porcelain", zh: "瓷白", swatch: "#d9d2be" },
  { key: "walnut", en: "Walnut", zh: "胡桃木", swatch: "#5d4332" },
  { key: "saddle", en: "Saddle leather", zh: "马鞍皮", swatch: "#8a5233" },
  { key: "oxblood", en: "Oxblood", zh: "酒红", swatch: "#6d292f" },
  { key: "juniper", en: "Juniper", zh: "松绿", swatch: "#476051" },
  { key: "cobalt", en: "Cobalt", zh: "钴蓝", swatch: "#36507d" },
  { key: "bakelite", en: "Bakelite", zh: "胶木黑", swatch: "#29292c" },
  { key: "terracotta", en: "Terracotta", zh: "陶土", swatch: "#b85f41" },
];

export const TW_RAIL_FINISHES: { key: TwRailFinish; labelKey: string; swatch: string }[] = [
  { key: "graphite", labelKey: "tw.railGraphite", swatch: "#2e3133" },
  { key: "nickel", labelKey: "tw.railNickel", swatch: "#a7adb2" },
  { key: "brass", labelKey: "tw.railBrass", swatch: "#9f8249" },
];

export const TW_CAPSULE_SHAPES: { key: TwCapsuleShape; labelKey: string }[] = [
  { key: "round", labelKey: "tw.capRound" },
  { key: "bevel", labelKey: "tw.capBevel" },
  { key: "wing", labelKey: "tw.capWing" },
];

export const TW_CHARMS: { key: TwCharm; labelKey: string }[] = [
  { key: "mushroom", labelKey: "tw.charmMushroom" },
  { key: "leaf", labelKey: "tw.charmLeaf" },
  { key: "moon", labelKey: "tw.charmMoon" },
  { key: "key", labelKey: "tw.charmKey" },
  { key: "none", labelKey: "tw.charmNone" },
];

export const TW_CRESTS: { key: TwCrest; labelKey: string }[] = [
  { key: "lily", labelKey: "tw.markLily" },
  { key: "olive", labelKey: "tw.markOlive" },
  { key: "seal", labelKey: "tw.markSeal" },
  { key: "none", labelKey: "tw.markNone" },
];

export const TW_BORDERS: { key: TwBorder; labelKey: string }[] = [
  { key: "none", labelKey: "tw.borderNone" },
  { key: "meadow", labelKey: "tw.borderMeadow" },
  { key: "airmail", labelKey: "tw.borderAirmail" },
];

export const TW_INK_WEARS: { key: TwInkWear; labelKey: string }[] = [
  { key: "fresh", labelKey: "tw.inkFresh" },
  { key: "seasoned", labelKey: "tw.inkSeasoned" },
  { key: "worn", labelKey: "tw.inkWorn" },
  { key: "clean", labelKey: "tw.inkClean" },
];

export const TW_FONTS: { key: TwFont; labelKey: string }[] = [
  { key: "courier", labelKey: "tw.fontCourier" },
  { key: "serif", labelKey: "tw.fontSerif" },
  { key: "sans", labelKey: "tw.fontSans" },
];

const KEY = "gloss:typewriter";
const listeners = new Set<() => void>();
let cache: TypewriterPrefs | null = null;

function read(): TypewriterPrefs {
  if (typeof window === "undefined") return DEFAULT_TW_PREFS;
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<TypewriterPrefs>;
    cache = { ...DEFAULT_TW_PREFS, ...raw };
  } catch {
    cache = DEFAULT_TW_PREFS;
  }
  return cache;
}

export function setTypewriterPrefs(patch: Partial<TypewriterPrefs>) {
  cache = { ...read(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {}
  listeners.forEach((l) => l());
}

export function useTypewriterPrefs(): TypewriterPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => DEFAULT_TW_PREFS
  );
}
