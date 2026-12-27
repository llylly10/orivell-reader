export type FolioLightId = 'candle' | 'oil' | 'desk' | 'fire' | 'sun' | 'rain';
export type FolioWallKey = 'light' | 'dark' | 'color';
export type FolioPaperType = 'wove' | 'bright' | 'antique' | 'laid' | 'bible' | 'news' | 'coated';
export type FolioToolId = 'pen' | 'pencil' | 'yellow' | 'pink' | 'eraser';
export type FolioBindingKind = 'cloth' | 'leather';

export interface FolioBarState {
  left: number | null;
  right: number | null;
  first: number;
  pages: number;
  spread: number;
  totalLeaves: number;
  tool: FolioToolId | null;
  bookmarked: boolean;
  canPrev: boolean;
  canNext: boolean;
  undo: boolean;
  redo: boolean;
  finger: string | null;
}

export interface FolioLightItemState {
  side: number;
  on: boolean;
  brightness: number;
  warmth?: number;
  time?: number;
  clock?: boolean;
  liveliness?: number;
}

export interface FolioLightState {
  room: FolioLightId | null;
  choice: FolioLightId;
  daylight: number;
  dark: boolean;
  wall: FolioWallKey;
  candleLit: boolean;
  candleRemaining: number;
  candleMinutes: number;
  lights: Record<FolioLightId, FolioLightItemState>;
  wallBookBg: string;
}

export interface FolioPaperState {
  type: FolioPaperType;
  binding: FolioBindingKind;
}

export interface FolioPickedState {
  text: string;
  box: { l: number; r: number; t: number; b: number };
}

export interface FolioFlagTipState {
  flag: { key: string; page: number; spread: number; label?: string };
  box: { l: number; r: number; t: number; b: number };
}

export interface GlossDocProvider {
  numPages: number;
  pageW: number;
  pageH: number;
  getPageData: (pageNum: number) => unknown;
  renderCanvas: (pageNum: number, width: number, height: number) => HTMLCanvasElement;
  getOutline?: () => unknown[];
}

export interface FolioHostCallbacks {
  onBar?: (state: FolioBarState) => void;
  onLight?: (state: FolioLightState) => void;
  onPaper?: (state: FolioPaperState) => void;
  onMagnifier?: (enabled: boolean) => void;
  onChrome?: (hidden: boolean) => void;
  onToast?: (msg: string, ms?: number) => void;
  onPicked?: (picked: FolioPickedState | null) => void;
  onFlagTip?: (tip: FolioFlagTipState | null) => void;
  onClosePopovers?: () => boolean;
  onTapPage?: (hit: { page: number; u: number; v: number }) => boolean;
  onOutline?: (outline: unknown[]) => void;
}

export const LIGHTS: Record<
  FolioLightId,
  {
    label: string;
    warmth?: [number, number, number];
    time?: [number, number, number];
    brightness: [number, number, number];
    liveliness?: [number, number, number] | null;
    side: number;
    timer?: boolean;
  }
>;
export const DIM: [number, number];
export const WALLS: Array<{ key: FolioWallKey; label: string; bg: string | null; fg?: string }>;
export const PAPER_TYPES: Record<FolioPaperType, { label: string; note: string; tint: string }>;
export const PAPER_ORDER: FolioPaperType[];
export const LIGHT_TILES: FolioLightId[];
export function tile(name: string, k: number, n: number, over?: number): string;
export function drawTool(canvas: HTMLCanvasElement, kind: 'pen' | 'pencil' | 'marker' | 'eraser', rgb?: [number, number, number]): Promise<void>;

export const inkSettings: {
  get(tool: FolioToolId): Record<string, unknown>;
  set(tool: FolioToolId, key: string, value: unknown): void;
  penColor(): { id: string; rgb: [number, number, number]; name: string };
  markerColor(tool: 'yellow' | 'pink'): { id: string; rgb: [number, number, number]; ui?: string; name: string };
  pencilColor(): { id: string; rgb: [number, number, number] | null; ui?: string; name: string };
  pencilGrade(): { id: string; rgb: [number, number, number]; name: string };
  onChange(fn: () => void): void;
};

export class FolioHost {
  constructor(canvas: HTMLCanvasElement, callbacks?: FolioHostCallbacks);
  openGlossBook(opts: {
    id: string;
    title: string;
    author?: string;
    bindingHex?: string;
    initialPage?: number;
    provider: GlossDocProvider;
  }): Promise<void>;
  updateProvider(provider: GlossDocProvider, opts?: { keepPage?: number | null }): void;
  resize(w?: number, h?: number): void;
  next(): void;
  prev(): void;
  jumpToPage(page: number): void;
  returnToFinger(): void;
  goToFlag(): void;
  setTool(tool: FolioToolId): void;
  undo(redo?: boolean): void;
  toggleBookmark(): void;
  toggleMagnifier(): void;
  markPicked(tool: 'yellow' | 'pink'): void;
  copyPicked(): void;
  dropPicked(): void;
  selectLight(id: FolioLightId): void;
  lightCandle(minutes: number): void;
  addCandleTime(minutes?: number): void;
  snuffCandle(): void;
  setLightSetting(id: FolioLightId, key: string, value: number | boolean): void;
  setDaylight(v: number): void;
  setDarkPages(on: boolean): void;
  setWall(wall: FolioWallKey): void;
  setPaperType(type: FolioPaperType): void;
  setBinding(kind: FolioBindingKind): void;
  dispose(): void;
}
