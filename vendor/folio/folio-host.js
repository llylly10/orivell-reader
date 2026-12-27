// FolioHost: embeds Folio's genuine 3D open-book engine (Reader, Lighting, LampShow,
// Stage, Palette, Loupe, PaperMaps, InkLayer, Words) cleanly inside Gloss's React Reader.
//
// Preserves Folio's exact WebGL rendering, conical page-turn drag physics, 4-bounce
// radiosity lightfield, real Blender lamp/candle flames, and stationery ink layers while
// restoring document.body styles cleanly on dispose() so Gloss's Scroll mode is untouched.

import * as THREE from 'three';
import { Reader } from './reader.js';
import { Lighting, LIGHTS, DIM } from './lighting.js';
import { Palette, WALLS } from './palette.js';
import { Stage } from './stage.js';
import { LampShow } from './lampshow.js';
import { edgesPicture } from './bookmats.js';
import { loadBindings, setBindingArt, setDefaultBinding, bindingKind } from './binding.js';
import { bookDims, makeBookMaterials, restyleBookMaterials } from './book3d.js';
import { Loupe } from './loupe.js';
import { PaperMaps } from './papermaps.js';
import {
  PAPER_TYPES,
  PAPER_ORDER,
  fromType,
  reliefOf,
  resolvePaper,
  loadLibraryPaper,
  saveLibraryPaper,
  loadLivingWear,
  loadStrongThrough,
} from './paper.js';
import { luminance, themePalette } from './textures.js';
import { coverArt, spineArt } from './stamping.js';
import { seedOf } from './years.js';
import { leavesOf, firstInside } from './leaves.js';
import { SHELF_Z } from './shelf.js';
import { setGlossDocProvider, renderQueue } from './pdfdoc.js';
import { inkSettings, PEN_COLORS, MARKER_COLORS, PENCIL_GRADES, PENCIL_COLORS } from './ink.js';
import { drawTool, LIGHT_TILES, tile } from './ui-pictures.js';
import * as store from './store.js';

export { LIGHTS, DIM, WALLS, PAPER_TYPES, PAPER_ORDER, LIGHT_TILES, tile, drawTool, inkSettings, PEN_COLORS, MARKER_COLORS, PENCIL_GRADES, PENCIL_COLORS, themePalette };

const DEG = Math.PI / 180;
const FOV = 18;
const CANDLE_KEY = 'folio.candle.min';
const MINUTES = [10, 15, 25, 45];

function pref(key, fallback) {
  try {
    const v = localStorage.getItem('folio.' + key);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function setPref(key, value) {
  try {
    localStorage.setItem('folio.' + key, value);
  } catch {}
}

export class FolioHost {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.cb = callbacks;
    this.isTouch = typeof window !== 'undefined' && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1);
    this.penSeen = false;
    this.ctrlDown = false;
    this.tapMs = 450;
    this.dirty = 3;
    this.lastT = performance.now() / 1000;
    this.clock = 0;
    this.timeScale = 1;
    this.stepping = false;
    this.disposed = false;
    this.rafId = 0;
    this.lightRate = 30;
    this.strain = 0;
    this.lightOnly = false;
    this.lastRenderT = 0;
    this.lightUiT = 0;

    this.libraryPaper = loadLibraryPaper();
    this.livingWear = loadLivingWear();
    this.strongThrough = loadStrongThrough();
    this.handledCache = new WeakMap();
    this.theme = WALLS.some((w) => w.key === pref('theme', 'light')) ? pref('theme', 'light') : 'light';
    this.chromeHidden = false;
    this.peek = null;
    this.peekT = 0;
    this.edgeT = 0;
    this.turnSaveT = 0;
    this.turnSave = null;
    this.lens = null;
    this.woke = false;
    this.entry = null;
    this.ownedTex = [];

    // Remember original body inline values so Scroll mode / Gloss themes restore cleanly.
    const bs = document.body.style;
    this._savedBody = {
      bg: bs.getPropertyValue('--bg'),
      fg: bs.getPropertyValue('--fg'),
      hadNight: 'night' in document.body.dataset,
    };

    this.initRenderer();
    this.initScene();
    this.initShelfStub();
    this.initUiBridge();

    this.reader = new Reader(this);
    this.lighting = new Lighting(this);
    this.magnifier = new Loupe();
    this.palette.set(this.theme, null, true);

    this.resize();
    this.bindInput();

    this.rafId = requestAnimationFrame((t) => this.frame(t));
  }

  get width() {
    return this.w || this.canvas.clientWidth || window.innerWidth;
  }
  get height() {
    return this.h || this.canvas.clientHeight || window.innerHeight;
  }

  get candleMinutes() {
    let m = 25;
    try {
      m = parseInt(localStorage.getItem(CANDLE_KEY) || '25', 10);
    } catch {}
    return MINUTES.includes(m) ? m : 25;
  }
  set candleMinutes(m) {
    try {
      localStorage.setItem(CANDLE_KEY, String(m));
    } catch {}
  }

  // ------------------------------------------------------------------ renderer & scene
  initRenderer() {
    const r = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = r;
    this.maxAniso = Math.min(8, r.capabilities.getMaxAnisotropy());
    this._onCtxLost = (e) => e.preventDefault();
    this._onCtxRestored = () => this.repaint();
    this.canvas.addEventListener('webglcontextlost', this._onCtxLost);
    this.canvas.addEventListener('webglcontextrestored', this._onCtxRestored);
  }

  repaint() {
    if (this.disposed) return;
    loadBindings(this.renderer, () => this.invalidate());
    this.shared.paper.restore();
    this.lighting.beams.restore();
    this.stage.stale = true;
    this.reader.repaint();
    this.invalidate();
  }

  initScene() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 1200);
    this.cameraBase = new THREE.Vector3(0, 0, 54);

    this.palette = new Palette();
    this.stage = new Stage(this);
    this.stage.strength = 0;
    this.scene.add(this.stage.mesh);

    this.lamps = new LampShow(this);
    this.scene.add(this.lamps.group);

    const redraw = () => this.invalidate();
    const paper = new PaperMaps(this.renderer, { aniso: this.maxAniso, changed: redraw, relief: reliefOf });
    loadBindings(this.renderer, redraw);
    this.shared = { paper, edges: edgesPicture(this.maxAniso, redraw) };
  }

  initShelfStub() {
    this.shelf = {
      group: new THREE.Group(),
      entries: [],
      selected: 0,
      hiddenEntry: null,
      openGap: 0,
      openGapWidth: 0,
      buildModel() {},
      ensureCover() {},
      syncMarkers() {},
      syncPaper() {},
      liftFlag() {},
      lampFrame: () => null,
    };
  }

  initUiBridge() {
    const host = this;
    this.ui = {
      get chromeHidden() {
        return host.chromeHidden;
      },
      panelMode: null,
      writing() {},
      setReading() {},
      setTheme() {},
      setMagnifier(on) {
        host.cb.onMagnifier?.(!!on);
      },
      pokeChrome() {
        if (host.chromeHidden) {
          host.chromeHidden = false;
          host.cb.onChrome?.(false);
        }
      },
      restChrome() {
        if (!host.chromeHidden) {
          host.chromeHidden = true;
          host.cb.onChrome?.(true);
        }
      },
      toggleChrome() {
        host.chromeHidden = !host.chromeHidden;
        host.cb.onChrome?.(host.chromeHidden);
      },
      closePanel() {},
      closePopovers() {
        return host.cb.onClosePopovers ? !!host.cb.onClosePopovers() : false;
      },
      toggleInkPop() {},
      placePop() {},
      syncLight() {
        host.emitLight();
      },
      toast(msg, ms = 2400) {
        host.cb.onToast?.(msg, ms);
      },
      setFinger(label) {
        host._finger = label;
        host.emitBar();
      },
      onOpened() {
        host.emitBar();
        host.emitLight();
      },
      onOutline(outline) {
        host.cb.onOutline?.(outline || []);
      },
      onText() {},
      onNumbers() {},
      updateReaderBar(bar) {
        host._bar = bar;
        host.emitBar();
      },
      showFlagTip(flag, onGo) {
        host._flagGo = onGo;
        host.emitFlagTip(flag);
      },
      placeFlagTip(box) {
        if (host.peek) host.cb.onFlagTip?.({ flag: host.peek.flag, box });
      },
      hideFlagTip() {
        host._flagGo = null;
        host.cb.onFlagTip?.(null);
      },
      showPicked() {
        const text = host.reader.pickedText();
        const box = host.reader.pickedBox();
        if (text && box) host.cb.onPicked?.({ text, box });
      },
      placePicked() {
        if (!host.reader.picked) return;
        const text = host.reader.pickedText();
        const box = host.reader.pickedBox();
        if (text && box) host.cb.onPicked?.({ text, box });
      },
      hidePicked() {
        host.cb.onPicked?.(null);
      },
      copyPicked() {
        const text = host.reader.pickedText();
        if (text && navigator.clipboard) {
          navigator.clipboard.writeText(text).catch(() => {});
          host.cb.onToast?.('Copied', 1400);
        }
        host.reader.dropPicked();
      },
      syncFinder() {},
      nudge() {},
    };
  }

  emitBar() {
    if (!this._bar || !this.reader.isOpen) return;
    this.cb.onBar?.({
      ...this._bar,
      spread: this.reader.s,
      totalLeaves: this.reader.d ? this.reader.d.leaves : 1,
      finger: this._finger || null,
    });
  }

  emitLight() {
    const L = this.lighting;
    if (!L) return;
    const c = L.candleLit;
    const s = {};
    for (const id of LIGHT_TILES) s[id] = { ...L.settings(id), side: L.sideOf(id), on: L.isOn(id) };
    this.cb.onLight?.({
      room: L.room,
      choice: L.choice,
      daylight: L.daylight,
      dark: L.dark,
      wall: this.theme,
      candleLit: !!c,
      candleRemaining: c ? c.remaining : 0,
      candleMinutes: this.candleMinutes,
      lights: s,
      wallBookBg: this.entry ? themePalette(this.entry.look).bg : '#3a4a3f',
    });
  }

  emitPaper() {
    const meta = this.reader.meta;
    const type = (meta?.paper?.type) || this.libraryPaper.type || 'wove';
    const binding = meta?.look ? bindingKind(meta.look) : 'cloth';
    this.cb.onPaper?.({ type, binding });
  }

  emitFlagTip(flag) {
    const box = this.reader.isOpen ? this.reader.flagBox(flag.key) : null;
    if (box) this.cb.onFlagTip?.({ flag, box });
  }

  goToFlag() {
    const pk = this.peek;
    if (!pk) return;
    this.clearPeek();
    if (pk.where === 'reader' && this.reader.isOpen) this.reader.jumpTo(pk.flag.spread);
  }

  flagTap(hit, where) {
    const pk = this.peek;
    if (pk && pk.where === where && pk.flag.key === hit.flag.key && pk.entry === hit.entry) {
      this.goToFlag();
      return;
    }
    this.clearPeek();
    this.peek = { ...hit, where };
    this.ui.showFlagTip(hit.flag, () => this.goToFlag());
    clearTimeout(this.peekT);
    this.peekT = setTimeout(() => this.clearPeek(), 6000);
    this.invalidate();
  }

  clearPeek() {
    if (!this.peek) return;
    this.peek = null;
    clearTimeout(this.peekT);
    this.ui.hideFlagTip();
    this.invalidate();
  }

  placePeek() {
    const pk = this.peek;
    if (!pk) return;
    const box = this.reader.isOpen ? this.reader.flagBox(pk.flag.key) : null;
    if (!box) this.clearPeek();
    else this.ui.placeFlagTip(box);
  }

  handlePageTap(hit) {
    return this.cb.onTapPage ? !!this.cb.onTapPage(hit) : false;
  }

  // ------------------------------------------------------------------ sizing & invalidation
  resize(w, h) {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const width = Math.max(1, Math.floor(w || rect?.width || window.innerWidth));
    const height = Math.max(1, Math.floor(h || rect?.height || window.innerHeight));
    this.w = width;
    this.h = height;
    this.lightRate = 30;
    this.strain = 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    const tanH = Math.tan((FOV * DEG) / 2);
    const bookH = 24.3 * 0.8;
    const aspect = width / height;
    const dH = bookH / (0.64 * 2 * tanH);
    const minW = aspect < 0.8 ? 27 : 34;
    const dW = minW / (2 * tanH * aspect);
    const dist = Math.max(dH, dW);
    const centerPx = height * 0.515;
    const yOff = ((centerPx - height / 2) / height) * 2 * tanH * dist;
    this.cameraBase.set(0, yOff, SHELF_Z + dist);
    this.camera.position.copy(this.cameraBase);
    this.camera.updateProjectionMatrix();
    if (this.stage) this.stage.stale = true;
    if (this.magnifier) this.magnifier.setSize(width, height, this.renderer.getPixelRatio(), this.renderer.capabilities.maxTextureSize);
    if (this.reader) this.reader.resize();
    this.invalidate();
  }

  worldPerPx(z) {
    const dist = this.cameraBase.z - z;
    return (2 * Math.tan((FOV * DEG) / 2) * dist) / this.height;
  }

  invalidate() {
    this.dirty = Math.max(this.dirty, 2);
  }

  // ------------------------------------------------------------------ paper & wear helpers
  paperFor(meta) {
    return resolvePaper(meta.paper || this.libraryPaper, {
      scanTone: meta.pageTone || null,
      lived: this.livingWear ? this.livedWear(meta) : 0,
      type: fromType(meta),
      strong: this.strongThrough,
    });
  }

  livedWear(meta) {
    return 1 - Math.exp(-(meta.turns || 0) / 1800);
  }

  handled(meta, k) {
    const bits = this.handledBits(meta);
    return k >= 0 && (bits[k >> 3] & (1 << (k & 7))) !== 0;
  }

  handledBits(meta) {
    let c = this.handledCache.get(meta);
    if (!c || c.src !== meta.handled) {
      const n = Math.ceil(Math.ceil((meta.pages || 1) / 2) / 8);
      const bits = new Uint8Array(n);
      try {
        if (meta.handled) {
          const raw = atob(meta.handled);
          for (let i = 0; i < Math.min(n, raw.length); i++) bits[i] = raw.charCodeAt(i);
        }
      } catch {}
      c = { src: meta.handled, bits };
      this.handledCache.set(meta, c);
    }
    return c.bits;
  }

  noteTurn(meta, k) {
    const bits = this.handledBits(meta);
    if (k >> 3 < bits.length) bits[k >> 3] |= 1 << (k & 7);
    meta.handled = btoa(String.fromCharCode(...bits));
    this.handledCache.get(meta).src = meta.handled;
    meta.turns = (meta.turns || 0) + 1;
    clearTimeout(this.turnSaveT);
    this.turnSave = () => {
      this.turnSave = null;
      store.putBook(meta).catch(() => {});
    };
    this.turnSaveT = setTimeout(() => this.turnSave && this.turnSave(), 2000);
  }

  saveNow() {
    clearTimeout(this.turnSaveT);
    if (this.turnSave) this.turnSave();
    if (this.reader) this.reader.saveNow();
  }

  // ------------------------------------------------------------------ open & refresh Gloss article
  async openGlossBook({ id, title, author, bindingHex, initialPage = 1, provider }) {
    if (this.disposed) return;
    setGlossDocProvider(provider);

    // Dispose any previously opened book
    if (this.reader.isOpen) this.reader.finishClose(true);
    this.disposeOwnedTextures();

    const saved = await store.getBookMeta(id).catch(() => null);
    if (this.disposed) return;

    const cloth = bindingHex || '#32483b';
    const darkCloth = luminance(cloth) < 0.3;
    const savedMaterial = saved?.look?.material || pref('binding', 'cloth');
    const look = {
      cloth,
      ink: darkCloth ? '#efebe2' : '#1f1d1a',
      accent: darkCloth ? '#d9ab5f' : '#1d1b19',
      material: savedMaterial === 'leather' ? 'leather' : 'cloth',
      spineStyle: 'serif',
      coverMode: 'typeset',
    };

    const numPages = Math.max(1, provider.numPages || 1);
    const aspect = (provider.pageW || 900) / (provider.pageH || 1280);

    const meta = {
      id,
      title: title || 'Untitled',
      author: author || '',
      pages: numPages,
      aspect,
      from: 1,
      spread: saved?.spread || 0,
      bookmarks: Array.isArray(saved?.bookmarks) ? [...saved.bookmarks] : [],
      flagNames: saved?.flagNames ? { ...saved.flagNames } : {},
      look,
      paper: saved?.paper || undefined,
      inner: 0.12,
      pageTone: '#ffffff',
      toneV: 1,
      size: numPages * 8000,
      turns: saved?.turns || 0,
      handled: saved?.handled || '',
    };

    const paper = this.paperFor(meta);
    // Give short/medium articles a sculptural Folio hardcover block thickness (~2.5cm) so the sloped fore-edge & arch shine.
    const visualCalRel = paper.calRel * Math.max(1, 240 / Math.max(12, numPages));
    const d = bookDims(numPages, aspect, visualCalRel, 1);

    const spineTex = spineArt(meta, look, d.arc, d.Hc, d.T + 0.35, this.maxAniso, 26);
    const coverTex = coverArt(meta, look, d.Wc, d.Hc, this.maxAniso, 26);
    const mats = makeBookMaterials(look, { spine: spineTex }, this.shared, d, paper);
    setBindingArt(mats.cover, coverTex);
    this.ownedTex.push(spineTex, coverTex);

    const slot = new THREE.Object3D();
    slot.position.set(0, 0, SHELF_Z);

    const entry = {
      meta,
      d,
      look,
      mats,
      model: { hurt: { wear: paper.wear, seed: seedOf(meta) } },
      slot,
    };
    this.entry = entry;

    this.palette.set(this.theme, look, true);
    this.lighting.restore();
    if (!this.lighting.isOn(this.lighting.choice) && (this.lighting.room || this.lighting.candleLit)) {
      this.lighting.setChoice(this.lighting.room || 'candle');
    }

    // Open straight into reading state (no shelf-flight delay)
    const targetPage = Math.max(1, Math.min(numPages, initialPage || 1));
    await this.reader.open(entry, { at: targetPage });
    if (this.disposed) return;

    this.reader.s = this.reader.sTarget;
    this.reader.tl = 99;
    this.reader.update(0, this.clock);

    this.lighting.at = 1;
    this.lighting.update(0.016);
    this.palette.update(10, this.lighting.evening);

    this.reader.placeLightFrame();
    this.reader.rigNow();
    this.reader.model.relight(true);
    this.reader.model.work(1e9);
    this.reader.rigStale = false;
    this.reader.lightStale = false;
    this.stage.strength = 0;

    this.emitBar();
    this.emitLight();
    this.emitPaper();
    this.invalidate();
  }

  /** Refresh rendered page textures when Gloss highlights, glosses, translation, or typography change. */
  updateProvider(provider, { keepPage = null } = {}) {
    if (this.disposed || !this.reader.isOpen) return;
    setGlossDocProvider(provider);
    const r = this.reader;
    const numPages = Math.max(1, provider.numPages || 1);
    const countChanged = numPages !== r.d.pages;

    if (countChanged) {
      r.meta.pages = numPages;
      r.d.pages = numPages;
      r.d.leaves = leavesOf(numPages, r.d.from);
      if (r.doc) r.doc.numPages = numPages;
      const targetS = keepPage != null ? Math.min(r.d.leaves, Math.max(0, r.spreadWith(Math.min(numPages, Math.max(1, keepPage))))) : Math.min(r.d.leaves, r.s);
      r.s = targetS;
      r.sTarget = targetS;
      r.layStacks();
      r.syncFlags();
      r.lightStale = true;
    }

    // Invalidate all cached page canvases so highlights/glosses/translations redraw immediately
    renderQueue.cancelWhere((j) => j.key.startsWith(r.meta.id + ':'));
    for (const rec of r.pages.values()) {
      if (rec.tex) rec.tex.dispose();
    }
    r.pages.clear();
    r.prefetchSpread(r.s, 0);
    r.refreshAllLeafTextures();

    if (countChanged && r.doc) {
      r.closeText();
      r.openText();
      r.readText(r.doc);
    }

    r.updateBar();
    this.invalidate();
  }

  disposeOwnedTextures() {
    for (const t of this.ownedTex) t?.dispose?.();
    this.ownedTex = [];
  }

  // ------------------------------------------------------------------ public reading controls
  next() {
    if (this.reader.isOpen) this.reader.next();
  }
  prev() {
    if (this.reader.isOpen) this.reader.prev();
  }
  jumpToPage(page) {
    if (!this.reader.isOpen) return;
    const p = Math.max(firstInside(this.reader.d.from), Math.min(this.reader.d.pages, page));
    this.reader.goToPage(p);
  }
  returnToFinger() {
    if (this.reader.isOpen) this.reader.returnToFinger();
  }
  setTool(tool) {
    if (!this.reader.isOpen) return;
    this.reader.setTool(tool);
  }
  undo(redo = false) {
    if (this.reader.isOpen) this.reader.undo(redo);
  }
  toggleBookmark() {
    if (this.reader.isOpen) this.reader.toggleBookmark();
  }
  toggleMagnifier() {
    this.magnifier.enabled = !this.magnifier.enabled;
    if (this.magnifier.enabled) this.magnifier.point(this.width / 2, this.height / 2, true);
    this.ui.setMagnifier(this.magnifier.enabled);
    if (this.reader.isOpen) this.reader.onZoomSettled();
    this.invalidate();
  }
  markPicked(tool) {
    if (this.reader.isOpen) this.reader.markPicked(tool);
  }
  copyPicked() {
    this.ui.copyPicked();
  }
  dropPicked() {
    if (this.reader.isOpen) this.reader.dropPicked();
  }

  // ------------------------------------------------------------------ lighting, wall, paper, binding
  selectLight(id) {
    const L = this.lighting;
    if (!LIGHTS[id]) return;
    const wasOn = L.isOn(id);
    L.setChoice(id);
    if (LIGHTS[id].timer) {
      if (wasOn) {
        L.snuffCandle();
      } else {
        // Switch cleanly to pure Candle scene (turn off any active room light).
        if (L.room) L.toggle(L.room, false);
        L.lightCandle(this.candleMinutes);
      }
    } else {
      if (wasOn) {
        L.toggle(id, false);
      } else {
        // Switch cleanly to this room light (silently stop any burning candle without toast).
        if (L.candleLit) {
          L.sources.candle.replaced = true;
          L.sources.candle.stop('switch');
        }
        L.toggle(id, true);
      }
    }
    this.emitLight();
  }

  lightCandle(minutes) {
    this.candleMinutes = minutes;
    const L = this.lighting;
    if (L.room) L.toggle(L.room, false);
    L.setChoice('candle');
    L.lightCandle(minutes);
    this.emitLight();
  }

  addCandleTime(minutes = 5) {
    this.lighting.addCandleTime(minutes);
    this.emitLight();
  }

  snuffCandle() {
    this.lighting.snuffCandle();
    this.emitLight();
  }

  setLightSetting(id, key, value) {
    this.lighting.set(id, key, value);
    this.emitLight();
  }

  setDaylight(v) {
    this.lighting.daylight = v;
    this.emitLight();
  }

  setDarkPages(on) {
    this.lighting.dark = !!on;
    this.emitLight();
  }

  setWall(wall) {
    if (!WALLS.some((w) => w.key === wall)) return;
    this.theme = wall;
    setPref('theme', wall);
    this.palette.set(wall, this.entry?.look || null);
    this.emitLight();
    this.invalidate();
  }

  setPaperType(type) {
    if (!PAPER_TYPES[type]) return;
    this.libraryPaper = { type };
    saveLibraryPaper(this.libraryPaper);
    if (this.reader.isOpen && this.reader.meta) {
      delete this.reader.meta.paper;
      this.reader.applyPaper(false);
    }
    this.emitPaper();
    this.invalidate();
  }

  setBinding(kind) {
    if (kind !== 'cloth' && kind !== 'leather') return;
    setPref('binding', kind);
    setDefaultBinding(kind);
    if (this.entry && this.reader.isOpen) {
      this.entry.look = { ...this.entry.look, material: kind };
      this.entry.meta.look = this.entry.look;
      restyleBookMaterials(this.entry.mats, this.entry.look, false);
      this.reader.applyPaper(false);
      store.putBook(this.entry.meta).catch(() => {});
    }
    this.emitPaper();
    this.invalidate();
  }

  // ------------------------------------------------------------------ pointer, wheel, keyboard input
  bindInput() {
    const c = this.canvas;
    this._onContextMenu = (e) => e.preventDefault();
    this._onPointerDown = (e) => this.onPointerDown(e);
    this._onPointerMove = (e) => this.onPointerMove(e);
    this._onPointerUp = (e) => this.onPointerUp(e);
    this._onWheel = (e) => this.onWheel(e);
    this._onKeyDown = (e) => {
      this.ctrlDown = e.ctrlKey || e.metaKey;
      this.onKey(e);
    };
    this._onKeyUp = (e) => {
      this.ctrlDown = e.ctrlKey || e.metaKey;
    };
    this._onBlur = () => {
      this.ctrlDown = false;
    };
    this._onVisibility = () => {
      if (document.hidden) this.saveNow();
      else {
        this.lastT = performance.now() / 1000;
        this.invalidate();
      }
    };
    this._onPageHide = () => this.saveNow();

    c.addEventListener('contextmenu', this._onContextMenu);
    c.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    c.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('pagehide', this._onPageHide);
  }

  onPointerDown(e) {
    if (!this.reader.isOpen) return;
    if (
      this.chromeHidden &&
      (e.clientY < 70 || e.clientY > this.height - 90) &&
      !this.reader.hitBook(e.clientX, e.clientY) &&
      !this.reader.pickFlag(e.clientX, e.clientY)
    ) {
      this.ui.pokeChrome();
      return;
    }
    try {
      this.canvas.setPointerCapture?.(e.pointerId);
    } catch {}
    const shut = this.ui.closePopovers();
    if (shut && !(this.reader.tool && e.pointerType === 'pen')) return;
    this.reader.tapOnly = shut;

    if (this.lens) {
      const l = this.lens;
      this.lens = null;
      this.reader.pointerDown({ pointerId: l.id, pointerType: 'touch', clientX: l.x, clientY: l.y, timeStamp: e.timeStamp });
    } else if (this.magnifier.enabled && e.pointerType === 'touch' && !this.reader.tool && !this.reader.pointers.size) {
      const m = this.magnifier;
      const on = m.holds(e.clientX, e.clientY);
      this.lens = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        t0: performance.now(),
        x: e.clientX,
        y: e.clientY,
        dx: on ? m.target.x - e.clientX : 0,
        dy: on ? m.target.y - e.clientY : -70,
      };
      m.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
      this.invalidate();
      return;
    }
    this.reader.pointerDown(e);
  }

  onPointerMove(e) {
    if (!this.reader.isOpen) return;
    if (e.pointerType === 'mouse' && !e.buttons) {
      const { near } = this.reader;
      clearTimeout(this.edgeT);
      if (e.clientY < (near ? 60 : 80) || e.clientY > this.height - (near ? 60 : 110)) {
        if (near && this.chromeHidden) this.edgeT = setTimeout(() => this.reader.isOpen && this.ui.pokeChrome(), 200);
        else this.ui.pokeChrome();
      }
    }
    if (this.magnifier.enabled) {
      if (this.lens && this.lens.id === e.pointerId) {
        this.magnifier.point(e.clientX + this.lens.dx, e.clientY + this.lens.dy);
        this.lens.x = e.clientX;
        this.lens.y = e.clientY;
        this.invalidate();
        return;
      }
      if (e.pointerType === 'mouse') {
        this.magnifier.point(e.clientX, e.clientY);
        this.invalidate();
      }
    }
    this.reader.pointerMove(e);
  }

  onPointerUp(e) {
    if (this.lens && this.lens.id === e.pointerId) {
      const l = this.lens;
      this.lens = null;
      if (e.type !== 'pointercancel' && performance.now() - l.t0 < this.tapMs && Math.hypot(e.clientX - l.x0, e.clientY - l.y0) < 10) {
        this.ui.toggleChrome();
      }
      return;
    }
    if (this.reader.isOpen) this.reader.pointerUp(e);
  }

  onWheel(e) {
    if (!this.reader.isOpen) return;
    e.preventDefault();
    this.reader.wheel(e);
  }

  onKey(e) {
    if (!this.reader.isOpen) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    // Let Gloss's own Escape handler work unless Folio owns an active overlay/tool/zoom/loupe
    if (e.key === 'Escape') {
      if (this.peek) {
        this.clearPeek();
        e.preventDefault();
        return;
      }
      if (this.magnifier.enabled) {
        this.toggleMagnifier();
        e.preventDefault();
        return;
      }
      if (this.reader.tool) {
        this.reader.setTool(this.reader.tool);
        e.preventDefault();
        return;
      }
      if (this.reader.picked) {
        this.reader.dropPicked();
        e.preventDefault();
        return;
      }
      if (this.reader.zoomed) {
        this.reader.home();
        e.preventDefault();
        return;
      }
      return;
    }
    // Keep 'm' free for Gloss's Scroll <-> Book mode toggle; use 'z' for Reading Glass Loupe
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      this.toggleMagnifier();
      e.preventDefault();
      return;
    }
    if (this.reader.key(e)) e.preventDefault();
  }

  // ------------------------------------------------------------------ animation loop
  frame(tms) {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame((t) => this.frame(t));
    if (document.hidden) return;
    const t = tms / 1000;
    const gap = t - this.lastT;
    const dt = Math.min(0.05, Math.max(0, gap)) * this.timeScale;
    this.lastT = t;
    if (this.lightOnly && gap < 1) this.strain += ((gap > 0.025 ? 1 : 0) - this.strain) * 0.08;
    this.lightOnly = false;
    if (this.strain > 0.5) this.lightRate = 15;
    this.clock += dt;

    let busy = false;
    if (this.reader.update(dt, this.clock)) busy = true;
    if (this.magnifier.enabled && this.magnifier.update(dt)) busy = true;
    const lightFps = this.lighting.update(dt);
    if (this.palette.update(dt, this.lighting.evening)) busy = true;
    if (this.lighting.candleLit && t - this.lightUiT > 0.5) {
      this.lightUiT = t;
      this.emitLight();
    }
    if (this.peek) this.placePeek();

    const cam = this.camera;
    const z = this.reader.isOpen ? this.reader.zoom : 1;
    const px = this.reader.isOpen ? this.reader.pan.x : 0;
    const py = this.reader.isOpen ? this.reader.pan.y : 0;
    if (cam.zoom !== z || cam.position.x !== this.cameraBase.x + px || cam.position.y !== this.cameraBase.y + py) {
      cam.zoom = z;
      cam.position.set(this.cameraBase.x + px, this.cameraBase.y + py, this.cameraBase.z);
      cam.updateProjectionMatrix();
      this.stage.stale = true;
      busy = true;
    }

    if (busy) this.dirty = Math.max(this.dirty, 2);
    if (lightFps && !busy && this.dirty === 0 && t - this.lastRenderT >= 1 / (lightFps + 1)) {
      this.dirty = 1;
      this.lightOnly = true;
    }
    if (this.dirty > 0) {
      this.lastRenderT = t;
      this.dirty--;
      this.draw();
    }
  }

  draw() {
    const cam = this.camera;
    this.lighting.beforeRender(this.renderer);
    this.lamps.update();
    this.reader.beforeRender(this.renderer, cam);
    this.palette.under(this.stage.uniforms);
    this.stage.render(this.renderer, cam);
    this.renderer.setClearColor(this.palette.bg, 1);
    this.renderer.render(this.scene, cam);
    this.renderer.setClearColor(0x000000, 0);
    if (this.magnifier.enabled && this.reader.isOpen) {
      this.magnifier.render(
        this.renderer,
        this.scene,
        cam,
        this.stage.uniforms.under.value,
        this.reader.model.group.position.z,
      );
    }
  }

  // ------------------------------------------------------------------ cleanup
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    clearTimeout(this.peekT);
    clearTimeout(this.edgeT);
    clearTimeout(this.turnSaveT);
    this.saveNow();

    const c = this.canvas;
    c.removeEventListener('webglcontextlost', this._onCtxLost);
    c.removeEventListener('webglcontextrestored', this._onCtxRestored);
    c.removeEventListener('contextmenu', this._onContextMenu);
    c.removeEventListener('pointerdown', this._onPointerDown);
    c.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('pagehide', this._onPageHide);

    if (this.reader?.isOpen) this.reader.finishClose(true);
    this.disposeOwnedTextures();
    this.stage?.dispose?.();
    this.shared?.edges?.dispose?.();
    this.renderer?.dispose?.();

    // Restore document.body styles cleanly so Gloss's Scroll mode & Library CSS variables are untouched!
    const bs = document.body.style;
    if (this._savedBody.bg) bs.setProperty('--bg', this._savedBody.bg);
    else bs.removeProperty('--bg');
    if (this._savedBody.fg) bs.setProperty('--fg', this._savedBody.fg);
    else bs.removeProperty('--fg');
    if (!this._savedBody.hadNight) delete document.body.dataset.night;
  }
}
