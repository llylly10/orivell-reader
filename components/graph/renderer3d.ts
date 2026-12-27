import { Color, ColorManagement } from "three";
import type { ProjectedNode } from "./camera3d";
import type { EdgeKind, GraphTheme, PositionedLink } from "./types";

export type RenderPoint = ProjectedNode & {
  opacity: number;
  nodeOpacity: number;
  blur: number;
  fillRgb: [number, number, number];
  borderRgb: [number, number, number];
  hasHalo: boolean;
  isLit: boolean;
  isConnected: boolean;
};

export type RenderSegment = {
  source: RenderPoint;
  target: RenderPoint;
  link: PositionedLink;
  active: boolean;
  backbone: boolean;
  filtered: boolean;
  rgb: [number, number, number];
  dashed: boolean;
};

const FOCUS_TOLERANCE = 0.14;
const MAX_BLUR = 3.6;

export function depthStyle(depth: number, focus: number, blurScale: number, light: boolean, important: boolean) {
  const distance = Math.max(1, depth);
  const defocus = Math.max(0, Math.abs(1 - focus / distance) - FOCUS_TOLERANCE);
  const blur = Math.min(MAX_BLUR, defocus * blurScale);
  const fog = Math.max(0, distance / Math.max(1, focus) - 1);
  const nearFade = Math.min(1, Math.max(0, (depth - 15) / 46));
  const opacity = nearFade * (important ? 1 : 0.2 + 0.8 * Math.exp(-fog * (light ? 1.45 : 1.75)));
  return { blur, opacity, nearFade };
}

const colorCache = new Map<string, [number, number, number]>();
export function hexToRgb(css: string): [number, number, number] {
  const cached = colorCache.get(css);
  if (cached) return cached;
  const arr = new Color().setStyle(css, ColorManagement.workingColorSpace).toArray() as [number, number, number];
  colorCache.set(css, arr);
  return arr;
}

const VERTEX_SHADER = `#version 300 es
layout(location=0) in vec4 startPoint;
layout(location=1) in vec4 endPoint;
layout(location=2) in vec4 fill;
layout(location=3) in vec4 border;
layout(location=4) in vec4 shape;
layout(location=5) in vec4 optics;
uniform vec2 viewport;
out vec2 local;
out vec4 color;
out vec4 stroke;
out vec4 params;
out vec2 effects;
void main() {
  vec2 uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 pixel;
  float inverseDepth;
  if (shape.x > 0.) {
    local = (uv * 2. - 1.) * (shape.x + shape.z + shape.y + 2. * optics.x + 2.5);
    pixel = startPoint.xy + local;
    inverseDepth = 1. / startPoint.z;
    effects = optics.xy;
  } else {
    vec2 delta = endPoint.xy - startPoint.xy;
    float len = max(length(delta), .001);
    vec2 normal = vec2(-delta.y, delta.x) / len;
    float t = mix(startPoint.w / len, 1. - endPoint.w / len, uv.x);
    local = vec2(t * len, (uv.y * 2. - 1.) * (shape.y + 5.));
    pixel = startPoint.xy + delta * t + normal * local.y;
    inverseDepth = mix(1. / startPoint.z, 1. / endPoint.z, t);
    effects = mix(optics.xy, optics.zw, t);
  }
  gl_Position = vec4(pixel / viewport * vec2(2., -2.) + vec2(-1., 1.), 1. - 2. * inverseDepth, 1.);
  color = fill;
  stroke = border;
  params = shape;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 local;
in vec4 color;
in vec4 stroke;
in vec4 params;
in vec2 effects;
out vec4 result;
uniform vec3 halo;
uniform vec3 ring;
uniform float aa;
uniform float focusDistance;
uniform float aperture;
float coverage(float d, float softness) {
  return 1. - smoothstep(-softness, softness, d);
}
void main() {
  float softness = aa + effects.x * 1.65;
  if (params.x > 0.) {
    float d = length(local) - params.x;
    float outer = coverage(d - params.y * .5, softness);
    float inner = coverage(d + params.y * .5, softness);
    vec3 rgb = mix(stroke.rgb, color.rgb, inner);
    float alpha = outer;
    if (params.z > 0.) {
      float edge = d - params.z;
      float line = coverage(abs(edge) - .55, softness) * params.w / max(1., softness);
      float glow = coverage(edge, softness) * stroke.a;
      float extra = (1. - outer) * (line + glow);
      rgb = (rgb * outer + extra * mix(halo, ring, line / max(.001, line + glow))) / max(.001, outer + extra);
      alpha += extra;
    }
    result = vec4(rgb, alpha * effects.y * color.a);
  } else {
    if (params.w > 0. && mod(local.x, 9.) > 4.) discard;
    float defocus = max(0., abs(1. - focusDistance * (1. - gl_FragCoord.z)) - ${FOCUS_TOLERANCE});
    softness = aa + min(${MAX_BLUR}, defocus * aperture) * 1.65;
    float width = params.y * .5;
    float alpha = coverage(abs(local.y) - width, softness) * min(1., (width + aa) / softness);
    result = vec4(color.rgb, alpha * color.a * effects.y);
  }
  if (result.a < .004) discard;
}`;

export type GraphRenderer3D = {
  isWebGL: boolean;
  setTheme(theme: GraphTheme): void;
  draw(
    width: number,
    height: number,
    points: RenderPoint[],
    edges: RenderSegment[],
    hasActive: boolean,
    focus: number,
    blurScale: number,
    haloOpacity?: number,
  ): void;
  dispose(): void;
};

/**
 * Instanced WebGL2 renderer with optical depth-of-field, atmospheric fog,
 * and luminous node halos (ported from felidae-knowledge-graph's graphRenderer.ts),
 * plus an automatic Canvas 2D fallback if WebGL2 is unavailable.
 */
export function createGraphRenderer3D(canvas: HTMLCanvasElement, initialTheme: GraphTheme): GraphRenderer3D {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: true });
  if (!gl) {
    return createCanvasFallbackRenderer(canvas, initialTheme);
  }

  const program = gl.createProgram()!;
  const compile = (type: number, src: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  compile(gl.VERTEX_SHADER, VERTEX_SHADER);
  compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return createCanvasFallbackRenderer(canvas, initialTheme);
  }

  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = 24;
  for (let i = 0; i < 6; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride * 4, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const uViewport = gl.getUniformLocation(program, "viewport");
  const uAa = gl.getUniformLocation(program, "aa");
  const uFocus = gl.getUniformLocation(program, "focusDistance");
  const uAperture = gl.getUniformLocation(program, "aperture");
  const uHalo = gl.getUniformLocation(program, "halo");
  const uRing = gl.getUniformLocation(program, "ring");

  const setTheme = (theme: GraphTheme) => {
    gl.useProgram(program);
    const haloRgb = theme === "light" ? hexToRgb("#2d2a25") : hexToRgb("#ffffff");
    const ringRgb = theme === "light" ? hexToRgb("#6e685d") : hexToRgb("#c8c6be");
    gl.uniform3fv(uHalo, haloRgb);
    gl.uniform3fv(uRing, ringRgb);
  };
  setTheme(initialTheme);

  let data = new Float32Array(0);
  let slowFrames = 0;
  let last = 0;
  let cap = 2;

  const submit = (offset: number) => {
    if (!offset) return;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, offset);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, offset / stride);
  };

  return {
    isWebGL: true,
    setTheme,
    draw(width, height, points, edges, hasActive, focus, blurScale, haloOpacity = 1) {
      const now = performance.now();
      const dt = now - last;
      last = now;
      if (dt < 100 && dt > 20) slowFrames++;
      else slowFrames = Math.max(0, slowFrames - 1);
      if (slowFrames > 6) cap = 1;

      const maxDpr = points.length + edges.length > 2500 ? Math.min(cap, 1.5) : cap;
      const ratio = Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(4_500_000 / Math.max(1, width * height)));
      const w = Math.max(1, Math.round(width * ratio));
      const h = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      gl.viewport(0, 0, w, h);
      gl.useProgram(program);
      gl.uniform2f(uViewport, width, height);
      gl.uniform1f(uAa, 0.7 / ratio);
      gl.uniform1f(uFocus, focus);
      gl.uniform1f(uAperture, blurScale * (cap === 1 ? 0.72 : 1));
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const needed = (points.length + edges.length) * stride;
      if (data.length < needed) {
        data = new Float32Array(Math.max(needed, 4096 * stride));
        gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      }

      const quality = cap === 1 ? 0.72 : 1;
      let offset = 0;

      // 1) Far-to-near disks first
      for (const p of points) {
        if (p.nodeOpacity <= 0.005) continue;
        const borderWidth = p.isLit ? 2.6 : p.node.k === "e" ? 2.2 : 1.5;
        const haloRadius = p.hasHalo || p.isLit ? 7.5 * p.scale : 0;
        const ringAlpha = (p.isLit ? 0.65 : 0.24) * haloOpacity;
        const glowAlpha = (p.isLit ? 0.14 : 0.05) * haloOpacity;

        data[offset] = p.x;
        data[offset + 1] = p.y;
        data[offset + 2] = p.depth;
        data[offset + 3] = 0;
        data[offset + 4] = 0;
        data[offset + 5] = 0;
        data[offset + 6] = 0;
        data[offset + 7] = 0;
        data[offset + 8] = p.fillRgb[0];
        data[offset + 9] = p.fillRgb[1];
        data[offset + 10] = p.fillRgb[2];
        data[offset + 11] = p.nodeOpacity;
        data[offset + 12] = p.borderRgb[0];
        data[offset + 13] = p.borderRgb[1];
        data[offset + 14] = p.borderRgb[2];
        data[offset + 15] = glowAlpha;
        data[offset + 16] = p.node.radius * p.scale;
        data[offset + 17] = borderWidth * p.scale;
        data[offset + 18] = haloRadius;
        data[offset + 19] = ringAlpha;
        data[offset + 20] = p.blur * quality;
        data[offset + 21] = 1;
        data[offset + 22] = 0;
        data[offset + 23] = 0;
        offset += stride;
      }
      submit(offset);

      // 2) Translucent segments (read depth, don't write depth)
      offset = 0;
      for (const seg of edges) {
        const a = seg.source;
        const b = seg.target;
        const start = (a.node.radius + 2.5) * a.scale;
        const end = (b.node.radius + 2.5) * b.scale;
        if (Math.hypot(a.x - b.x, a.y - b.y) <= start + end) continue;
        const alpha = seg.filtered ? 0.06 : seg.active ? 0.92 : hasActive ? 0.07 : seg.backbone ? 0.56 : 0.34;
        const widthPx = seg.active ? 1.85 : seg.backbone ? 1.35 : 0.95;

        data[offset] = a.x;
        data[offset + 1] = a.y;
        data[offset + 2] = a.depth;
        data[offset + 3] = start;
        data[offset + 4] = b.x;
        data[offset + 5] = b.y;
        data[offset + 6] = b.depth;
        data[offset + 7] = end;
        data[offset + 8] = seg.rgb[0];
        data[offset + 9] = seg.rgb[1];
        data[offset + 10] = seg.rgb[2];
        data[offset + 11] = alpha;
        data[offset + 12] = 0;
        data[offset + 13] = 0;
        data[offset + 14] = 0;
        data[offset + 15] = 0;
        data[offset + 16] = 0;
        data[offset + 17] = widthPx;
        data[offset + 18] = 0;
        data[offset + 19] = seg.dashed ? 1 : 0;
        data[offset + 20] = a.blur * quality;
        data[offset + 21] = a.opacity;
        data[offset + 22] = b.blur * quality;
        data[offset + 23] = b.opacity;
        offset += stride;
      }
      gl.depthMask(false);
      submit(offset);
      gl.depthMask(true);
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}

function createCanvasFallbackRenderer(canvas: HTMLCanvasElement, initialTheme: GraphTheme): GraphRenderer3D {
  let theme = initialTheme;
  return {
    isWebGL: false,
    setTheme(t) {
      theme = t;
    },
    draw(width, height, points, edges, hasActive) {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(width * dpr);
      const h = Math.round(height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      for (const seg of edges) {
        const alpha = seg.filtered ? 0.06 : seg.active ? 0.9 : hasActive ? 0.08 : 0.35;
        ctx.strokeStyle = `rgba(${Math.round(seg.rgb[0] * 255)},${Math.round(seg.rgb[1] * 255)},${Math.round(seg.rgb[2] * 255)},${alpha * ((seg.source.opacity + seg.target.opacity) / 2)})`;
        ctx.lineWidth = seg.active ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(seg.source.x, seg.source.y);
        ctx.lineTo(seg.target.x, seg.target.y);
        ctx.stroke();
      }
      for (const p of points) {
        const r = Math.max(1.5, p.node.radius * p.scale);
        ctx.globalAlpha = p.nodeOpacity;
        if (p.hasHalo || p.isLit) {
          ctx.strokeStyle = theme === "light" ? "rgba(40,36,30,0.22)" : "rgba(255,255,255,0.28)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r + 5 * p.scale, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = `rgb(${Math.round(p.fillRgb[0] * 255)},${Math.round(p.fillRgb[1] * 255)},${Math.round(p.fillRgb[2] * 255)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
    dispose() {},
  };
}

export const EDGE_COLORS: Record<GraphTheme, Record<EdgeKind | "active", [number, number, number]>> = {
  dark: {
    quote: hexToRgb("#e0785f"),
    entity: hexToRgb("#7c9c72"),
    cooccur: hexToRgb("#869bb8"),
    author: hexToRgb("#8c8678"),
    active: hexToRgb("#f5f3ed"),
  },
  light: {
    quote: hexToRgb("#b8533b"),
    entity: hexToRgb("#5d7a51"),
    cooccur: hexToRgb("#4e6a8c"),
    author: hexToRgb("#877f72"),
    active: hexToRgb("#1d1b18"),
  },
};
