// Gloss Article -> Folio PDF.js document adapter.
// Supplies crisp high-DPI canvas pages + exact PDF.js-compatible getTextContent()
// line coordinates so Folio's genuine 3D Reader, Words selection, and line-snapping
// InkLayer work natively over Gloss articles!

export const TONE_V = 1;

/** 2D affine matrix multiplication (PDF.js Util.transform drop-in for text.js). */
export const Util = {
  transform(m1, m2) {
    return [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
  },
};

/** Active Gloss document provider registered by FolioHost. */
let activeProvider = null;
export function setGlossDocProvider(provider) {
  activeProvider = provider;
}

class GlossPdfPage {
  constructor(provider, pageNum) {
    this.provider = provider;
    this.pageNum = pageNum;
  }
  getViewport({ scale = 1 } = {}) {
    const w = (this.provider.pageW || 900) * scale;
    const h = (this.provider.pageH || 1280) * scale;
    // PDF.js standard top-down viewport transform: [scale, 0, 0, -scale, 0, h]
    return {
      width: w,
      height: h,
      transform: [scale, 0, 0, -scale, 0, h],
    };
  }
  async getTextContent() {
    const p = this.provider.getPageData(this.pageNum);
    const H = this.provider.pageH || 1280;
    const styles = {
      f_serif: { fontFamily: 'serif', ascent: 0.85, descent: -0.2, vertical: false },
      f_sans: { fontFamily: 'sans-serif', ascent: 0.85, descent: -0.2, vertical: false },
    };
    if (!p || !p.lines) return { items: [], styles };
    const items = [];
    for (const line of p.lines) {
      if (!line.text || line.blockId?.startsWith('__')) continue;
      // Convert top-down canvas coordinates into PDF user-space (y up from bottom)
      const fontSize = Math.max(12, Math.round(line.h * 0.64));
      const pdfY = H - (line.y + line.h * 0.76);
      items.push({
        str: line.text,
        dir: 'ltr',
        width: line.w,
        height: fontSize,
        transform: [fontSize, 0, 0, fontSize, line.x, pdfY],
        fontName: 'f_serif',
        hasEOL: true,
      });
    }
    return { items, styles };
  }
  cleanup() {}
}

class GlossPdfDoc {
  constructor(provider) {
    this.provider = provider;
    this.numPages = Math.max(1, provider.numPages || 1);
  }
  async getPage(n) {
    return new GlossPdfPage(this.provider, n);
  }
  async getOutline() {
    return this.provider.getOutline ? this.provider.getOutline() : [];
  }
  destroy() {}
}

export async function openBookPdf() {
  if (!activeProvider) throw new Error('Gloss document provider not ready');
  return new GlossPdfDoc(activeProvider);
}

export async function openPdf() {
  return openBookPdf();
}

export async function readOutline(doc) {
  if (!doc || !doc.getOutline) return [];
  try {
    return (await doc.getOutline()) || [];
  } catch {
    return [];
  }
}

export async function renderPageToCanvas(doc, n, width, height) {
  if (doc && doc.provider && doc.provider.renderCanvas) {
    return doc.provider.renderCanvas(n, width, height);
  }
  const c = document.createElement('canvas');
  c.width = Math.max(1, width);
  c.height = Math.max(1, height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.85) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

// Gloss pages are freshly typeset on pure white — no scanner margin/yellowing detection needed.
export function marginTone() {
  return null;
}
export function toneOf() {
  return '#ffffff';
}
export function innerMargin() {
  return 0.12;
}
export function innerOf() {
  return 0.12;
}

// Lightweight serial render queue matching Folio's `renderQueue` API.
class RenderQueue {
  constructor() {
    this.jobs = [];
    this.lanes = 1;
    this.running = new Map();
  }
  push(job) {
    const existing = this.jobs.find((j) => j.key === job.key);
    if (existing) {
      existing.priority = Math.min(existing.priority, job.priority);
      return existing.promise;
    }
    for (const j of this.running.values()) if (j.key === job.key) return j.promise;
    job.promise = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
    });
    this.jobs.push(job);
    this.pump();
    return job.promise;
  }
  cancelWhere(pred) {
    this.jobs = this.jobs.filter((j) => {
      if (pred(j)) {
        j.reject(new Error('cancelled'));
        return false;
      }
      return true;
    });
  }
  pump() {
    if (this.running.size >= 1 || !this.jobs.length) return;
    this.jobs.sort((a, b) => a.priority - b.priority);
    const job = this.jobs.shift();
    this.running.set(0, job);
    Promise.resolve()
      .then(() => job.run(0))
      .then(
        (res) => {
          this.running.delete(0);
          job.resolve(res);
          this.pump();
        },
        (err) => {
          this.running.delete(0);
          job.reject(err);
          this.pump();
        },
      );
  }
}

export const renderQueue = new RenderQueue();
