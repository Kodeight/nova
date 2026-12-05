import React, { useCallback, useEffect, useRef, useState } from 'react';

const PAD = 20;
const BEND = 0.58;
const FRINGE = 0.22;

const VERT = `
attribute vec2 pos;
varying vec2 vUv;
void main() {
  vUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D tex;
uniform vec2 res;
uniform vec2 c;
uniform vec2 b;
uniform float r;
uniform float bend;
uniform float fringe;
uniform float dark;
uniform float blurPx;
uniform float dpr;
uniform float press;
varying vec2 vUv;

float sdf(vec2 p) {
  vec2 q = abs(p - c) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec4 read(vec2 p) {
  return texture2D(tex, clamp(p / res, 0.0, 1.0));
}

void main() {
  vec2 p = vUv * res;
  float k = max(1.0, dpr);
  float d = sdf(p);

  float ds = sdf(p - vec2(0.0, 6.0 * k));
  float sh = (1.0 - smoothstep(-6.0 * k, 18.0 * k, ds)) * mix(0.11, 0.26, dark);
  vec4 col = vec4(0.0, 0.0, 0.0, d > 0.0 ? sh : 0.0);

  if (d < 1.0) {
    float e = max(1.0, 1.4 * k);
    vec2 n = normalize(vec2(
      sdf(p + vec2(e, 0.0)) - sdf(p - vec2(e, 0.0)),
      sdf(p + vec2(0.0, e)) - sdf(p - vec2(0.0, e))
    ) + 1e-5);

    float bevel = min(b.y, max(12.0 * k, b.y * 0.48));
    float t = clamp(-d / bevel, 0.0, 1.0);
    float edge = pow(1.0 - t, 2.35);

    vec2 mag = c + (p - c) / 1.065;
    vec2 off = n * edge * bevel * 0.92 * bend;
    vec2 q = mag + off;

    vec4 c0 = read(q);
    vec4 c1 = read(q + vec2(blurPx, 0.0));
    vec4 c2 = read(q - vec2(blurPx, 0.0));
    vec4 c3 = read(q + vec2(0.0, blurPx));
    vec4 c4 = read(q - vec2(0.0, blurPx));
    vec4 mid = (c0 * 2.0 + c1 + c2 + c3 + c4) / 6.0;

    vec4 g = vec4(
      read(q + off * fringe).r,
      mid.g,
      read(q - off * fringe).b,
      1.0
    );

    vec2 L = normalize(vec2(-0.55, -0.85));
    float rim = smoothstep(0.0, 1.4 * k, -d) * (1.0 - smoothstep(1.4 * k, 3.8 * k, -d));
    float lit = max(dot(n, L), 0.0);
    float far = max(dot(n, -L), 0.0);

    float bodyLift = mix(0.055, 0.032, dark) + press * 0.03;
    float light = rim * (0.18 + 0.72 * lit) + rim * far * 0.18 + edge * mix(0.045, 0.065, dark);

    g.rgb = mix(g.rgb, vec3(1.0), bodyLift);
    g.rgb += vec3(light);
    g.rgb = clamp(g.rgb, 0.0, 1.0);

    float a = 1.0 - smoothstep(-0.65, 0.65, d);
    col = mix(col, vec4(g.rgb, 1.0), a);
  }

  gl_FragColor = col;
}`;

function compileProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const createShader = (type: number, src: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const vs = createShader(gl.VERTEX_SHADER, VERT);
  const fs = createShader(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function paintDottedBackdropTexture(
  pg: HTMLCanvasElement,
  rect: DOMRect,
  dpr: number,
  isLight: boolean
) {
  const ctx = pg.getContext('2d');
  if (!ctx) return;

  const w = pg.width;
  const h = pg.height;
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const originX = rect.left - PAD;
  const originY = rect.top - PAD;

  ctx.clearRect(0, 0, w, h);

  // Layer 1: Dots-only canvas painted with viewport-aligned cyan/teal/turquoise/indigo/blue gradients
  const dotCanvas = document.createElement('canvas');
  dotCanvas.width = w;
  dotCanvas.height = h;
  const dctx = dotCanvas.getContext('2d');
  if (!dctx) return;

  dctx.save();
  dctx.scale(dpr, dpr);
  dctx.translate(-originX, -originY);

  const drawLobe = (
    cxRatio: number,
    cyRatio: number,
    rxRatio: number,
    ryRatio: number,
    inner: string,
    mid: string
  ) => {
    const cx = vw * cxRatio;
    const cy = vh * cyRatio;
    const r = Math.max(vw * rxRatio, vh * ryRatio);
    const grad = dctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, inner);
    grad.addColorStop(0.5, mid);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    dctx.fillStyle = grad;
    dctx.fillRect(originX - 4, originY - 4, w / dpr + 8, h / dpr + 8);
  };

  if (isLight) {
    drawLobe(0.24, 0.28, 0.46, 0.42, 'rgba(8, 145, 178, 0.82)', 'rgba(13, 148, 136, 0.36)');
    drawLobe(0.76, 0.32, 0.44, 0.44, 'rgba(37, 99, 235, 0.84)', 'rgba(67, 56, 202, 0.32)');
    drawLobe(0.48, 0.78, 0.48, 0.40, 'rgba(15, 118, 110, 0.78)', 'rgba(37, 99, 235, 0.28)');
    drawLobe(0.68, 0.70, 0.42, 0.40, 'rgba(20, 184, 166, 0.78)', 'rgba(6, 182, 212, 0.30)');
    drawLobe(0.28, 0.68, 0.40, 0.38, 'rgba(37, 99, 235, 0.76)', 'rgba(79, 70, 229, 0.28)');
    drawLobe(0.52, 0.20, 0.38, 0.36, 'rgba(6, 182, 212, 0.72)', 'rgba(13, 148, 136, 0.26)');
  } else {
    drawLobe(0.24, 0.28, 0.46, 0.42, 'rgba(6, 182, 212, 0.92)', 'rgba(13, 148, 136, 0.45)');
    drawLobe(0.76, 0.32, 0.44, 0.44, 'rgba(37, 99, 235, 0.94)', 'rgba(79, 70, 229, 0.42)');
    drawLobe(0.48, 0.78, 0.48, 0.40, 'rgba(15, 118, 110, 0.88)', 'rgba(59, 130, 246, 0.35)');
    drawLobe(0.68, 0.70, 0.42, 0.40, 'rgba(45, 212, 191, 0.86)', 'rgba(6, 182, 212, 0.36)');
    drawLobe(0.28, 0.68, 0.40, 0.38, 'rgba(59, 130, 246, 0.88)', 'rgba(79, 70, 229, 0.38)');
    drawLobe(0.52, 0.20, 0.38, 0.36, 'rgba(34, 211, 238, 0.78)', 'rgba(13, 148, 136, 0.32)');
  }
  dctx.restore();

  // Mask with exact staggered 12x12 hexagonal dot pattern aligned to viewport coordinates
  dctx.save();
  dctx.globalCompositeOperation = 'destination-in';
  dctx.scale(dpr, dpr);
  const startX = Math.floor(originX / 12) * 12;
  const startY = Math.floor(originY / 12) * 12;
  const endX = originX + w / dpr + 12;
  const endY = originY + h / dpr + 12;

  dctx.fillStyle = 'rgba(0, 0, 0, 0.92)';
  dctx.beginPath();
  for (let gy = startY; gy <= endY; gy += 12) {
    for (let gx = startX; gx <= endX; gx += 12) {
      const lx1 = gx + 3 - originX;
      const ly1 = gy + 3 - originY;
      dctx.moveTo(lx1 + 1.35, ly1);
      dctx.arc(lx1, ly1, 1.35, 0, Math.PI * 2);

      const lx2 = gx + 9 - originX;
      const ly2 = gy + 9 - originY;
      dctx.moveTo(lx2 + 1.35, ly2);
      dctx.arc(lx2, ly2, 1.35, 0, Math.PI * 2);
    }
  }
  dctx.fill();
  dctx.restore();

  // Base background + dots + subtle center vignette
  ctx.fillStyle = isLight ? '#eef4fb' : '#04070d';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(dotCanvas, 0, 0);

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = isLight ? 'rgba(238, 244, 251, 0.36)' : 'rgba(4, 7, 13, 0.28)';
  ctx.fillRect(0, 0, w / dpr, h / dpr);
  ctx.restore();
}

interface LiquidGlassButtonProps {
  onClick: () => void;
  disabled?: boolean;
  isLight?: boolean;
  children: React.ReactNode;
  className?: string;
}

export const LiquidGlassButton: React.FC<LiquidGlassButtonProps> = ({
  onClick,
  disabled = false,
  isLight = false,
  children,
  className = '',
}) => {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const cvRef = useRef<HTMLCanvasElement | null>(null);
  const pgRef = useRef<HTMLCanvasElement | null>(null);
  const glRef = useRef<{
    g: WebGLRenderingContext;
    prog: WebGLProgram;
    tex: WebGLTexture;
    locs: Record<string, WebGLUniformLocation | null>;
  } | null>(null);

  const [webglReady, setWebglReady] = useState(true);
  const [size, setSize] = useState({ w: 184, h: 46 });

  const springRef = useRef({
    scale: 1,
    vScale: 0,
    tScale: 1,
    press: 0,
    vPress: 0,
    tPress: 0,
  });
  const rafRef = useRef(0);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lightRef = useRef(isLight);
  lightRef.current = isLight;

  const drawFrame = useCallback(() => {
    const G = glRef.current;
    const c = cvRef.current;
    if (!G || !c) return;

    const { g, prog, locs } = G;
    const { w, h } = sizeRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const totalW = w + PAD * 2;
    const totalH = h + PAD * 2;
    const k = c.width / Math.max(1, totalW);
    const s = springRef.current;

    const bx = (w / 2) * s.scale;
    const by = (h / 2) * s.scale;
    const radius = Math.min(14, bx, by);

    g.viewport(0, 0, c.width, c.height);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT);
    g.useProgram(prog);
    g.uniform1i(locs.tex, 0);
    g.uniform2f(locs.res, c.width, c.height);
    g.uniform2f(locs.c, (totalW / 2) * k, (totalH / 2) * k);
    g.uniform2f(locs.b, bx * k, by * k);
    g.uniform1f(locs.r, radius * k);
    g.uniform1f(locs.bend, BEND);
    g.uniform1f(locs.fringe, FRINGE);
    g.uniform1f(locs.dark, lightRef.current ? 0 : 1);
    g.uniform1f(locs.blurPx, 1.35 * dpr);
    g.uniform1f(locs.dpr, dpr);
    g.uniform1f(locs.press, s.press);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  }, []);

  const syncBackdropAndDraw = useCallback(() => {
    const btn = btnRef.current;
    const c = cvRef.current;
    const G = glRef.current;
    if (!btn || !c || !G) return;

    const rect = btn.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width));
    const h = Math.max(44, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round((w + PAD * 2) * dpr);
    const ch = Math.round((h + PAD * 2) * dpr);

    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const pg = pgRef.current ?? (pgRef.current = document.createElement('canvas'));
    pg.width = cw;
    pg.height = ch;

    paintDottedBackdropTexture(pg, rect, dpr, lightRef.current);

    const { g, tex } = G;
    g.bindTexture(g.TEXTURE_2D, tex);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, pg);
    drawFrame();
  }, [drawFrame]);

  const startSpring = useCallback(() => {
    const still =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    if (still) {
      const s = springRef.current;
      s.scale = s.tScale;
      s.press = s.tPress;
      s.vScale = 0;
      s.vPress = 0;
      drawFrame();
      return;
    }

    if (rafRef.current) return;
    let prev = 0;
    const tick = (t: number) => {
      const dt = prev ? Math.min(2.5, Math.max(0, (t - prev) / 16.67)) : 1;
      prev = t;
      const s = springRef.current;
      const k = 0.24;
      const d = Math.pow(0.66, dt);

      s.vScale = (s.vScale + (s.tScale - s.scale) * k * dt) * d;
      s.scale += s.vScale * dt;

      s.vPress = (s.vPress + (s.tPress - s.press) * k * dt) * d;
      s.press += s.vPress * dt;

      drawFrame();

      const moving =
        Math.abs(s.tScale - s.scale) > 0.0015 ||
        Math.abs(s.vScale) > 0.0015 ||
        Math.abs(s.tPress - s.press) > 0.004 ||
        Math.abs(s.vPress) > 0.004;

      if (moving) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        s.scale = s.tScale;
        s.press = s.tPress;
        s.vScale = 0;
        s.vPress = 0;
        drawFrame();
        rafRef.current = 0;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [drawFrame]);

  useEffect(() => {
    const c = cvRef.current;
    if (!c) return;
    const g = c.getContext('webgl', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
    });
    if (!g) {
      setWebglReady(false);
      return;
    }
    const prog = compileProgram(g);
    if (!prog) {
      setWebglReady(false);
      return;
    }

    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
    const posLoc = g.getAttribLocation(prog, 'pos');
    g.enableVertexAttribArray(posLoc);
    g.vertexAttribPointer(posLoc, 2, g.FLOAT, false, 0, 0);

    const tex = g.createTexture();
    if (!tex) {
      setWebglReady(false);
      return;
    }
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);

    const locs: Record<string, WebGLUniformLocation | null> = {};
    for (const name of ['tex', 'res', 'c', 'b', 'r', 'bend', 'fringe', 'dark', 'blurPx', 'dpr', 'press']) {
      locs[name] = g.getUniformLocation(prog, name);
    }

    glRef.current = { g, prog, tex, locs };
    syncBackdropAndDraw();

    return () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      glRef.current = null;
    };
  }, [syncBackdropAndDraw]);

  useEffect(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const updateSize = () => {
      const rect = btn.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width));
      const h = Math.max(44, Math.round(rect.height));
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      syncBackdropAndDraw();
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(btn);
    window.addEventListener('resize', updateSize, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, [syncBackdropAndDraw]);

  useEffect(() => {
    syncBackdropAndDraw();
  }, [isLight, size.w, size.h, children, syncBackdropAndDraw]);

  const fallbackClass = !webglReady
    ? 'liquid-glass-subtle'
    : 'bg-transparent border-0';

  return (
    <button
      ref={btnRef}
      type="button"
      onClick={onClick}
      disabled={disabled}
      onPointerEnter={() => {
        if (disabled) return;
        springRef.current.tScale = 1.018;
        startSpring();
      }}
      onPointerLeave={() => {
        springRef.current.tScale = 1;
        springRef.current.tPress = 0;
        startSpring();
      }}
      onPointerDown={() => {
        if (disabled) return;
        springRef.current.tScale = 0.96;
        springRef.current.tPress = 1;
        startSpring();
      }}
      onPointerUp={() => {
        springRef.current.tScale = 1.01;
        springRef.current.tPress = 0;
        startSpring();
      }}
      onPointerCancel={() => {
        springRef.current.tScale = 1;
        springRef.current.tPress = 0;
        startSpring();
      }}
      className={`relative inline-flex items-center justify-center min-h-[44px] px-6 rounded-[14px] text-sm font-medium select-none cursor-pointer disabled:opacity-60 disabled:pointer-events-none nova-focus-ring transition-opacity ${fallbackClass} ${
        isLight ? 'text-slate-950' : 'text-white'
      } ${className}`}
      style={{ touchAction: 'manipulation' }}
    >
      {webglReady && (
        <canvas
          ref={cvRef}
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{
            left: -PAD,
            top: -PAD,
            width: size.w + PAD * 2,
            height: size.h + PAD * 2,
          }}
        />
      )}
      <span className="relative z-10 whitespace-nowrap">{children}</span>
    </button>
  );
};
