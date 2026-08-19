/* ================================================================
   Vection Labs — main.js
   Three WebGL scenes + scroll choreography. No libraries.
   Every canvas pauses when offscreen.
   ================================================================ */
"use strict";

const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const DPR = Math.min(window.devicePixelRatio || 1, 1.75);

/* ---------------------------------------------------------------
   Tiny WebGL helper
   --------------------------------------------------------------- */
function makeGL(canvas) {
  const gl = canvas.getContext("webgl", { antialias: false, alpha: true, powerPreference: "low-power" });
  if (!gl) return null;

  // fwidth() lives behind an extension in WebGL1; degrade to a constant
  // line width if the driver doesn't expose it
  // NOTE: no screen-space derivatives anywhere. fwidth/dFdx are evaluated per
  // 2x2 pixel quad, so on a noise field they return near-random finite
  // differences that shimmer frame to frame and quantise into blocks. Every
  // shader here carries its own analytic gradient instead.
  const header = "";

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }
  function program(vsSrc, fsSrc) {
    const p = gl.createProgram();
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, header + fsSrc);
    if (!vs || !fs) return null;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }
  function resize() {
    const w = Math.floor(canvas.clientWidth * DPR);
    const h = Math.floor(canvas.clientHeight * DPR);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }
  return { gl, program, resize };
}

const QUAD_VS = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

// Hash + noise shared by the hero and CTA scenes.
//
// The hash must not be separable. `fract(p.x * p.y)` looks fine in isolation
// but correlates every cell that shares a row or a column of the integer
// lattice, which reads as hard axis-aligned rectangles cutting through the
// field. This is the Hoskins hash12: three mixed channels, no such structure.
//
// noised() returns vec3(value, d/dx, d/dy) — the exact gradient of the value
// noise for the same four hashes the value itself already costs.
const NOISE_GLSL = `
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

vec3 noised(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u  = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  float k1 = b - a, k2 = c - a, k3 = a - b - c + d;
  return vec3(a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
              du.x * (k1 + k3 * u.y),
              du.y * (k2 + k3 * u.x));
}

// fbm that carries its exact gradient. Each octave transforms the sample
// point by M = 2.03 * R, so its gradient contribution has to come back
// through M-transpose — accumulated in \`m\`.
vec3 fbmd(vec2 p) {
  const mat2 RM  = mat2(0.87,  0.48, -0.48, 0.87);
  const mat2 RMT = mat2(0.87, -0.48,  0.48, 0.87);
  float v = 0.0, a = 0.5;
  vec2 d = vec2(0.0);
  mat2 m = mat2(1.0);
  for (int i = 0; i < 4; i++) {
    vec3 n = noised(p);
    v += a * n.x;
    d += a * (m * n.yz);
    p = RM * p * 2.03;
    m = m * (RMT * 2.03);
    a *= 0.5;
  }
  return vec3(v, d);
}`;

function fullscreenScene(canvasId, fsSrc) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = makeGL(canvas);
  if (!ctx) { canvas.style.display = "none"; return; }
  const { gl, program, resize } = ctx;
  const prog = program(QUAD_VS, fsSrc);
  if (!prog) return;

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(prog);

  const u_time = gl.getUniformLocation(prog, "u_time");
  const u_res = gl.getUniformLocation(prog, "u_res");
  const u_mouse = gl.getUniformLocation(prog, "u_mouse");

  let visible = false, raf = 0;
  const t0 = performance.now();
  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };

  window.addEventListener("pointermove", (e) => {
    mouse.tx = e.clientX / window.innerWidth;
    mouse.ty = 1 - e.clientY / window.innerHeight;
  }, { passive: true });

  function frame() {
    resize();
    mouse.x += (mouse.tx - mouse.x) * 0.04;
    mouse.y += (mouse.ty - mouse.y) * 0.04;
    gl.uniform1f(u_time, (performance.now() - t0) / 1000);
    gl.uniform2f(u_res, canvas.width, canvas.height);
    gl.uniform2f(u_mouse, mouse.x, mouse.y);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (visible && !REDUCED) raf = requestAnimationFrame(frame);
  }

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (visible) raf = requestAnimationFrame(frame);
  }, { rootMargin: "80px" }).observe(canvas);

  frame();
}

/* ---------------------------------------------------------------
   Shader 1 — HERO: "Cartography"
   Animated topographic isolines: the contour half of the logo,
   alive. Three parallax strata, a slow light sweep grazing the
   ridges, and glowing summits where the field peaks.
   --------------------------------------------------------------- */
fullscreenScene("shader-hero", `
precision highp float;
uniform float u_time;
uniform vec2 u_res;
uniform vec2 u_mouse;
${NOISE_GLSL}

// Terrain height field — two scales so ridges have both mass and detail.
// Returns vec3(height, gradient), chain rule applied for the input scaling.
vec3 terrainD(vec2 p, float t) {
  vec3 a = fbmd(p * 1.25 + vec2(t * 0.045, -t * 0.022));
  vec3 b = fbmd(p * 2.90 - vec2(t * 0.030, t * 0.038));
  return vec3(a.x + 0.34 * b.x, a.yz * 1.25 + b.yz * (0.34 * 2.90));
}

// One stratum of isolines.
//   q    sampling coordinate
//   jac  d(q)/d(screen p), so the gradient can be brought back to screen space
//   px   world units per pixel
// Returns .x crisp core, .y soft halo, .z height, .w gradient magnitude.
// Line width comes from the ANALYTIC gradient, so it never shimmers, and the
// layer fades out on its own where the isolines crowd below a pixel.
vec4 stratum(vec2 q, float t, float levels, float jac, float px, out vec2 grad) {
  vec3 T = terrainD(q, t);
  grad = T.yz * jac;
  float w = max(length(grad) * levels * px, 1e-5);   // change in level per pixel
  float d = abs(fract(T.x * levels) - 0.5) / w;
  float core = 1.0 - smoothstep(0.0, 2.0, d);
  float halo = (1.0 - smoothstep(0.0, 7.0, d)) * 0.5;
  float crowd = 1.0 - smoothstep(0.22, 0.75, w);
  return vec4(core * crowd, halo * crowd, T.x, length(grad));
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  float minRes = min(u_res.x, u_res.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res.xy) / minRes;
  float px = 1.0 / minRes;
  float t = u_time;
  vec2 m = (u_mouse - 0.5);

  vec3 deep  = vec3(0.020, 0.045, 0.026);
  vec3 green = vec3(0.137, 0.804, 0.416);
  vec3 mint  = vec3(0.725, 0.957, 0.812);

  vec3 col = deep * (0.82 + 0.35 * uv.y);

  // two light bars drifting in opposite directions — where they cross,
  // the ridges flare
  float sweep  = exp(-pow((p.x - sin(t * 0.09) * 1.3) * 1.0, 2.0));
  float sweep2 = exp(-pow((p.y - sin(t * 0.13 + 2.0) * 0.7) * 1.5, 2.0));
  float light = sweep * 0.8 + sweep2 * 0.45 + sweep * sweep2 * 0.9;

  vec2 gA, gB, gC;

  // --- stratum A: far, dense, faint (drifts least) -----------------------
  vec4 lA = stratum(p * 1.7 + m * 0.05, t * 0.7, 7.0, 1.7, px, gA);
  col += green * (lA.x * 0.030 + lA.y * 0.022) * (0.6 + light);

  // --- stratum B: mid, the layer you actually read -----------------------
  vec4 lB = stratum(p * 1.05 + m * 0.13, t, 9.0, 1.05, px, gB);
  col += green * lB.y * (0.030 + 0.055 * light);
  col += green * lB.x * (0.075 + 0.150 * light);
  col += mint  * lB.x * lB.x * light * 0.10;

  // --- stratum C: near, sparse, brightest --------------------------------
  vec4 lC = stratum(p * 0.62 + vec2(4.1, 2.7) + m * 0.24, t * 1.25, 4.0, 0.62, px, gC);
  col += mint * (lC.x * (0.045 + 0.10 * light) + lC.y * 0.022);

  // relief shading straight off the analytic gradient of the mid field
  vec3 nrm = normalize(vec3(-gB.x, -gB.y, 2.6));
  float lam = max(dot(nrm, normalize(vec3(-0.55, 0.5, 0.62))), 0.0);
  col += green * pow(lam, 2.2) * 0.045 * (0.5 + light);
  col += mint * pow(lam, 9.0) * 0.032 * light;     // specular glint on ridges

  // summits bloom
  col += mint * smoothstep(0.76, 1.04, lB.z) * (0.035 + 0.075 * light);

  // valleys sink toward black so the terrain reads as elevation
  col *= 0.66 + 0.5 * smoothstep(0.16, 0.86, lB.z);

  // atmosphere + pointer bloom + vignette
  col += green * 0.035 * (1.0 - smoothstep(0.0, 1.0, length(p - m * 0.9)));
  col *= 1.0 - 0.68 * smoothstep(0.25, 1.2, length(p));

  gl_FragColor = vec4(col, 1.0);
}`);

/* ---------------------------------------------------------------
   Shader 2 — SIGNAL: GPU particle lattice (unchanged, user favourite)
   --------------------------------------------------------------- */
(function particleScene() {
  const canvas = document.getElementById("shader-signal");
  if (!canvas) return;
  const ctx = makeGL(canvas);
  if (!ctx) { canvas.style.display = "none"; return; }
  const { gl, program, resize } = ctx;

  const VS = `
attribute vec2 a_uv;
uniform float u_time;
uniform vec2 u_res;
uniform vec2 u_mouse;
varying float v_glow;
varying float v_mix;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 grid = a_uv * 2.0 - 1.0;
  float t = u_time;

  float w = 0.0;
  w += sin(a_uv.x * 9.0  + t * 0.9) * 0.35;
  w += sin(a_uv.x * 21.0 - t * 0.6 + a_uv.y * 4.0) * 0.12;
  w += sin(a_uv.y * 13.0 + t * 0.75) * 0.22;
  w += (hash(a_uv * 40.0) - 0.5) * 0.05;

  vec2 m = vec2(u_mouse.x * 2.0 - 1.0, u_mouse.y * 2.0 - 1.0);
  float d = distance(vec2(grid.x, grid.y * 0.6), vec2(m.x, m.y * 0.6));
  float ripple = sin(d * 18.0 - t * 3.2) * exp(-d * 3.2) * 0.5;
  w += ripple;

  vec2 pos = vec2(grid.x, grid.y * 0.62 + w * 0.16);
  gl_Position = vec4(pos, 0.0, 1.0);

  float amp = clamp(w * 0.5 + 0.5, 0.0, 1.0);
  v_glow = amp;
  v_mix = smoothstep(-0.4, 0.9, ripple * 4.0);
  gl_PointSize = (1.0 + amp * 2.4 + v_mix * 2.0) * ${DPR.toFixed(2)};
}`;

  const FS = `
precision mediump float;
varying float v_glow;
varying float v_mix;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.05, length(c));
  vec3 green = vec3(0.216, 0.686, 0.400);
  vec3 mint  = vec3(0.760, 0.980, 0.840);
  vec3 hot   = vec3(0.900, 1.000, 0.940);
  vec3 col = mix(green, mint, v_glow);
  col = mix(col, hot, v_mix * 0.75);
  gl_FragColor = vec4(col, a * (0.16 + v_glow * 0.5));
}`;

  const prog = program(VS, FS);
  if (!prog) return;

  const COLS = 160, ROWS = 56;
  const pts = new Float32Array(COLS * ROWS * 2);
  let k = 0;
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) { pts[k++] = i / (COLS - 1); pts[k++] = j / (ROWS - 1); }

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a_uv");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(prog);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

  const u_time = gl.getUniformLocation(prog, "u_time");
  const u_res = gl.getUniformLocation(prog, "u_res");
  const u_mouse = gl.getUniformLocation(prog, "u_mouse");

  let visible = false, raf = 0;
  const t0 = performance.now();
  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };

  canvas.parentElement.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.tx = (e.clientX - r.left) / r.width;
    mouse.ty = 1 - (e.clientY - r.top) / r.height;
  }, { passive: true });

  function frame() {
    resize();
    mouse.x += (mouse.tx - mouse.x) * 0.06;
    mouse.y += (mouse.ty - mouse.y) * 0.06;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u_time, (performance.now() - t0) / 1000);
    gl.uniform2f(u_res, canvas.width, canvas.height);
    gl.uniform2f(u_mouse, mouse.x, mouse.y);
    gl.drawArrays(gl.POINTS, 0, COLS * ROWS);
    if (visible && !REDUCED) raf = requestAnimationFrame(frame);
  }

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (visible) raf = requestAnimationFrame(frame);
  }, { rootMargin: "80px" }).observe(canvas);

  frame();
})();

/* ---------------------------------------------------------------
   Shader 3 — CTA: "Drift"
   Particles advected through a noise flow field, each drawn as a
   fading trail. The whole path is integrated inside the vertex
   shader, so there is no simulation state to keep.
   --------------------------------------------------------------- */
(function flowScene() {
  const canvas = document.getElementById("shader-cta");
  if (!canvas) return;
  const ctx = makeGL(canvas);
  if (!ctx) { canvas.style.display = "none"; return; }
  const { gl, program, resize } = ctx;

  const TRAIL = 12;    // segments per particle
  const LIFE = 26.0;   // lifetime, in integration steps
  const COUNT = 440;

  const VS = `
attribute vec2 a_seed;
attribute float a_k;
uniform float u_time;
uniform vec2 u_res;
uniform vec2 u_mouse;
varying float v_a;
varying float v_head;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

vec2 flowAt(vec2 p, float t, vec2 m) {
  float ang = noise(p * 0.75 + vec2(t * 0.035, 0.0)) * 6.28318;
  vec2 v = vec2(cos(ang), sin(ang));
  vec2 toM = p - m;
  float dM = length(toM);
  v += (toM / max(dM, 1e-3)) * 0.35 * exp(-dM * 1.6);   // pointer pushes the field
  return v;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  float seedHash = hash(a_seed * 31.7 + 5.3);
  float age = mod(u_time * 5.5 + seedHash * ${LIFE.toFixed(1)}, ${LIFE.toFixed(1)});

  // steps this vertex is behind the head. Negative means the tail is not
  // that long yet — CLAMP it rather than pushing the vertex outside clip
  // space: a discarded endpoint whose partner is on screen still gets
  // clipped-and-drawn, which paints a hard straight streak to the edge.
  float raw = age - a_k;
  float n = max(raw, 0.0);

  vec2 p = vec2((a_seed.x * 2.0 - 1.0) * aspect, a_seed.y * 2.0 - 1.0);
  vec2 m = vec2((u_mouse.x * 2.0 - 1.0) * aspect, u_mouse.y * 2.0 - 1.0);

  // integrate the whole steps...
  float whole = floor(n);
  for (int k = 0; k < 26; k++) {
    if (float(k) >= whole) break;
    p += flowAt(p, u_time, m) * 0.028;
  }
  // ...then the partial one. Without this the step count is an integer that
  // ticks over ~5 times a second, so every particle teleports a full step at
  // a time instead of drifting — it reads as stutter, not slowness.
  p += flowAt(p, u_time, m) * 0.028 * (n - whole);

  gl_Position = vec4(p.x / aspect, p.y, 0.0, 1.0);

  float birth = smoothstep(0.0, 3.0, raw);   // 0 for unborn tail vertices
  float death = 1.0 - smoothstep(${(LIFE - 6.0).toFixed(1)}, ${LIFE.toFixed(1)}, age);
  float along = 1.0 - a_k / ${TRAIL.toFixed(1)};
  v_a = birth * death * along * along;
  v_head = along;
}`;

  const FS = `
precision mediump float;
varying float v_a;
varying float v_head;
void main() {
  vec3 green = vec3(0.137, 0.804, 0.416);
  vec3 mint  = vec3(0.800, 0.985, 0.880);
  vec3 col = mix(green, mint, pow(v_head, 3.0));
  gl_FragColor = vec4(col, v_a * 0.5);
}`;

  const prog = program(VS, FS);
  if (!prog) return;

  // one LINES pair per trail segment
  const verts = COUNT * TRAIL * 2;
  const seeds = new Float32Array(verts * 2);
  const ks = new Float32Array(verts);
  let v = 0;
  for (let i = 0; i < COUNT; i++) {
    const sx = (i * 0.7548776662) % 1;              // low-discrepancy scatter
    const sy = (i * 0.5698402909) % 1;
    for (let s = 0; s < TRAIL; s++) {
      for (const kk of [s, s + 1]) {
        seeds[v * 2] = sx; seeds[v * 2 + 1] = sy;
        ks[v] = kk; v++;
      }
    }
  }

  const bSeed = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bSeed);
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  const lSeed = gl.getAttribLocation(prog, "a_seed");
  gl.enableVertexAttribArray(lSeed);
  gl.vertexAttribPointer(lSeed, 2, gl.FLOAT, false, 0, 0);

  const bK = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bK);
  gl.bufferData(gl.ARRAY_BUFFER, ks, gl.STATIC_DRAW);
  const lK = gl.getAttribLocation(prog, "a_k");
  gl.enableVertexAttribArray(lK);
  gl.vertexAttribPointer(lK, 1, gl.FLOAT, false, 0, 0);

  gl.useProgram(prog);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

  const u_time = gl.getUniformLocation(prog, "u_time");
  const u_res = gl.getUniformLocation(prog, "u_res");
  const u_mouse = gl.getUniformLocation(prog, "u_mouse");

  let visible = false, raf = 0;
  const t0 = performance.now();
  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };

  canvas.parentElement.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.tx = (e.clientX - r.left) / r.width;
    mouse.ty = 1 - (e.clientY - r.top) / r.height;
  }, { passive: true });

  function frame() {
    resize();
    mouse.x += (mouse.tx - mouse.x) * 0.05;
    mouse.y += (mouse.ty - mouse.y) * 0.05;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(u_time, (performance.now() - t0) / 1000);
    gl.uniform2f(u_res, canvas.width, canvas.height);
    gl.uniform2f(u_mouse, mouse.x, mouse.y);
    gl.drawArrays(gl.LINES, 0, verts);
    if (visible && !REDUCED) raf = requestAnimationFrame(frame);
  }

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (visible) raf = requestAnimationFrame(frame);
  }, { rootMargin: "80px" }).observe(canvas);

  frame();
})();

/* ---------------------------------------------------------------
   Nav — capsule contraction + sliding active pill (scroll-spy)
   --------------------------------------------------------------- */
const nav = document.getElementById("nav");
const navPill = document.querySelector(".nav-pill");
const navLinks = Array.from(document.querySelectorAll(".nav-links a"));
const progress = document.querySelector(".scroll-progress span");
const heroInner = document.getElementById("hero-inner");
let lastY = 0;

function moveNavPill(link) {
  if (!navPill) return;
  if (!link) { navPill.style.opacity = "0"; return; }
  navPill.style.opacity = "1";
  navPill.style.width = `${link.offsetWidth}px`;
  navPill.style.transform = `translate(${link.offsetLeft}px, -50%)`;
}

function onScroll() {
  const y = window.scrollY;
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (progress) progress.style.transform = `scaleX(${max > 0 ? y / max : 0})`;

  nav.classList.toggle("scrolled", y > 40);
  if (y > lastY && y > 300) nav.classList.add("hidden");
  else nav.classList.remove("hidden");
  lastY = y;

  // hero drifts up and dissolves as you leave it — cinematic depth
  if (heroInner && y < window.innerHeight * 1.2) {
    heroInner.style.transform = `translateY(${y * 0.16}px)`;
    heroInner.style.opacity = `${Math.max(0, 1 - y / (window.innerHeight * 0.75))}`;
  }
}
window.addEventListener("scroll", onScroll, { passive: true });
window.addEventListener("resize", () => moveNavPill(document.querySelector(".nav-links a.active")));
onScroll();

// scroll-spy: whichever section owns the upper third of the viewport wins
const spySections = navLinks
  .map((a) => document.getElementById(a.dataset.spy))
  .filter(Boolean);

if (spySections.length) {
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((e) => { e.target.dataset.visible = e.isIntersecting ? "1" : "0"; });
    const active = spySections.find((s) => s.dataset.visible === "1");
    navLinks.forEach((a) => a.classList.toggle("active", !!active && a.dataset.spy === active.id));
    moveNavPill(active ? navLinks.find((a) => a.dataset.spy === active.id) : null);
  }, { rootMargin: "-15% 0px -60% 0px" });
  spySections.forEach((s) => spy.observe(s));
}

/* ---------------------------------------------------------------
   Reveals
   --------------------------------------------------------------- */
// masked lines are translated outside the viewport, so observe the MASK
const io = new IntersectionObserver((entries) => {
  for (const e of entries)
    if (e.isIntersecting) {
      const target = e.target.classList.contains("line-mask")
        ? e.target.querySelector("[data-reveal-line]") : e.target;
      target.classList.add("in");
      io.unobserve(e.target);
    }
}, { threshold: 0.15, rootMargin: "0px 0px -4% 0px" });
document.querySelectorAll("[data-reveal], [data-creed]").forEach((el) => io.observe(el));
document.querySelectorAll(".line-mask").forEach((el) => io.observe(el));

// counters
const fmt = (n) => n.toLocaleString("en-US");
function runCounter(el) {
  const target = parseFloat(el.dataset.count);
  const suffix = el.dataset.suffix || "";
  if (REDUCED) { el.textContent = fmt(target) + suffix; return; }
  const dur = 1600, t0 = performance.now();
  requestAnimationFrame(function tick(now) {
    const p = Math.min((now - t0) / dur, 1);
    el.textContent = fmt(Math.round(target * (1 - Math.pow(1 - p, 4)))) + suffix;
    if (p < 1) requestAnimationFrame(tick);
  });
}
const ioCount = new IntersectionObserver((entries) => {
  for (const e of entries)
    if (e.isIntersecting) { runCounter(e.target); ioCount.unobserve(e.target); }
}, { threshold: 0.6 });
// The real figure is in the HTML so crawlers and no-JS visitors read a number
// rather than a zero. Blank it to 0 only here, where the animation is certain
// to run, and never for reduced-motion where runCounter writes it straight back.
document.querySelectorAll("[data-count]").forEach((el) => {
  if (!REDUCED) el.textContent = "0" + (el.dataset.suffix || "");
  ioCount.observe(el);
});

/* ---------------------------------------------------------------
   Registry accordion
   --------------------------------------------------------------- */
document.querySelectorAll(".reg").forEach((reg) => {
  const head = reg.querySelector(".reg-head");
  head.addEventListener("click", () => {
    const open = reg.dataset.open === "true";
    document.querySelectorAll(".reg").forEach((other) => {
      other.dataset.open = "false";
      other.querySelector(".reg-head").setAttribute("aria-expanded", "false");
    });
    if (!open) {
      reg.dataset.open = "true";
      head.setAttribute("aria-expanded", "true");
    }
  });
});

/* ---------------------------------------------------------------
   Pointer micro-interactions (desktop only)
   --------------------------------------------------------------- */
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

if (finePointer && !REDUCED) {
  // magnetic buttons
  document.querySelectorAll(".magnetic").forEach((btn) => {
    btn.addEventListener("pointermove", (e) => {
      const r = btn.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      btn.style.transform = `translate(${dx * 0.18}px, ${dy * 0.22}px)`;
    });
    btn.addEventListener("pointerleave", () => { btn.style.transform = ""; });
  });

  // target-lock cursor: four brackets that fly out and frame the control
  const cursor = document.querySelector(".cursor");
  const corners = {
    tl: cursor.querySelector(".tl"), tr: cursor.querySelector(".tr"),
    bl: cursor.querySelector(".bl"), br: cursor.querySelector(".br"),
  };
  const dot = cursor.querySelector(".cur-dot");
  const mousePos = { x: -100, y: -100 };
  let lockEl = null;
  const box = { x: -100, y: -100, w: 20, h: 20 };

  window.addEventListener("pointermove", (e) => {
    mousePos.x = e.clientX; mousePos.y = e.clientY;
    lockEl = e.target.closest("a, button");
    cursor.classList.toggle("is-lock", !!lockEl);
  }, { passive: true });
  window.addEventListener("scroll", () => {
    if (lockEl && !lockEl.matches(":hover")) { lockEl = null; cursor.classList.remove("is-lock"); }
  }, { passive: true });

  (function cursorLoop() {
    let tx, ty, tw, th;
    if (lockEl) {
      const r = lockEl.getBoundingClientRect(), pad = 7;
      tx = r.left - pad; ty = r.top - pad; tw = r.width + pad * 2; th = r.height + pad * 2;
    } else {
      tx = mousePos.x - 10; ty = mousePos.y - 10; tw = 20; th = 20;
    }
    const k = lockEl ? 0.22 : 0.4;
    box.x += (tx - box.x) * k; box.y += (ty - box.y) * k;
    box.w += (tw - box.w) * k; box.h += (th - box.h) * k;
    const s = 9;
    corners.tl.style.transform = `translate(${box.x}px, ${box.y}px)`;
    corners.tr.style.transform = `translate(${box.x + box.w - s}px, ${box.y}px)`;
    corners.bl.style.transform = `translate(${box.x}px, ${box.y + box.h - s}px)`;
    corners.br.style.transform = `translate(${box.x + box.w - s}px, ${box.y + box.h - s}px)`;
    dot.style.transform = `translate(${mousePos.x - 1.5}px, ${mousePos.y - 1.5}px)`;
    requestAnimationFrame(cursorLoop);
  })();
}

/* ---------------------------------------------------------------
   Copy button
   --------------------------------------------------------------- */
const copyBtn = document.getElementById("copy-btn");
if (copyBtn) {
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById("code-sample").innerText);
      copyBtn.textContent = "Copied ✓";
      copyBtn.classList.add("copied");
      setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("copied"); }, 1800);
    } catch { copyBtn.textContent = "Select & copy"; }
  });
}


/* -----------------------------------------------------------------
   INTRO
   The mark absorbs the wordmark, then hands off to the real nav logo.
   Three things this has to get right, none of them the animation:
     - it must never trap the page. Every exit path clears the lock,
       including the font timeout and the failure path.
     - it must not replay on every reload within a session.
     - the flight target is MEASURED, not hardcoded, so it lands on the
       nav logo at any viewport width.
   ----------------------------------------------------------------- */
(function intro() {
  const el = document.getElementById("intro");
  if (!el) return;

  const finish = () => {
    el.classList.add("is-done");
    document.body.classList.remove("intro-lock");
  };

  if (REDUCED || sessionStorage.getItem("vl-intro") === "seen") {
    finish();
    return;
  }

  const left  = document.getElementById("introLeft");
  const right = document.getElementById("introRight");
  const mark  = document.getElementById("introMark");
  if (!left || !right || !mark) { finish(); return; }

  // per-letter spans so the entrance can stagger
  const letters = (node, word, base) => {
    node.innerHTML = "";
    [...word].forEach((c, i) => {
      const s = document.createElement("span");
      s.className = "ch";
      s.textContent = c;
      s.style.transitionDelay = (base + i * 0.025) + "s";
      node.appendChild(s);
    });
  };
  letters(left, "Vection", 0);
  letters(right, "Labs", 0.075);

  document.body.classList.add("intro-lock");

  const at = (ms, fn) => setTimeout(fn, ms);
  // Hard stop: whatever happens above, the page is usable by 4s.
  const bail = at(4000, finish);

  const run = () => {
    at(60,   () => el.classList.add("is-mark"));
    at(300,  () => el.classList.add("is-type"));
    at(1150, () => { el.classList.add("is-eat"); el.classList.add("is-pulse"); });
    at(1620, () => {
      // measure where the real nav logo sits and fly there
      const target = document.querySelector(".nav-logo .logo-img");
      const a = mark.getBoundingClientRect();
      if (target) {
        const b = target.getBoundingClientRect();
        const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
        const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
        el.classList.add("is-fly");
        mark.style.transform = "translate(" + dx + "px," + dy + "px) scale(" + (b.width / a.width) + ")";
      } else {
        el.classList.add("is-fly");
        mark.style.transform = "scale(0.4)";
      }
      mark.style.opacity = "0";
      el.classList.add("is-open");
    });
    at(2450, () => {
      clearTimeout(bail);
      finish();
      sessionStorage.setItem("vl-intro", "seen");
      window.dispatchEvent(new Event("scroll"));   // let the reveal system re-evaluate
    });
  };

  // Starting before the display face loads makes the words reflow mid-animation.
  if (document.fonts && document.fonts.ready) {
    Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 900))]).then(run);
  } else {
    run();
  }
})();


/* ---------------------------------------------------------------
   Marquee
   The track scrolls to -50% and wraps, which needs the content twice.
   Duplicating it in the HTML put the whole model list in the source
   twice over; cloning it here keeps the markup saying each thing once.
   --------------------------------------------------------------- */
(function marquee() {
  const track = document.getElementById("marqueeTrack");
  if (!track) return;
  const first = track.firstElementChild;
  if (first && track.children.length === 1) {
    const clone = first.cloneNode(true);
    clone.setAttribute("aria-hidden", "true");
    track.appendChild(clone);
  }
})();
