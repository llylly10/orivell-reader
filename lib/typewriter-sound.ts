"use client";

/**
 * Procedural mechanical typewriter audio engine built purely on Web Audio API.
 * Produces organic, non-fatiguing key strikes, spacebar clacks, backspace ratchets,
 * platen line-feed clicks, and classic brass carriage-return bell harmonics with
 * tiny per-stroke pitch/filter jitter so repeated typing never sounds robotic.
 */

let ctx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

function ensureAudio(): { ctx: AudioContext; noise: AudioBuffer } | null {
  if (typeof window === "undefined") return null;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  if (!noiseBuf) {
    const len = Math.floor(ctx.sampleRate * 0.25);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      // Slightly shaped white noise for crisp metallic/paper transients
      data[i] = (Math.random() * 2 - 1) * (0.75 + 0.25 * Math.random());
    }
    noiseBuf = buf;
  }
  return { ctx, noise: noiseBuf };
}

const jitter = (base: number, spread: number) => base * (1 + (Math.random() * 2 - 1) * spread);

/** Standard letter strike: typebar impact + rubber platen thud + paper snap. */
export function playKeyStrike(volume = 0.65, offsetSec = 0) {
  const a = ensureAudio();
  if (!a || volume <= 0.01) return;
  const { ctx: c, noise } = a;
  const t = c.currentTime + offsetSec;
  const v = Math.min(1, Math.max(0.05, volume)) * jitter(0.36, 0.14);

  // 1. Crisp metal hammer click (short bandpass burst)
  const clickSrc = c.createBufferSource();
  clickSrc.buffer = noise;
  const clickFilter = c.createBiquadFilter();
  clickFilter.type = "bandpass";
  clickFilter.frequency.setValueAtTime(jitter(2650, 0.16), t);
  clickFilter.Q.setValueAtTime(jitter(2.3, 0.15), t);
  const clickGain = c.createGain();
  clickGain.gain.setValueAtTime(0.0001, t);
  clickGain.gain.exponentialRampToValueAtTime(v * 0.95, t + 0.002);
  clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.016);
  clickSrc.connect(clickFilter).connect(clickGain).connect(c.destination);
  clickSrc.start(t, Math.random() * 0.12, 0.025);

  // 2. Platen rubber-and-chassis body thud
  const bodyOsc = c.createOscillator();
  bodyOsc.type = "triangle";
  bodyOsc.frequency.setValueAtTime(jitter(210, 0.12), t);
  bodyOsc.frequency.exponentialRampToValueAtTime(jitter(64, 0.1), t + 0.028);
  const bodyGain = c.createGain();
  bodyGain.gain.setValueAtTime(v * 0.55, t);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.034);
  bodyOsc.connect(bodyGain).connect(c.destination);
  bodyOsc.start(t);
  bodyOsc.stop(t + 0.038);

  // 3. Subtle ribbon/paper high snap
  const snapSrc = c.createBufferSource();
  snapSrc.buffer = noise;
  const snapFilter = c.createBiquadFilter();
  snapFilter.type = "highpass";
  snapFilter.frequency.setValueAtTime(jitter(4900, 0.1), t);
  const snapGain = c.createGain();
  snapGain.gain.setValueAtTime(v * 0.34, t + 0.001);
  snapGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.009);
  snapSrc.connect(snapFilter).connect(snapGain).connect(c.destination);
  snapSrc.start(t + 0.001, Math.random() * 0.12, 0.015);
}

/** Spacebar: broader, deeper mechanical clack without sharp hammer bite. */
export function playSpaceBar(volume = 0.65) {
  const a = ensureAudio();
  if (!a || volume <= 0.01) return;
  const { ctx: c, noise } = a;
  const t = c.currentTime;
  const v = Math.min(1, Math.max(0.05, volume)) * jitter(0.38, 0.1);

  const src = c.createBufferSource();
  src.buffer = noise;
  const flt = c.createBiquadFilter();
  flt.type = "bandpass";
  flt.frequency.setValueAtTime(jitter(980, 0.12), t);
  flt.Q.setValueAtTime(1.4, t);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v * 0.85, t + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
  src.connect(flt).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.1, 0.045);

  const osc = c.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(jitter(142, 0.08), t);
  osc.frequency.exponentialRampToValueAtTime(52, t + 0.038);
  const og = c.createGain();
  og.gain.setValueAtTime(v * 0.58, t);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.044);
  osc.connect(og).connect(c.destination);
  osc.start(t);
  osc.stop(t + 0.048);
}

/** Backspace: crisp escapement tick. */
export function playBackspace(volume = 0.65) {
  const a = ensureAudio();
  if (!a || volume <= 0.01) return;
  const { ctx: c, noise } = a;
  const t = c.currentTime;
  const v = Math.min(1, Math.max(0.05, volume)) * 0.25;

  const src = c.createBufferSource();
  src.buffer = noise;
  const flt = c.createBiquadFilter();
  flt.type = "bandpass";
  flt.frequency.setValueAtTime(jitter(3500, 0.1), t);
  flt.Q.setValueAtTime(3.2, t);
  const g = c.createGain();
  g.gain.setValueAtTime(v, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.011);
  src.connect(flt).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.12, 0.018);
}

/** Enter / Return lever: platen ratchet ticks + delicate brass carriage bell. */
export function playCarriageReturn(volume = 0.65) {
  const a = ensureAudio();
  if (!a || volume <= 0.01) return;
  const { ctx: c, noise } = a;
  const t = c.currentTime;
  const v = Math.min(1, Math.max(0.05, volume));

  // 1. Platen line-feed ratchet roll (3 tiny ticks)
  for (let i = 0; i < 3; i++) {
    const dt = i * 0.026;
    const src = c.createBufferSource();
    src.buffer = noise;
    const flt = c.createBiquadFilter();
    flt.type = "bandpass";
    flt.frequency.setValueAtTime(1750 + i * 240, t + dt);
    flt.Q.setValueAtTime(2.6, t + dt);
    const g = c.createGain();
    g.gain.setValueAtTime(v * 0.18, t + dt);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.014);
    src.connect(flt).connect(g).connect(c.destination);
    src.start(t + dt, Math.random() * 0.1, 0.02);
  }

  // 2. Classic typewriter brass bell (fundamental + metallic upper partials)
  const bellStart = t + 0.032;
  const partials: [number, number, number][] = [
    [1865, 0.13, 0.52],
    [3738, 0.055, 0.34],
    [5590, 0.022, 0.18],
  ];
  for (const [freq, amp, decay] of partials) {
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(jitter(freq, 0.006), bellStart);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, bellStart);
    g.gain.exponentialRampToValueAtTime(v * amp, bellStart + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, bellStart + decay);
    osc.connect(g).connect(c.destination);
    osc.start(bellStart);
    osc.stop(bellStart + decay + 0.02);
  }
}

/** Soft tactile toggle click for lamp switch / settings. */
export function playLeverClick(volume = 0.65) {
  const a = ensureAudio();
  if (!a || volume <= 0.01) return;
  const { ctx: c, noise } = a;
  const t = c.currentTime;
  const v = Math.min(1, Math.max(0.05, volume)) * 0.22;

  const src = c.createBufferSource();
  src.buffer = noise;
  const flt = c.createBiquadFilter();
  flt.type = "bandpass";
  flt.frequency.setValueAtTime(2100, t);
  flt.Q.setValueAtTime(3.0, t);
  const g = c.createGain();
  g.gain.setValueAtTime(v, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.009);
  src.connect(flt).connect(g).connect(c.destination);
  src.start(t, 0.02, 0.015);
}

/** Staggered soft strikes when a Chinese IME phrase commits (capped so it stays refined). */
export function playImeBurst(charCount: number, volume = 0.65) {
  const strikes = Math.max(1, Math.min(4, charCount));
  for (let i = 0; i < strikes; i++) {
    playKeyStrike(volume * (i === 0 ? 1 : 0.82), i * 0.032);
  }
}
