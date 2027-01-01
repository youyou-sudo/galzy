import {
	createInitialFreezeState,
	DEFAULT_PAGE_FREEZE_CONFIG,
	isEditableElement,
	type PageFreezeConfig,
	type PageFreezeState,
} from "./page-freeze-state";

export interface PageFreezeController {
	freeze: (initialTimeSec?: number) => void;
	thaw: () => void;
	getState: () => Readonly<PageFreezeState>;
	dispose: () => void;
}

declare global {
	interface Window {
		__galzyPageFreeze?: Omit<PageFreezeController, "dispose">;
	}
}

// ── 数学与噪声工具（直接移植自 innei.in） ──────────────────────────────────────
const clamp = (v: number, lo: number, hi: number): number =>
	Math.max(lo, Math.min(hi, v));

const smoothstep = (a: number, b: number, x: number): number => {
	const t = clamp((x - a) / (b - a), 0, 1);
	return t * t * (3 - 2 * t);
};

const mulberry32 = (seed: number): (() => number) => {
	let s = seed | 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
	};
};

const hash1 = (x: number): number => {
	const v = 43758.5453 * Math.sin(127.1 * x + 311.7);
	return v - Math.floor(v);
};

const noise1 = (x: number): number => {
	const i = Math.floor(x);
	const f = x - i;
	const u = f * f * (3 - 2 * f);
	return hash1(i) * (1 - u) + hash1(i + 1) * u;
};

const hash2 = (x: number, y: number): number => {
	const v = 43758.5453 * Math.sin(127.1 * x + 311.7 * y);
	return v - Math.floor(v);
};

const noise2 = (x: number, y: number): number => {
	const ix = Math.floor(x);
	const iy = Math.floor(y);
	const fx = x - ix;
	const fy = y - iy;
	const ux = fx * fx * (3 - 2 * fx);
	const uy = fy * fy * (3 - 2 * fy);
	return (
		(hash2(ix, iy) * (1 - ux) + hash2(ix + 1, iy) * ux) * (1 - uy) +
		(hash2(ix, iy + 1) * (1 - ux) + hash2(ix + 1, iy + 1) * ux) * uy
	);
};

// ── GLSL 着色器（直接移植自 innei.in 的冬季结霜引擎） ───────────────────────────
const FULLSCREEN_VS = `#version 300 es
in vec2 p;
out vec2 vUv;
void main() {
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const COMMON_HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uDpr;
uniform float uDark;
uniform float uTime;
uniform vec3 uPaperRgb;
uniform vec3 uLightColor;
uniform vec2 uLightSrc;

float centerVeil(vec2 css) {
  vec2 q = (css - uRes * 0.5) / vec2(max(uRes.x * 0.32, 420.0), uRes.y * 0.48);
  return 1.0 - smoothstep(0.55, 1.2, length(q));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(hash12(i), hash12(i + vec2(1, 0)), f.x),
    mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x),
    f.y
  );
}
`;

const ICE_FIELD_HEADER = `
uniform sampler2D uFern;
uniform sampler2D uFernT;
uniform sampler2D uNeedle;
uniform float uT;
uniform float uHoar;
uniform vec2 uDev;
uniform vec4 uThaw;

float hoarAmt(vec2 css, float lump) {
  float d = min(min(css.x, uRes.x - css.x), min(css.y, uRes.y - css.y));
  float e = smoothstep(430., 10., d);
  return uHoar * (0.6 + 0.4 * e) * (0.5 + 1.0 * lump) * (1. - 0.55 * centerVeil(css));
}

float thawKeep(vec2 css) {
  if (uThaw.y < 0.5) return 1.;
  float d = length(css - uRes * 0.5) + (vnoise(css / 38.) - 0.5) * 80.;
  return smoothstep(uThaw.x - 50., uThaw.x + 25., d);
}

float iceAt(ivec2 ip, vec4 sim) {
  ip = clamp(ip, ivec2(0), ivec2(uDev) - 1);
  vec2 fa = vec2(texelFetch(uFern, ip, 0).r, texelFetch(uFernT, ip, 0).r);
  vec4 nd = texelFetch(uNeedle, ip, 0);
  float age = uT - fa.g;
  float fern = fa.r * smoothstep(0., 0.3, age) * (0.6 + 0.4 * smoothstep(0., 10., age));
  fern *= 1. - smoothstep(fa.r * 0.55, fa.r * 0.55 + 0.45, sim.r);
  vec2 css = (vec2(ip) + 0.5) / uDpr;
  float reveal = max(sim.a * 0.8, hoarAmt(css, nd.a) * (1. - sim.r));
  float grow = clamp((reveal - nd.g * 0.85) / 0.2, 0., 1.);
  float needle = nd.r * step(nd.b + 0.001, grow) * (0.12 + 0.38 * sim.a + 0.08 * reveal);
  return max(fern, needle) * (1. - 0.55 * centerVeil(css));
}
`;

// 分离高斯模糊（aB）
const BLUR_FS = `
uniform sampler2D uSrc;
uniform vec2 uTRes;
uniform vec2 uDir;
uniform float uSigma;
void main() {
  vec2 st = gl_FragCoord.xy / uTRes;
  vec4 acc = vec4(0.);
  float ws = 0.;
  for (int i = -8; i <= 8; i++) {
    float fi = float(i), wt = exp(-fi * fi / (2. * uSigma * uSigma));
    acc += texture(uSrc, st + uDir * fi) * wt;
    ws += wt;
  }
  o = acc / ws;
}
`;

// 60° 六角冰针纹理预烘焙（aC）
const NEEDLE_FS = `
uniform vec2 uTRes;
float best, bThr, bAlong;

void seg(vec2 p, vec2 a, vec2 dir, float len, float wid, float thr, float a0, float as_) {
  vec2 q = p - a;
  float t = dot(q, dir);
  if (t < -0.5 || t > len) return;
  float d = abs(dot(q, vec2(-dir.y, dir.x)));
  float hw = wid * 0.5 * (1. - 0.8 * clamp(t / len, 0., 1.));
  float c = clamp((hw - d) * uDpr + 0.5, 0., 1.) * min(1., hw * 2. * uDpr);
  if (c > best) {
    best = c;
    bThr = thr;
    bAlong = a0 + as_ * clamp(t / len, 0., 1.);
  }
}

void layer(vec2 p, float cell, float wid, float seed) {
  vec2 ci = floor(p / cell);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 c = ci + vec2(i, j);
    for (int k = 0; k < 2; k++) {
      vec3 h = hash32(c * 1.37 + seed + float(k) * 19.1);
      vec3 g = hash32(c * 2.11 + seed * 1.7 + float(k) * 7.3 + 5.);
      vec2 a = (c + h.xy) * cell;
      float base = vnoise(c * cell / 90. + seed) * 6.2832;
      float ang = base + floor(h.z * 6.) * 1.0472 + (g.x - 0.5) * 0.5;
      vec2 dir = vec2(cos(ang), sin(ang));
      float len = cell * (0.35 + 0.65 * g.y);
      seg(p, a, dir, len, wid, g.z, 0., 0.7);
      vec2 b = a + dir * len * 0.45;
      float bl = len * 0.42;
      seg(p, b, vec2(cos(ang + 1.0472), sin(ang + 1.0472)), bl, wid * 0.75, g.z, 0.35, 0.65);
      seg(p, b, vec2(cos(ang - 1.0472), sin(ang - 1.0472)), bl, wid * 0.75, g.z, 0.35, 0.65);
    }
  }
}

void main() {
  vec2 st = gl_FragCoord.xy / uTRes;
  vec2 p = st * uRes;
  best = 0.; bThr = 1.; bAlong = 0.;
  layer(p, 8., 0.7, 1.);
  layer(p, 4.5, 0.5, 7.);
  o = vec4(best, bThr, bAlong, vnoise(p / 70.) * 0.6 + vnoise(p / 23.) * 0.4);
}
`;

// 哈气、擦霜、湿润与再冻结模拟（aD）
const SIM_FS = `
uniform sampler2D uPrev;
uniform float uDt;
uniform float uRefreeze;
uniform vec4 uBreath;
uniform vec4 uFog;
uniform vec4 uCap[16];
uniform vec4 uCapP[16];
uniform int uCapN;

float capsule(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float hh = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0., 1.);
  return length(pa - ba * hh);
}

void main() {
  vec2 st = gl_FragCoord.xy / uRes;
  vec2 p = gl_FragCoord.xy;
  vec4 s = texture(uPrev, st);
  float m = s.r, w = s.g, fog = s.b, f = s.a;
  vec2 px = 1. / uRes;
  float drive = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (i == 0 && j == 0) continue;
    vec4 n = texture(uPrev, st + vec2(i, j) * px);
    drive = max(drive, max(1. - n.r, n.a));
  }
  float hz = hash12(floor(gl_FragCoord.xy) + 3.);
  float lump = vnoise(p / 7.);
  float rate = uRefreeze * 0.75 * (0.06 + 1.7 * hz * hz) * (0.35 + 1.3 * lump) * smoothstep(0.24, 0.04, w);
  if (m > 0.02) f = min(1., f + uDt * rate * smoothstep(0.4, 0.95, drive));
  w = max(0., w - uDt * (0.035 + 0.6 * f * w));
  fog *= exp(-uDt / 1.15);
  if (uBreath.w > 0.) {
    vec2 d = p - uBreath.xy;
    float r = length(d);
    float R = uBreath.z * (1. + 0.22 * (vnoise(p * 0.035 + 3.1) - 0.5));
    float inside = smoothstep(R + 4., R - 10., r);
    m = min(1., m + uDt * 2.6 * inside);
    f = max(0., f - uDt * 3.5 * inside);
    float bottom = smoothstep(-0.3, 1.0, d.y / max(R, 1.));
    float ring = exp(-pow((r - R + 4.) / 4.5, 2.));
    float target = 0.4 + 0.1 * bottom + ring * (0.18 + 0.32 * bottom);
    w = mix(w, target, inside * min(1., uDt * 4.));
  }
  if (uFog.w > 0.) {
    vec2 d = p - uFog.xy;
    float g = exp(-dot(d, d) / (uFog.z * uFog.z)) * (0.7 + 0.6 * vnoise(p / 18.));
    fog = max(fog, uFog.w * g);
  }
  for (int i = 0; i < 16; i++) {
    if (i >= uCapN) break;
    vec4 cp = uCapP[i];
    float d = capsule(p, uCap[i].xy, uCap[i].zw);
    float rr = cp.x * (1. + 0.18 * (vnoise(p * 0.2) - 0.5));
    float mk = smoothstep(rr, rr * 0.5, d) * cp.y;
    m = max(m, mk);
    f *= 1. - mk;
    float edge = exp(-pow((d - rr * 0.8) / (rr * 0.22 + 0.8), 2.)) * cp.y;
    w = max(w, max(mk * cp.z, min(0.95, edge * cp.z * 1.4)));
  }
  o = vec4(m, w, fog, f);
}
`;

// 冰霜薄雾密度图（aE）
const HAZE_FS = `${ICE_FIELD_HEADER}
uniform sampler2D uSim;
uniform vec2 uTRes;
void main() {
  vec2 st = gl_FragCoord.xy / uTRes;
  vec2 css = st * uRes;
  vec4 sim = texture(uSim, st);
  ivec2 c = ivec2(st * uDev);
  float a =
    iceAt(c + ivec2(-1, -1), sim) +
    iceAt(c + ivec2(1, -1), sim) +
    iceAt(c + ivec2(-1, 1), sim) +
    iceAt(c + ivec2(1, 1), sim);
  a *= 0.25;
  float lump = texelFetch(uNeedle, clamp(c, ivec2(0), ivec2(uDev) - 1), 0).a;
  float film = max(hoarAmt(css, lump) * (1. - sim.r), sim.a * 0.5);
  float keep = thawKeep(css);
  o = vec4(a * keep, a, film * keep, 1.);
}
`;

// 蕨类霜花线段实例化光栅化（aF + aG）
const FERN_VS = `#version 300 es
in vec2 p;
layout(location = 1) in vec4 aSeg;
layout(location = 2) in vec4 aProf;
uniform vec2 uDev;
uniform float uScale;
out vec2 vUv;
flat out vec4 vSeg;
flat out vec4 vProf;
void main() {
  vec2 a = aSeg.xy * uScale, b = aSeg.zw * uScale, wd = aProf.xy * uScale;
  float pad = max(wd.x, wd.y) * 0.5 + 1.5;
  vec2 d = b - a;
  float l = length(d);
  vec2 dir = l > 1e-6 ? d / l : vec2(1., 0.);
  vec2 q = mix(a, b, p.x * 0.5 + 0.5) + (dir * p.x + vec2(-dir.y, dir.x) * p.y) * pad;
  vSeg = vec4(a, b);
  vProf = vec4(wd, aProf.zw);
  vUv = q / uDev;
  gl_Position = vec4(q / uDev * 2. - 1., 0., 1.);
}
`;

const FERN_FS = `
flat in vec4 vSeg;
flat in vec4 vProf;
uniform float uPass;
void main() {
  vec2 a = vSeg.xy, d = vSeg.zw - a, q = gl_FragCoord.xy - a;
  float l2 = dot(d, d);
  float u = clamp(dot(q, d) / (l2 > 0. ? l2 : 1e-6), 0., 1.);
  float dist = length(q - u * d);
  float hw = mix(vProf.x, vProf.y, u) * 0.5;
  float c = hw >= 0.5 ? hw + 0.5 - dist : (1. - dist) * hw * 2.;
  if (c <= 0.) discard;
  c = min(c, 1.) * (0.72 + 0.28 * max(0., 1. - dist / (hw + 0.5)));
  float t = mix(vProf.z, vProf.w, u);
  o = vec4(uPass < 0.5 ? c : t, 0., 0., 1.);
  gl_FragDepth = clamp(t, 0., 9999.) / 10000.;
}
`;

// 主合成着色器（移植自 innei.in 的 aH，适配全浏览器透明叠加 + 底层 backdrop-filter）
const COMPOSITE_FS = `${ICE_FIELD_HEADER}
uniform sampler2D uSim;
uniform sampler2D uHaze;
uniform vec2 uPtr;
uniform float uCast;
uniform float uMix;
uniform float uWarm;
uniform float uWet;
uniform vec4 uExit;
uniform vec4 uDrop[12];
uniform vec4 uDropB[12];
uniform int uDropN;

float thawTime(float d) {
  float x = clamp(d / uExit.z, 0., 1.);
  return uExit.y * (1. - sqrt(1. - x));
}

void blendOver(inout vec4 dst, vec3 srcRgb, float srcA) {
  float a = clamp(srcA, 0., 1.);
  dst.rgb = mix(dst.rgb, srcRgb, a);
  dst.a = dst.a + a * (1. - dst.a);
}

void shadeDropOverlay(inout vec4 outCol, vec2 q, float d, float r, float a, vec3 frostC) {
  float rim = smoothstep(0.45, 1.0, d);
  vec2 hl = q - vec2(-0.3, -0.38);
  float spec = 0.9 * exp(-dot(hl, hl) * 30.);
  vec2 bc = q - vec2(0.04, 0.6);
  float caustic = 0.24 * exp(-dot(bc, bc) * 10.);
  float aa = smoothstep(1., 1. - 1.8 / max(r * uDpr, 1.0), d);
  vec3 body = mix(frostC * (0.72 + 0.16 * uDark), vec3(1.0), 0.25);
  body *= 1. - (0.36 - 0.12 * uDark) * rim * rim * (0.6 + 0.4 * clamp(-q.y * 1.2, -1., 1.));
  body += spec * mix(vec3(1.), uLightColor, 0.25) + caustic * vec3(1., 0.98, 0.95);
  float dropA = aa * a * clamp(0.18 + rim * 0.42 + spec * 0.75 + caustic * 0.4, 0., 0.92);
  blendOver(outCol, clamp(body, 0., 1.), dropA);
}

void main() {
  ivec2 ip = clamp(ivec2(vUv * uDev), ivec2(0), ivec2(uDev) - 1);
  vec2 uv = (vec2(ip) + 0.5) / uDev;
  vec2 css = uv * uRes;
  if (uMix <= 0.) {
    o = vec4(0.0);
    return;
  }

  vec4 sim = texture(uSim, uv);
  float keep = thawKeep(css);
  float I = iceAt(ip, sim) * keep;
  float Ix = iceAt(ip + ivec2(1, 0), sim) * keep;
  float Iy = iceAt(ip + ivec2(0, 1), sim) * keep;
  vec2 gI = vec2(Ix - I, Iy - I);

  vec4 hz = texture(uHaze, uv);
  float Hc = hz.r;
  float clearK = smoothstep(0.35, 0.95, sim.r) * (1. - smoothstep(0.1, 0.7, sim.a));
  float film = clamp(smoothstep(0.012, 0.16, Hc) * 0.6 + hz.b * 1.05, 0., 1.) * (1. - clearK);

  vec2 wp = 2.5 / uRes;
  vec2 gW = vec2(
    texture(uSim, uv + vec2(wp.x, 0.)).g - texture(uSim, uv - vec2(wp.x, 0.)).g,
    texture(uSim, uv + vec2(0., wp.y)).g - texture(uSim, uv - vec2(0., wp.y)).g
  ) * uWet;
  float fog = sim.b * uWet;

  vec2 lp = uLightSrc * uRes;
  vec2 l2 = normalize(lp - css + vec2(0.001, -0.001));
  vec3 Ld = normalize(vec3(l2 * 0.75, 0.9));
  vec3 Lg = normalize(vec3(l2 * 0.5, 0.82));
  vec3 lightTint = mix(vec3(1.), uLightColor, 0.35);

  float veil = centerVeil(css);

  // innei.in 浅色/深色冰霜色板
  vec3 frostL = mix(vec3(0.905, 0.928, 0.952), uPaperRgb * vec3(0.98, 0.995, 1.02), 0.45);
  vec3 frostD = mix(vec3(0.6, 0.67, 0.76), uPaperRgb, 0.22);
  vec3 frostC = mix(frostL, frostD, uDark);

  vec3 crystal = mix(vec3(0.975, 0.983, 0.992), vec3(0.8, 0.86, 0.93), uDark);

  // 冷色调底层轻染色 + 霜膜（纯 Canvas 渲染，不依赖 DOM backdrop-filter，避免阻塞合成器滚动）
  vec3 coldTint = mix(vec3(0.88, 0.93, 0.98), vec3(0.16, 0.24, 0.34), uDark);
  float coldA = uCast * (0.09 + 0.28 * film) * (1. - clearK * 0.85);
  vec4 outCol = vec4(coldTint, coldA);

  float frostA = clamp(film * 0.52 + I * 0.48, 0., mix(0.86, 0.44, veil));
  blendOver(outCol, frostC, frostA);

  // 蕨类冰晶浮雕法线光影 + 晶格本体
  vec3 n = normalize(vec3(-gI * 1.7, 1.));
  float sh = dot(n, Ld) - Ld.z;
  float crystalA = clamp(I * mix(0.62, 0.76, uDark), 0., 0.78);
  vec3 crystalLit = clamp(crystal + sh * mix(0.65, 0.52, uDark) * crystal * lightTint, 0., 1.);
  blendOver(outCol, crystalLit, crystalA);

  // 冰晶微闪烁星点（innei.in 原版 3px 晶格）
  vec3 sparkle = vec3(0.0);
  {
    vec2 cell = floor(css / 3.);
    vec3 hs = hash32(cell + 71.);
    if (hs.z < 0.45) {
      vec2 sp = (cell + 0.2 + 0.6 * hs.xy) * 3.;
      float Is = iceAt(ivec2(sp * uDpr), sim) * keep;
      if (Is > 0.1) {
        vec2 dd = (css - sp) * uDpr;
        vec3 h2 = hash32(cell * 1.9 + 13.);
        vec3 nf = normalize(vec3((h2.xy - 0.5) * 0.9, 1.));
        vec3 V = normalize(vec3(uPtr - css, 520.));
        float s = pow(max(dot(nf, normalize(V + Lg)), 0.), 420.);
        float shape = exp(-dot(dd, dd) * 0.45)
          + 0.5 * exp(-dd.y * dd.y * 3.) * exp(-abs(dd.x) * 0.45)
          + 0.5 * exp(-dd.x * dd.x * 3.) * exp(-abs(dd.y) * 0.45);
        sparkle += s * shape * smoothstep(0.1, 0.45, Is) * 1.8 * lightTint;
      }
    }
  }
  float sparkleA = clamp(max(sparkle.r, max(sparkle.g, sparkle.b)), 0., 1.);
  if (sparkleA > 0.001) {
    blendOver(outCol, clamp(crystal + sparkle, 0., 1.), sparkleA);
  }

  // 哈气白雾
  vec3 fogC = mix(vec3(0.99, 0.986, 0.975), vec3(0.6, 0.63, 0.66), uDark);
  blendOver(outCol, fogC, clamp(fog * 0.85, 0., 0.82));

  // 湿润水膜边缘反光
  float gw = length(gW);
  if (gw > 0.02) {
    vec3 nW = normalize(vec3(-gW * 6., 1.));
    float spw = pow(max(dot(nW, normalize(Ld + vec3(0., 0., 1.))), 0.), 60.);
    blendOver(outCol, lightTint, spw * 0.28 * smoothstep(0.02, 0.1, gw));
  }

  // 哈气融化产生的实时下滑水滴
  for (int i = 0; i < 12; i++) {
    if (i >= uDropN) break;
    vec4 d = uDrop[i];
    if (d.w <= 0. || d.z <= 0.3) continue;
    vec2 q = css - d.xy;
    float el = uDropB[i].x;
    if (q.y < 0.) q.y /= 1. + el;
    q.x *= 1. + 0.08 * el;
    float dd = length(q) / d.z;
    if (dd < 1.) shadeDropOverlay(outCol, q / d.z, dd, d.z, d.w, frostC);
  }

  // 退场融化阶段沿消融前沿析出并滑落的冷凝水滴
  if (uExit.w > 0.) {
    float cb = 12.;
    float cx = floor(css.x / cb), cy = floor(css.y / cb);
    for (int i = -1; i <= 1; i++) for (int k = -1; k <= 12; k++) {
      vec2 cell = vec2(cx + float(i), cy - float(k));
      vec3 h = hash32(cell + 17.3);
      if (h.z > 0.42) continue;
      vec2 b0 = (cell + 0.15 + 0.7 * h.xy) * cb;
      float fr = texture(uHaze, b0 / uRes).g + texture(uHaze, b0 / uRes).b * 0.6;
      float r0 = (1.0 + 5.2 * h.x * h.x * h.y) * smoothstep(0.03, 0.25, fr);
      if (r0 < 0.6) continue;
      float d0 = length(b0 - uRes * 0.5) + (vnoise(b0 / 38.) - 0.5) * 80.;
      float age = uExit.x - thawTime(d0 + 30.);
      if (age <= 0.) continue;
      float rr = r0 * smoothstep(0., 0.45, age) * uExit.w;
      if (rr < 0.3) continue;
      float sl = r0 > 3.3 ? min(150., 48. * (r0 - 3.) * pow(max(0., age - 0.45), 2.)) : 0.;
      vec2 bc = b0 + vec2(0., sl);
      float el = r0 > 3.3 ? clamp(sl * 0.02, 0., 1.) : 0.;
      vec2 q = css - bc;
      if (q.y < 0.) q.y /= 1. + el;
      float dd = length(q) / rr;
      if (dd < 1.) shadeDropOverlay(outCol, q / rr, dd, rr, 1., frostC);
    }
  }

  // 退场暖色微调
  outCol.rgb *= mix(vec3(1.), vec3(1.03, 1.005, 0.965), uWarm);
  float finalA = clamp(outCol.a * uMix, 0., 0.94);
  // premultipliedAlpha: true 输出
  o = vec4(clamp(outCol.rgb, 0., 1.) * finalA, finalA);
}
`;

// ── 蕨类霜花递归分枝生长器（直接移植自 innei.in） ─────────────────────────────
interface FernBranch {
	a: number;
	ba: number;
	bend: number;
	blen: number;
	curl: number;
	dens: number;
	depth: number;
	id: number;
	len: number;
	nb: number;
	one: boolean;
	parent: number;
	s: number;
	side: number;
	star: boolean;
	t: number;
	v: number;
	w: number;
	x: number;
	y: number;
}

function createFernGrower(w: number, h: number) {
	const rand = mulberry32(
		0x1352957 + 977 * 22 + 7 * Math.round(w) + 13 * Math.round(h),
	);
	const noiseOffset = 100 * rand();
	const gridW = Math.ceil(w / 2.4) + 2;
	const gridH = Math.ceil(h / 2.4) + 2;
	const occ = new Int32Array(gridW * gridH).fill(-1);
	const parents: number[] = [];
	const heap: FernBranch[] = [];
	let segBuf = new Float32Array(131072);
	let segLen = 0;
	let segRead = 0;
	let steps = 0;

	const push = (node: FernBranch) => {
		heap.push(node);
		let i = heap.length - 1;
		while (i > 0) {
			const p = (i - 1) >> 1;
			if (heap[p].t <= heap[i].t) break;
			const tmp = heap[p];
			heap[p] = heap[i];
			heap[i] = tmp;
			i = p;
		}
	};

	const pop = (): FernBranch => {
		const top = heap[0];
		const last = heap.pop()!;
		if (heap.length > 0) {
			heap[0] = last;
			let i = 0;
			for (;;) {
				const l = 2 * i + 1;
				const r = l + 1;
				let smallest = i;
				if (l < heap.length && heap[l].t < heap[smallest].t) smallest = l;
				if (r < heap.length && heap[r].t < heap[smallest].t) smallest = r;
				if (smallest === i) break;
				const tmp = heap[smallest];
				heap[smallest] = heap[i];
				heap[i] = tmp;
				i = smallest;
			}
		}
		return top;
	};

	const spawn = (
		x: number,
		y: number,
		ang: number,
		len: number,
		wid: number,
		vel: number,
		t0: number,
		depth: number,
		parent: number,
		opts: { star?: boolean; ba?: number; dens?: number; blen?: number } = {},
	) => {
		const id = parents.length;
		parents.push(parent);
		const nb =
			depth === 0 ? (opts.star ? 3 : 4 + 6 * rand()) : 1.6 + 2.4 * rand();
		const side = rand() < 0.5 ? 1 : -1;
		const curl = (rand() - 0.5) * (depth === 0 ? 0.004 : 0.012);
		const bend =
			depth === 0 && !opts.star && rand() < 0.25 ? (rand() - 0.5) * 0.009 : 0;
		const ba = opts.star ? Math.PI / 3 : (opts.ba ?? 0.82 + 0.5 * rand());
		const dens = opts.dens ?? (opts.star ? 1.3 : 0.55 + 1.05 * rand());
		const blen = opts.blen ?? (opts.star ? 0.55 : 0.45 + 1.15 * rand());
		const one = !opts.star && depth === 0 && rand() < 0.22;
		push({
			a: ang,
			ba,
			bend,
			blen,
			curl,
			dens,
			depth,
			id,
			len,
			nb,
			one,
			parent,
			s: 0,
			side,
			star: !!opts.star,
			t: t0,
			v: vel,
			w: wid,
			x,
			y,
		});
	};

	const randW = (extra: number) => 1.2 + extra * rand();
	const seedEdge = (x: number, y: number, ang: number) => {
		const count = rand() < 0.18 ? 3 : rand() < 0.3 ? 2 : 1;
		for (let i = 0; i < count; i++) {
			const len = rand() < 0.1 ? 520 + 300 * rand() : 140 + 380 * rand();
			spawn(
				x,
				y,
				ang + (rand() - 0.5) * (count > 1 ? 2 : 1.4),
				len,
				randW(1.4),
				46 + 36 * rand(),
				0.1 + 2.2 * rand(),
				0,
				-1,
			);
		}
	};

	// 四条边沿播种
	for (let x = 50 * rand(); x < w; x += 40 + 130 * rand()) {
		seedEdge(x, -1, Math.PI / 2);
		seedEdge(x + 40 * rand(), h + 1, -Math.PI / 2);
	}
	for (let y = 50 * rand(); y < h; y += 40 + 130 * rand()) {
		seedEdge(-1, y, 0);
		seedEdge(w + 1, y + 40 * rand(), Math.PI);
	}

	// 四角大霜扇播种
	for (const [cx, cy, baseAng] of [
		[0, 0, 0],
		[w, 0, Math.PI / 2],
		[w, h, Math.PI],
		[0, h, -Math.PI / 2],
	] as const) {
		const count = 3 + Math.floor(3 * rand());
		for (let i = 0; i < count; i++) {
			spawn(
				cx,
				cy,
				baseAng + 0.15 + (i / (count - 1)) * 1.25 + (rand() - 0.5) * 0.3,
				260 + 340 * rand(),
				2 + 0.9 * rand(),
				60 + 22 * rand(),
				0.05 + 0.6 * rand(),
				0,
				-1,
			);
		}
	}

	// 玻璃内部随机裂纹霜带
	for (let c = 0; c < 2; c++) {
		const cx = w * (0.15 + 0.7 * rand());
		const cy = h * (0.15 + 0.7 * rand());
		const ang = rand() * Math.PI;
		const span = 140 + 260 * rand();
		const t0 = 1.5 + 3 * rand();
		const dx = Math.cos(ang);
		const dy = Math.sin(ang);
		for (let k = 0; k < span; k += 18 + 26 * rand()) {
			const px = cx + dx * (k - span / 2);
			const py = cy + dy * (k - span / 2);
			if (px < 0 || py < 0 || px > w || py > h) continue;
			for (const dir of [1, -1]) {
				if (rand() < 0.8) {
					spawn(
						px,
						py,
						ang + dir * (Math.PI / 2 + (rand() - 0.5) * 0.9),
						40 + 120 * rand(),
						randW(0.6),
						30 + 14 * rand(),
						t0 + 0.01 * k + 0.4 * rand(),
						0,
						-1,
					);
				}
			}
		}
	}

	// 8 处孤立冰晶星核 / 霜花簇
	for (let s = 0; s < 8; s++) {
		const sx = w * (0.08 + 0.84 * rand());
		const sy = h * (0.08 + 0.84 * rand());
		const t0 = 0.8 + 4.5 * rand();
		if (rand() < 0.4) {
			const baseAng = rand() * Math.PI * 2;
			const len = 45 + 120 * rand();
			for (let g = 0; g < 6; g++) {
				if (rand() < 0.85) {
					spawn(
						sx,
						sy,
						baseAng + (g * Math.PI) / 3 + (rand() - 0.5) * 0.12,
						len * (0.7 + 0.5 * rand()),
						1.1 + 0.6 * rand(),
						34 + 10 * rand(),
						t0 + 0.2 * rand(),
						0,
						-1,
						{ star: true },
					);
				}
			}
		} else {
			const count = 2 + Math.floor(3 * rand());
			for (let i = 0; i < count; i++) {
				spawn(
					sx,
					sy,
					rand() * Math.PI * 2,
					70 + 220 * rand(),
					randW(0.8),
					34 + 14 * rand(),
					t0 + 0.5 * rand(),
					0,
					-1,
				);
			}
		}
	}

	const emitSeg = (
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		w0: number,
		w1: number,
		t0: number,
		t1: number,
	) => {
		if (segLen + 8 > segBuf.length) {
			const next = new Float32Array(segBuf.length * 2);
			next.set(segBuf);
			segBuf = next;
		}
		segBuf[segLen] = x0;
		segBuf[segLen + 1] = y0;
		segBuf[segLen + 2] = x1;
		segBuf[segLen + 3] = y1;
		segBuf[segLen + 4] = w0;
		segBuf[segLen + 5] = w1;
		segBuf[segLen + 6] = t0;
		segBuf[segLen + 7] = t1;
		segLen += 8;
	};

	const advance = (b: FernBranch) => {
		const isMain = b.depth === 0;
		const ds = isMain ? 2.4 : b.depth === 1 ? 1.8 : 1.4;
		b.curl = clamp(
			b.curl + (rand() - 0.5) * (isMain ? 0.0012 : 0.0018),
			isMain ? -0.008 : -0.014,
			isMain ? 0.008 : 0.014,
		);
		if (b.bend && rand() < 0.004) b.bend = -b.bend;
		const n =
			noise2(0.005 * b.x + noiseOffset, 0.005 * b.y - noiseOffset) - 0.5;
		b.a +=
			(b.curl + b.bend + (b.star ? 0 : 0.016 * n * (isMain ? 1 : 0.4))) * ds +
			(rand() - 0.5) * (isMain ? 0.022 : 0.035);
		const dx = Math.cos(b.a);
		const dy = Math.sin(b.a);
		const nx = b.x + dx * ds;
		const ny = b.y + dy * ds;
		if (nx < -4 || ny < -4 || nx > w + 4 || ny > h + 4) return;

		if (b.s > 3) {
			const gx = Math.floor((b.x + dx * (ds + 1.6)) / 2.4) + 1;
			const gy = Math.floor((b.y + dy * (ds + 1.6)) / 2.4) + 1;
			if (gx >= 0 && gy >= 0 && gx < gridW && gy < gridH) {
				const hit = occ[gy * gridW + gx];
				if (
					hit !== -1 &&
					hit !== b.id &&
					hit !== b.parent &&
					parents[hit] !== b.id
				) {
					return;
				}
			}
		}

		const cx = Math.floor(nx / 2.4) + 1;
		const cy = Math.floor(ny / 2.4) + 1;
		if (
			cx >= 0 &&
			cy >= 0 &&
			cx < gridW &&
			cy < gridH &&
			occ[cy * gridW + cx] === -1
		) {
			occ[cy * gridW + cx] = b.id;
		}

		const u0 = b.s / b.len;
		const u1 = (b.s + ds) / b.len;
		const w0 = b.w * Math.max(0.28, Math.max(0, 1 - u0) ** 0.6);
		const w1 = b.w * Math.max(0.28, Math.max(0, 1 - u1) ** 0.6);
		const edgeFactor =
			0.22 + 0.78 * smoothstep(420, 30, Math.min(nx, w - nx, ny, h - ny));
		const speed =
			b.v *
			Math.max(
				0.08,
				edgeFactor *
					(0.65 + 0.7 * noise2(0.008 * nx + noiseOffset, 0.008 * ny)),
			);
		const nt = b.t + ds / speed;
		emitSeg(b.x, b.y, nx, ny, w0, w1, b.t, nt);

		b.s += ds;
		if (isMain && !b.star && b.s > 30 && b.len - b.s > 60 && rand() < 0.014) {
			spawn(
				nx,
				ny,
				b.a + (rand() < 0.5 ? 1 : -1) * (0.35 + 0.55 * rand()),
				(b.len - b.s) * (0.45 + 0.5 * rand()),
				0.85 * b.w,
				b.v * (0.8 + 0.25 * rand()),
				nt + 0.05,
				0,
				b.id,
			);
		}

		while (b.depth < 2 && b.s >= b.nb && b.s < b.len - 2) {
			const dirs = b.one
				? [b.side]
				: b.star || (isMain && rand() < 0.6)
					? [1, -1]
					: [b.side];
			if (!b.one) b.side = -b.side;
			for (const dir of dirs) {
				const childAng =
					b.a + dir * (b.ba + (rand() - 0.5) * (b.star ? 0.08 : 0.3));
				const opts: { ba?: number; blen?: number; dens?: number } = {};
				let childLen: number;
				if (isMain) {
					const env = Math.sin(Math.PI * Math.min(1, 0.12 + u1));
					childLen =
						(6 + 30 * rand()) *
						(0.35 + 0.65 * env) *
						Math.min(1, b.len / 260 + 0.4) *
						b.blen;
					if (!b.star && rand() < 0.08) childLen = 30 + 70 * rand();
					if (b.star) {
						opts.ba = Math.PI / 3;
						opts.blen = 0.7;
						opts.dens = 1.3;
					}
				} else {
					childLen =
						(2.5 + 8 * rand()) * (1 - 0.7 * u1) * Math.min(1.4, b.blen);
				}
				childLen = Math.min(childLen, (b.len - b.s) * (isMain ? 0.9 : 0.8));
				if (childLen > 2.5) {
					spawn(
						nx,
						ny,
						childAng,
						childLen,
						Math.max(0.42, 0.58 * w1),
						b.v * (isMain ? 0.62 : 0.5),
						nt + 0.04 + 0.25 * rand(),
						b.depth + 1,
						b.id,
						opts,
					);
				}
			}
			b.nb += (isMain ? 2.6 + 4.4 * rand() : 1.6 + 2.4 * rand()) / b.dens;
		}

		b.x = nx;
		b.y = ny;
		b.t = nt;
		if (b.s < b.len) push(b);
	};

	return {
		get done() {
			return heap.length === 0 || steps >= 3_000_000;
		},
		step(deadlineMs: number) {
			while (heap.length > 0 && steps < 3_000_000) {
				for (let i = 0; i < 128 && heap.length > 0 && steps < 3_000_000; i++) {
					steps++;
					const next = pop();
					if (next.t <= 80) advance(next);
				}
				if (performance.now() >= deadlineMs) return;
			}
		},
		take(): Float32Array {
			const slice = segBuf.subarray(segRead, segLen);
			segRead = segLen;
			return slice;
		},
	};
}

// ── 哈气、擦霜与融化水滴物理（直接移植自 innei.in） ─────────────────────────────
interface Drip {
	x: number;
	y: number;
	px: number;
	py: number;
	r: number;
	rT: number;
	st: number; // 0: 挂珠生长, 1: 重力滑落, 2: 停滞蒸发
	age: number;
	vy: number;
	el: number;
	a: number;
	seed: number;
	B: BreathState | null;
	phi: number;
	dead: boolean;
}

interface BreathState {
	x: number;
	y: number;
	tau: number;
	R: number;
	plan: number[];
	spawned: number;
}

function createInteractionSim(w: number, h: number) {
	const ptr = {
		x: w * 0.5,
		y: h * 0.4,
		has: false,
		ax: 0,
		ay: 0,
		still: 0,
		lastEv: 0,
		v: 9999,
		pending: [] as number[],
	};
	let breath: BreathState | null = null;
	let drips: Drip[] = [];
	let exitDrips: Array<{ t: number; done: boolean }> = [];
	let exiting = false;
	const caps: number[] = [];
	const breathU = new Float32Array(4);
	const fogU = new Float32Array(4);

	const spawnDrip = (
		x: number,
		y: number,
		rT: number,
		st: number,
		B: BreathState | null,
		phi: number,
	) => {
		if (drips.length >= 12) return;
		drips.push({
			x,
			y,
			px: x,
			py: y,
			r: st === 0 ? 1.5 : rT,
			rT,
			st,
			age: 0,
			vy: 0,
			el: 0,
			a: 1,
			seed: 100 * Math.random(),
			B,
			phi,
			dead: false,
		});
	};

	return {
		breathU,
		fogU,
		caps,
		ptr,
		get drips() {
			return drips;
		},
		pointer(
			kind: "move" | "down" | "leave",
			x: number,
			y: number,
			now: number,
		) {
			if (kind === "leave") {
				ptr.has = false;
				breath = null;
				return;
			}
			if (kind === "move" && !exiting) {
				if (ptr.has) {
					const dist = Math.hypot(x - ptr.x, y - ptr.y);
					const dt = (now - ptr.lastEv) / 1000;
					const speed = dist / Math.max(dt, 0.004);
					if (dt > 0.12) ptr.v = 9999;
					else if (dt > 0)
						ptr.v = ptr.v > 5000 ? speed : 0.55 * ptr.v + 0.45 * speed;
					if (ptr.v < 240 && dist > 0.2) {
						ptr.pending.push(ptr.x, ptr.y, x, y, ptr.v);
					}
				}
				ptr.x = x;
				ptr.y = y;
				ptr.lastEv = now;
				if (!ptr.has) {
					ptr.has = true;
					ptr.ax = x;
					ptr.ay = y;
				}
				if (Math.hypot(ptr.x - ptr.ax, ptr.y - ptr.ay) > 3) {
					ptr.ax = ptr.x;
					ptr.ay = ptr.y;
					ptr.still = 0;
					breath = null;
				}
			}
		},
		step(dt: number, exitElapsed: number, thawRadius: number) {
			caps.length = 0;
			const active = exitElapsed < 0;
			for (let i = 0; active && i < ptr.pending.length; i += 5) {
				const v = ptr.pending[i + 4];
				const strength = 1 - smoothstep(140, 240, v);
				if (strength > 0.05 && caps.length < 42) {
					caps.push(
						ptr.pending[i],
						ptr.pending[i + 1],
						ptr.pending[i + 2],
						ptr.pending[i + 3],
						10 + 6 * (1 - Math.min(1, v / 240)),
						strength,
						0.62,
					);
				}
			}
			ptr.pending.length = 0;
			breathU.fill(0);
			fogU.fill(0);

			if (active && ptr.has && dt > 0) ptr.still += dt;
			if (active && ptr.has && ptr.still > 0.3 && !breath) {
				const count = 1 + Math.floor(3 * Math.random());
				breath = {
					x: ptr.x,
					y: ptr.y,
					tau: 0,
					R: 0,
					plan: [46, 74, 98].slice(0, count),
					spawned: 0,
				};
			}

			if (breath) {
				breath.tau += dt;
				const tau = breath.tau;
				breath.R =
					tau < 0.25 ? 0 : 12 + 98 * (1 - Math.exp(-(tau - 0.25) / 1.7));
				breathU.set([breath.x, breath.y, breath.R, tau > 0.25 ? 1 : 0]);
				const phase = tau % 3.6;
				const firstCycle = Math.floor(tau / 3.6) === 0;
				if (phase < 0.32) {
					fogU.set([
						breath.x,
						breath.y,
						(firstCycle ? 105 : 125) + 0.25 * breath.R,
						(firstCycle ? 1 : 0.3) * smoothstep(0, 0.26, phase),
					]);
				}
				while (
					breath.spawned < breath.plan.length &&
					breath.R > breath.plan[breath.spawned]
				) {
					const phi = Math.PI / 2 + (Math.random() - 0.5) * 1.2;
					spawnDrip(
						breath.x + Math.cos(phi) * breath.R * 0.86,
						breath.y + Math.sin(phi) * breath.R * 0.86,
						5.2 + 2.4 * Math.random(),
						0,
						breath,
						phi,
					);
					breath.spawned++;
				}
			}

			for (const item of exitDrips) {
				if (!item.done && exitElapsed >= item.t) {
					item.done = true;
					const ang = Math.random() * Math.PI * 2;
					const dist = 0.75 * thawRadius * Math.sqrt(Math.random());
					spawnDrip(
						clamp(w / 2 + Math.cos(ang) * dist, 20, w - 20),
						clamp(h / 2 + Math.sin(ang) * dist * 0.8, 20, h - 120),
						3.6 + 2.4 * Math.random(),
						1,
						null,
						0,
					);
				}
			}

			for (const d of drips) {
				d.age += dt;
				if (d.st === 0 && d.B) {
					const R = d.B.R;
					d.x = d.B.x + Math.cos(d.phi) * R * 0.86;
					d.y = d.B.y + Math.sin(d.phi) * R * 0.86;
					d.r = 1.5 + (d.rT - 1.5) * smoothstep(0, 1.1, d.age);
					if (d.age > 1.35) {
						d.st = 1;
						d.px = d.x;
						d.py = d.y;
					}
				} else if (d.st === 1) {
					const slip =
						0.12 + 0.88 * smoothstep(0.3, 0.6, noise1(0.028 * d.y + d.seed));
					const targetVy = (30 + 26 * (d.r - 3)) * slip;
					d.vy += (targetVy - d.vy) * Math.min(1, 5 * dt);
					const dy = d.vy * dt;
					d.px = d.x;
					d.py = d.y;
					d.y += dy;
					d.x += (noise1(0.05 * d.y + 3 * d.seed) - 0.5) * dy * 0.35;
					d.r -= 0.0028 * dy;
					d.el = Math.min(1.4, d.vy / 55);
					if (caps.length < 112) {
						caps.push(d.px, d.py, d.x, d.y, 0.66 * d.r, 1, 0.75);
					}
					if (d.r < 2.4) d.st = 2;
					if (d.y > h + 12) d.dead = true;
				} else {
					d.el *= Math.exp(-3 * dt);
					d.r -= 0.22 * dt;
					if (d.r < 0.5) d.dead = true;
				}
			}
			drips = drips.filter((d) => !d.dead);
		},
		exit() {
			exiting = true;
			breath = null;
			exitDrips = Array.from({ length: 7 }, () => ({
				t: 0.5 + 1.6 * Math.random(),
				done: false,
			}));
		},
	};
}

// ── WebGL2 结霜会话实例（每次进入冻结时创建，融化结束彻底释放 GPU 显存） ────────
interface FrostSession {
	frame: (dt: number) => void;
	pointer: (
		kind: "move" | "down" | "leave",
		x: number,
		y: number,
		now: number,
	) => void;
	exit: () => void;
	readonly done: boolean;
	readonly elapsed: number;
	readonly exiting: boolean;
	readonly rendered: boolean;
	dispose: () => void;
}

interface ProgramHandle {
	u: Record<string, WebGLUniformLocation | null>;
	ready: () => boolean;
	use: () => void;
}

interface RenderTarget {
	tex: WebGLTexture;
	fb: WebGLFramebuffer;
	w: number;
	h: number;
}

function createFallbackFrostSession(
	canvas: HTMLCanvasElement,
	w: number,
	h: number,
	dpr: number,
	getDark: () => boolean,
	initialTimeSec = 0,
): FrostSession {
	let elapsed = initialTimeSec;
	let exitElapsed = -1;
	let disposed = false;
	let done = false;
	let rendered = false;
	const ctx = canvas.getContext("2d");

	const clearCanvas = () => {
		if (!ctx) return;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		ctx.restore();
	};
	clearCanvas();

	return {
		frame(dt: number) {
			if (disposed || done) return;
			elapsed += dt;
			if (exitElapsed >= 0) exitElapsed += dt;
			const frostGrowth =
				0.7 * smoothstep(0.6, 8, elapsed) + 0.3 * smoothstep(8, 35, elapsed);
			const exitFade =
				exitElapsed < 0 ? 1 : 1 - smoothstep(0, 1.6, exitElapsed);
			const strength = clamp(frostGrowth * exitFade, 0, 1);
			if (exitElapsed >= 1.6 || (exitElapsed >= 0 && strength <= 0.002)) {
				clearCanvas();
				done = true;
				return;
			}
			if (!ctx) return;
			ctx.save();
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, w, h);
			const cx = w * 0.5;
			const cy = h * 0.5;
			const maxR = Math.hypot(cx, cy);
			const innerR = maxR * Math.max(0.08, 0.72 - strength * 0.45);
			const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, maxR);
			if (getDark()) {
				grad.addColorStop(
					0,
					`rgba(110, 140, 172, ${(strength * 0.08).toFixed(3)})`,
				);
				grad.addColorStop(
					0.65,
					`rgba(145, 175, 206, ${(strength * 0.28).toFixed(3)})`,
				);
				grad.addColorStop(
					1,
					`rgba(192, 214, 236, ${(strength * 0.5).toFixed(3)})`,
				);
			} else {
				grad.addColorStop(
					0,
					`rgba(230, 238, 246, ${(strength * 0.12).toFixed(3)})`,
				);
				grad.addColorStop(
					0.65,
					`rgba(232, 240, 248, ${(strength * 0.42).toFixed(3)})`,
				);
				grad.addColorStop(
					1,
					`rgba(244, 249, 253, ${(strength * 0.68).toFixed(3)})`,
				);
			}
			ctx.fillStyle = grad;
			ctx.fillRect(0, 0, w, h);
			ctx.restore();
			rendered = true;
		},
		pointer() {},
		exit() {
			if (exitElapsed < 0) exitElapsed = 0;
		},
		get done() {
			return done;
		},
		get elapsed() {
			return elapsed;
		},
		get exiting() {
			return exitElapsed >= 0;
		},
		get rendered() {
			return rendered;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			clearCanvas();
		},
	};
}

function createFrostSession(
	canvas: HTMLCanvasElement,
	w: number,
	h: number,
	dpr: number,
	getDark: () => boolean,
	initialTimeSec = 0,
): FrostSession | null {
	const W = Math.max(1, Math.round(w * dpr));
	const H = Math.max(1, Math.round(h * dpr));
	canvas.width = W;
	canvas.height = H;

	const gl = canvas.getContext("webgl2", {
		antialias: false,
		premultipliedAlpha: true,
		alpha: true,
		depth: false,
		stencil: false,
		powerPreference: "low-power",
	});
	if (!gl) {
		return createFallbackFrostSession(
			canvas,
			w,
			h,
			dpr,
			getDark,
			initialTimeSec,
		);
	}

	const hasFloatFbo = !!gl.getExtension("EXT_color_buffer_float");
	const hasFloatLinear = !!gl.getExtension("OES_texture_float_linear");
	if (!hasFloatFbo) {
		return createFallbackFrostSession(
			canvas,
			w,
			h,
			dpr,
			getDark,
			initialTimeSec,
		);
	}

	// 新会话创建时立即清空默认帧缓冲，避免复用同一 <canvas> 时残留上一轮已冻结画面
	gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	gl.viewport(0, 0, W, H);
	gl.clearColor(0, 0, 0, 0);
	gl.clear(gl.COLOR_BUFFER_BIT);

	const parallelExt = gl.getExtension("KHR_parallel_shader_compile");
	const COMPLETION_STATUS_KHR = 0x91b1;

	const textures: WebGLTexture[] = [];
	const framebuffers: WebGLFramebuffer[] = [];
	const programs: WebGLProgram[] = [];

	const quadBuf = gl.createBuffer()!;
	gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
	gl.bufferData(
		gl.ARRAY_BUFFER,
		new Float32Array([-1, -1, 3, -1, -1, 3]),
		gl.STATIC_DRAW,
	);
	const quadVao = gl.createVertexArray()!;
	gl.bindVertexArray(quadVao);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
	gl.bindVertexArray(null);

	const bind = (unit: number, tex: WebGLTexture) => {
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, tex);
	};

	const makeTex = (
		tw: number,
		th: number,
		opts: { float?: boolean; filter?: number } = {},
	) => {
		const tex = gl.createTexture()!;
		textures.push(tex);
		gl.bindTexture(gl.TEXTURE_2D, tex);
		const filter = opts.filter ?? gl.LINEAR;
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		if (tw > 0 && th > 0) {
			gl.texImage2D(
				gl.TEXTURE_2D,
				0,
				opts.float ? gl.RGBA16F : gl.RGBA8,
				tw,
				th,
				0,
				gl.RGBA,
				opts.float ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
				null,
			);
		}
		return tex;
	};

	const target = (
		tw: number,
		th: number,
		opts: { float?: boolean } = {},
	): RenderTarget => {
		const tex = makeTex(tw, th, opts);
		const fb = gl.createFramebuffer()!;
		framebuffers.push(fb);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
		gl.framebufferTexture2D(
			gl.FRAMEBUFFER,
			gl.COLOR_ATTACHMENT0,
			gl.TEXTURE_2D,
			tex,
			0,
		);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return { tex, fb, w: tw, h: th };
	};

	const compileShader = (type: number, src: string) => {
		const sh = gl.createShader(type)!;
		gl.shaderSource(sh, src);
		gl.compileShader(sh);
		return sh;
	};

	let elapsed = initialTimeSec;
	let exitElapsed = -1;

	const makeProgram = (
		vsSrc: string,
		fsBody: string,
		uniformNames: string[],
	): ProgramHandle => {
		const prog = gl.createProgram()!;
		programs.push(prog);
		const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
		const fs = compileShader(gl.FRAGMENT_SHADER, COMMON_HEADER + fsBody);
		gl.attachShader(prog, vs);
		gl.attachShader(prog, fs);
		gl.bindAttribLocation(prog, 0, "p");
		gl.linkProgram(prog);

		let linked = false;
		const u: Record<string, WebGLUniformLocation | null> = {};
		const commonU: Record<string, WebGLUniformLocation | null> = {};

		const ready = (): boolean => {
			if (linked) return true;
			if (parallelExt && !gl.getProgramParameter(prog, COMPLETION_STATUS_KHR)) {
				return false;
			}
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
				const err = `${gl.getProgramInfoLog(prog)}\n${gl.getShaderInfoLog(fs)}`;
				gl.deleteShader(vs);
				gl.deleteShader(fs);
				throw new Error(err);
			}
			gl.deleteShader(vs);
			gl.deleteShader(fs);
			for (const name of [
				"uRes",
				"uDpr",
				"uDark",
				"uTime",
				"uPaperRgb",
				"uLightColor",
				"uLightSrc",
			]) {
				commonU[name] = gl.getUniformLocation(prog, name);
			}
			for (const name of uniformNames) {
				u[name] = gl.getUniformLocation(prog, name);
			}
			linked = true;
			return true;
		};

		return {
			u,
			ready,
			use: () => {
				ready();
				const dark = getDark();
				gl.useProgram(prog);
				if (commonU.uRes) gl.uniform2f(commonU.uRes, w, h);
				if (commonU.uDpr) gl.uniform1f(commonU.uDpr, dpr);
				if (commonU.uDark) gl.uniform1f(commonU.uDark, dark ? 1 : 0);
				if (commonU.uTime) gl.uniform1f(commonU.uTime, elapsed);
				if (commonU.uPaperRgb) {
					gl.uniform3fv(
						commonU.uPaperRgb,
						dark ? [0.11, 0.12, 0.14] : [0.95, 0.95, 0.95],
					);
				}
				if (commonU.uLightColor) {
					gl.uniform3fv(
						commonU.uLightColor,
						dark ? [0.85, 0.91, 1.0] : [1.0, 0.98, 0.95],
					);
				}
				if (commonU.uLightSrc) gl.uniform2f(commonU.uLightSrc, 0.24, 0.12);
			},
		};
	};

	const autoProg = (fsBody: string) =>
		makeProgram(
			FULLSCREEN_VS,
			fsBody,
			[...fsBody.matchAll(/uniform\s+\w+\s+(\w+)/g)].map((m) => m[1]),
		);

	const drawQuad = (rt: RenderTarget | null) => {
		gl.bindVertexArray(quadVao);
		gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fb : null);
		gl.viewport(0, 0, rt ? rt.w : W, rt ? rt.h : H);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		gl.bindVertexArray(null);
	};

	// 编译全部 6 个着色器（支持异步并行编译）
	const blurProg = autoProg(BLUR_FS);
	const needleProg = autoProg(NEEDLE_FS);
	const simProg = autoProg(SIM_FS);
	const hazeProg = autoProg(HAZE_FS);
	const compProg = autoProg(COMPOSITE_FS);
	const fernProg = makeProgram(FERN_VS, FERN_FS, ["uDev", "uScale", "uPass"]);

	// 蕨类霜花离屏缓冲（R16F 覆盖度 + R32F 生长时刻 + DEPTH_COMPONENT32F）
	const makeSingleChannelRT = (internalFormat: number, type: number) => {
		const tex = gl.createTexture()!;
		textures.push(tex);
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			internalFormat,
			W,
			H,
			0,
			gl.RED,
			type,
			null,
		);
		const fb = gl.createFramebuffer()!;
		framebuffers.push(fb);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
		gl.framebufferTexture2D(
			gl.FRAMEBUFFER,
			gl.COLOR_ATTACHMENT0,
			gl.TEXTURE_2D,
			tex,
			0,
		);
		return { tex, fb };
	};

	const fernCoverRT = makeSingleChannelRT(gl.R16F, gl.HALF_FLOAT);
	const fernTimeRT = makeSingleChannelRT(gl.R32F, gl.FLOAT);
	const fernDepthRb = gl.createRenderbuffer()!;
	gl.bindRenderbuffer(gl.RENDERBUFFER, fernDepthRb);
	gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, W, H);
	gl.framebufferRenderbuffer(
		gl.FRAMEBUFFER,
		gl.DEPTH_ATTACHMENT,
		gl.RENDERBUFFER,
		fernDepthRb,
	);
	gl.bindRenderbuffer(gl.RENDERBUFFER, null);
	gl.clearBufferfv(gl.COLOR, 0, [9999, 0, 0, 0]);
	gl.clearBufferfv(gl.DEPTH, 0, [1]);
	gl.bindFramebuffer(gl.FRAMEBUFFER, fernCoverRT.fb);
	gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
	gl.bindFramebuffer(gl.FRAMEBUFFER, null);

	const fernVao = gl.createVertexArray()!;
	const fernQuadBuf = gl.createBuffer()!;
	const fernInstBuf = gl.createBuffer()!;
	gl.bindVertexArray(fernVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, fernQuadBuf);
	gl.bufferData(
		gl.ARRAY_BUFFER,
		new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
		gl.STATIC_DRAW,
	);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
	gl.bindBuffer(gl.ARRAY_BUFFER, fernInstBuf);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0);
	gl.vertexAttribDivisor(1, 1);
	gl.enableVertexAttribArray(2);
	gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
	gl.vertexAttribDivisor(2, 1);
	gl.bindVertexArray(null);

	let fernFinished = false;
	const finishFernBaker = () => {
		if (fernFinished) return;
		fernFinished = true;
		gl.deleteRenderbuffer(fernDepthRb);
		gl.deleteVertexArray(fernVao);
		gl.deleteBuffer(fernQuadBuf);
		gl.deleteBuffer(fernInstBuf);
	};

	const drawFernSegments = (data: Float32Array) => {
		const count = data.length / 8;
		if (!count || fernFinished) return;
		fernProg.use();
		gl.uniform2f(fernProg.u.uDev, W, H);
		gl.uniform1f(fernProg.u.uScale, dpr);
		gl.bindVertexArray(fernVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, fernInstBuf);
		gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);

		gl.enable(gl.BLEND);
		gl.blendEquation(gl.MAX);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fernCoverRT.fb);
		gl.viewport(0, 0, W, H);
		gl.uniform1f(fernProg.u.uPass, 0);
		gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
		gl.blendEquation(gl.FUNC_ADD);
		gl.disable(gl.BLEND);

		gl.enable(gl.DEPTH_TEST);
		gl.depthFunc(gl.LESS);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fernTimeRT.fb);
		gl.viewport(0, 0, W, H);
		gl.uniform1f(fernProg.u.uPass, 1);
		gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
		gl.disable(gl.DEPTH_TEST);

		gl.bindVertexArray(null);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	};

	// Sim 双缓冲（RGBA32F 或 RGBA16F）
	const makeSimRT = (): RenderTarget => {
		const tex = gl.createTexture()!;
		textures.push(tex);
		gl.bindTexture(gl.TEXTURE_2D, tex);
		const use32 = hasFloatLinear;
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			use32 ? gl.RGBA32F : gl.RGBA16F,
			Math.max(1, Math.round(w)),
			Math.max(1, Math.round(h)),
			0,
			gl.RGBA,
			use32 ? gl.FLOAT : gl.HALF_FLOAT,
			null,
		);
		const fb = gl.createFramebuffer()!;
		framebuffers.push(fb);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
		gl.framebufferTexture2D(
			gl.FRAMEBUFFER,
			gl.COLOR_ATTACHMENT0,
			gl.TEXTURE_2D,
			tex,
			0,
		);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return {
			tex,
			fb,
			w: Math.max(1, Math.round(w)),
			h: Math.max(1, Math.round(h)),
		};
	};

	const simRTs = [makeSimRT(), makeSimRT()];
	let simIdx = 0;

	const halfW = Math.max(1, Math.ceil(w / 2));
	const halfH = Math.max(1, Math.ceil(h / 2));
	const needleRT = target(W, H);
	const hazeRT0 = target(halfW, halfH, { float: true });
	const hazeRT1 = target(halfW, halfH, { float: true });
	const hazeRT2 = target(halfW, halfH, { float: true });

	const runBlur = (
		srcTex: WebGLTexture,
		dst: RenderTarget,
		dx: number,
		dy: number,
		sigma: number,
	) => {
		blurProg.use();
		bind(4, srcTex);
		gl.uniform1i(blurProg.u.uSrc, 4);
		gl.uniform2f(blurProg.u.uTRes, dst.w, dst.h);
		gl.uniform2f(blurProg.u.uDir, dx / dst.w, dy / dst.h);
		gl.uniform1f(blurProg.u.uSigma, sigma);
		drawQuad(dst);
	};

	const maxThawRadius = Math.hypot(w / 2, h / 2) + 90;
	const interaction = createInteractionSim(w, h);
	const capArr = new Float32Array(64);
	const capPArr = new Float32Array(64);
	const dropArr = new Float32Array(48);
	const dropBArr = new Float32Array(48);

	let grower: ReturnType<typeof createFernGrower> | null = createFernGrower(
		w,
		h,
	);
	let needlesBaked = false;
	let ready = false;
	let rendered = false;
	let disposed = false;
	let done = false;

	const allProgs = [blurProg, needleProg, simProg, hazeProg, compProg];

	const bindIceUniforms = (
		prog: ProgramHandle,
		simRT: RenderTarget,
		thawRadius: number,
	) => {
		bind(4, fernCoverRT.tex);
		gl.uniform1i(prog.u.uFern, 4);
		bind(13, fernTimeRT.tex);
		gl.uniform1i(prog.u.uFernT, 13);
		bind(5, needleRT.tex);
		gl.uniform1i(prog.u.uNeedle, 5);
		bind(6, simRT.tex);
		gl.uniform1i(prog.u.uSim, 6);
		gl.uniform1f(prog.u.uT, elapsed);
		gl.uniform1f(
			prog.u.uHoar,
			0.7 * smoothstep(1.5, 9, elapsed) + 0.3 * smoothstep(9, 50, elapsed),
		);
		gl.uniform2f(prog.u.uDev, W, H);
		gl.uniform4f(prog.u.uThaw, thawRadius, exitElapsed >= 0 ? 1 : 0, 0, 0);
	};

	return {
		frame(dt: number) {
			if (disposed || done) return;

			// 分帧烘焙蕨类霜花与 60° 冰针，完全不阻塞主线程
			if (!ready) {
				if (exitElapsed >= 0) {
					done = true;
					return;
				}
				if (grower && !grower.done) {
					grower.step(performance.now() + 6);
				}
				if (fernProg.ready() && grower) {
					drawFernSegments(grower.take());
				}
				if (!needlesBaked && needleProg.ready()) {
					needleProg.use();
					gl.uniform2f(needleProg.u.uTRes, W, H);
					drawQuad(needleRT);
					needlesBaked = true;
				}
				if (
					grower?.done &&
					needlesBaked &&
					fernProg.ready() &&
					allProgs.every((p) => p.ready())
				) {
					finishFernBaker();
					grower = null;
					ready = true;
				}
				return;
			}

			elapsed += dt;
			if (exitElapsed >= 0) exitElapsed += dt;

			const thawRadius =
				exitElapsed < 0
					? -1000
					: maxThawRadius * (1 - (1 - clamp(exitElapsed / 2.3, 0, 1)) ** 2);

			interaction.step(dt, exitElapsed, thawRadius);

			const exitAlpha =
				exitElapsed < 0 ? 1 : 1 - smoothstep(3.06, 3.6, exitElapsed);
			const mixVal = smoothstep(0, 0.06, elapsed) * exitAlpha;

			// 1. 哈气/擦霜/再冻结模拟 pass
			const prevSim = simRTs[simIdx];
			const nextSim = simRTs[1 - simIdx];
			simProg.use();
			bind(4, prevSim.tex);
			gl.uniform1i(simProg.u.uPrev, 4);
			gl.uniform1f(simProg.u.uDt, dt);
			gl.uniform1f(simProg.u.uRefreeze, exitElapsed < 0 ? 1 : 0);
			gl.uniform4fv(simProg.u.uBreath, interaction.breathU);
			gl.uniform4fv(simProg.u.uFog, interaction.fogU);
			const capCount = Math.min(16, interaction.caps.length / 7);
			for (let i = 0; i < capCount; i++) {
				const off = i * 7;
				capArr.set(
					[
						interaction.caps[off],
						interaction.caps[off + 1],
						interaction.caps[off + 2],
						interaction.caps[off + 3],
					],
					i * 4,
				);
				capPArr.set(
					[
						interaction.caps[off + 4],
						interaction.caps[off + 5],
						interaction.caps[off + 6],
						0,
					],
					i * 4,
				);
			}
			gl.uniform4fv(simProg.u.uCap, capArr);
			gl.uniform4fv(simProg.u.uCapP, capPArr);
			gl.uniform1i(simProg.u.uCapN, capCount);
			drawQuad(nextSim);
			simIdx ^= 1;

			// 2. 霜雾密度 + 双向高斯模糊 pass
			hazeProg.use();
			bindIceUniforms(hazeProg, nextSim, thawRadius);
			gl.uniform2f(hazeProg.u.uTRes, hazeRT0.w, hazeRT0.h);
			drawQuad(hazeRT0);
			runBlur(hazeRT0.tex, hazeRT1, 1, 0, 4);
			runBlur(hazeRT1.tex, hazeRT2, 0, 1, 4);

			// 3. 主合成 pass
			compProg.use();
			bindIceUniforms(compProg, nextSim, thawRadius);
			bind(9, hazeRT2.tex);
			gl.uniform1i(compProg.u.uHaze, 9);
			const { ptr } = interaction;
			gl.uniform2f(
				compProg.u.uPtr,
				ptr.has ? ptr.x : w * 0.5,
				ptr.has ? ptr.y : h * 0.4,
			);
			gl.uniform1f(
				compProg.u.uCast,
				smoothstep(0.4, 7.5, elapsed) *
					(exitElapsed < 0 ? 1 : 1 - smoothstep(0.1, 2.8, exitElapsed)),
			);
			gl.uniform1f(compProg.u.uMix, mixVal);
			gl.uniform1f(
				compProg.u.uWarm,
				exitElapsed < 0
					? 0
					: 0.7 * Math.sin(Math.PI * clamp(exitElapsed / 3.6, 0, 1)),
			);
			gl.uniform1f(
				compProg.u.uWet,
				exitAlpha *
					(exitElapsed < 0 ? 1 : 1 - 0.85 * smoothstep(0.3, 2.6, exitElapsed)),
			);
			gl.uniform4f(
				compProg.u.uExit,
				Math.max(0, exitElapsed),
				2.3,
				maxThawRadius,
				exitElapsed < 0 ? 0 : 1 - smoothstep(2.16, 3.42, exitElapsed),
			);

			const drips = interaction.drips;
			const dropCount = Math.min(12, drips.length);
			for (let i = 0; i < dropCount; i++) {
				const d = drips[i];
				dropArr.set([d.x, d.y, d.r, d.a * exitAlpha], i * 4);
				dropBArr[i * 4] = d.el;
			}
			gl.uniform4fv(compProg.u.uDrop, dropArr);
			gl.uniform4fv(compProg.u.uDropB, dropBArr);
			gl.uniform1i(compProg.u.uDropN, dropCount);

			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, W, H);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			drawQuad(null);
			rendered = true;

			if (exitElapsed >= 3.6 && mixVal <= 0) {
				done = true;
			}
		},
		pointer(kind, x, y, now) {
			interaction.pointer(kind, x, y, now);
		},
		exit() {
			if (exitElapsed >= 0) return;
			exitElapsed = 0;
			interaction.exit();
		},
		get done() {
			return done;
		},
		get elapsed() {
			return elapsed;
		},
		get exiting() {
			return exitElapsed >= 0;
		},
		get rendered() {
			return rendered;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			grower = null;
			if (!gl.isContextLost()) {
				// 销毁前清空默认帧缓冲，避免下次显示 canvas 时闪现上一轮冻结的最后一帧
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.viewport(0, 0, W, H);
				gl.clearColor(0, 0, 0, 0);
				gl.clear(gl.COLOR_BUFFER_BIT);
				gl.flush();
				finishFernBaker();
				for (const p of programs) gl.deleteProgram(p);
				for (const fb of framebuffers) gl.deleteFramebuffer(fb);
				for (const tex of textures) gl.deleteTexture(tex);
				gl.deleteVertexArray(quadVao);
				gl.deleteBuffer(quadBuf);
			}
		},
	};
}

function isDarkMode(): boolean {
	return document.documentElement.classList.contains("dark");
}

function prefersReducedMotion(): boolean {
	return (
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

function hasBlockingOverlay(): boolean {
	const modals = document.querySelectorAll(
		'[role="dialog"], [role="alertdialog"], [aria-modal="true"]',
	);
	for (const el of modals) {
		const rect = el.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) return true;
	}
	return false;
}

function hasPlayingMedia(): boolean {
	const media = document.querySelectorAll("audio, video");
	for (const el of media) {
		if (!(el as HTMLMediaElement).paused) return true;
	}
	return false;
}

let activeFreezeDispose: (() => void) | null = null;

/**
 * 挂载 innei.in 同款「离开/静止缓慢结霜」引擎（仅在页面 load + idle 后动态加载）。
 * - 活跃浏览时零 GPU/RAF 开销，连离屏纹理都不创建
 * - 仅使用单一裸 `<canvas>` 叠加层（无 `overflow: hidden` 容器、无 `backdrop-filter` / `mask-image` 合成器读回层），
 *   全程 `pointer-events: none` + `touch-action: auto`，点击、滚轮、触控板双指滑动、手机触摸滑动与内部滚动容器 100% 原生穿透
 * - 一旦检测到任何滑动/滚动/点击/按键/输入或页面更新，立即停掉 WebGL 多通道循环并用纯合成器 opacity 快速淡出卸载
 */
export function mountPageFreeze(
	partialConfig: Partial<PageFreezeConfig> = {},
): PageFreezeController {
	// 清理可能由 HMR 热更新或重复挂载残留的旧实例与叠加层，杜绝旧节点拦截手势
	if (activeFreezeDispose) {
		const prevDispose = activeFreezeDispose;
		activeFreezeDispose = null;
		prevDispose();
	}
	for (const stale of document.querySelectorAll("[data-page-freeze-overlay]")) {
		stale.remove();
	}

	const config: PageFreezeConfig = {
		...DEFAULT_PAGE_FREEZE_CONFIG,
		...partialConfig,
	};
	const state = createInitialFreezeState();
	let disposed = false;
	let session: FrostSession | null = null;
	let rafId: number | null = null;
	let fastFadeTimer: ReturnType<typeof setTimeout> | null = null;
	let fastFading = false;
	let lastFrameMs = 0;
	let lastActivityMs = performance.now();
	let sessionStartedAtMs = 0;
	let sessionHref = window.location.href;
	let idlePointerPos: { x: number; y: number } | null = null;
	let sessionPointerPos: { x: number; y: number } | null = null;
	let blurTimer: ReturnType<typeof setTimeout> | null = null;
	let domUpdateObserver: MutationObserver | null = null;
	let dark = isDarkMode();

	// 单一裸 Canvas：无 overflow:hidden 裁剪节点、无 backdrop-filter 读回面、无 touch-action 限制，
	// 保证桌面滚轮/触控板与移动端触摸滑动在合成器线程直接穿透到底层滚动容器。
	const canvas = document.createElement("canvas");
	canvas.setAttribute("data-page-freeze-overlay", "");
	canvas.setAttribute("aria-hidden", "true");
	canvas.style.cssText =
		"position:fixed;top:0;left:0;width:100%;height:100%;z-index:9990;display:none;visibility:hidden;opacity:1;pointer-events:none;touch-action:auto;user-select:none;-webkit-user-select:none;";
	canvas.style.setProperty("pointer-events", "none", "important");
	canvas.style.setProperty("touch-action", "auto", "important");
	document.body.appendChild(canvas);

	const clearBlurTimer = () => {
		if (blurTimer !== null) {
			clearTimeout(blurTimer);
			blurTimer = null;
		}
	};

	const clearFastFadeTimer = () => {
		if (fastFadeTimer !== null) {
			clearTimeout(fastFadeTimer);
			fastFadeTimer = null;
		}
		fastFading = false;
	};

	const stopDomUpdateObserver = () => {
		if (domUpdateObserver) {
			domUpdateObserver.disconnect();
			domUpdateObserver = null;
		}
	};

	const endSession = () => {
		stopDomUpdateObserver();
		clearFastFadeTimer();
		if (rafId !== null) {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
		if (session) {
			try {
				session.dispose();
			} catch {
				// 忽略 WebGL 上下文已丢失时的清理异常
			}
			session = null;
		}
		canvas.style.transition = "";
		canvas.style.opacity = "1";
		canvas.style.visibility = "hidden";
		canvas.style.display = "none";
		state.stage = "reading";
		state.progress = 0;
		state.exitElapsed = 0;
		state.elapsed = 0;
		sessionPointerPos = null;
		lastActivityMs = performance.now();
	};

	/** 手动调用 thaw() 时使用着色器水珠融化动画 */
	const requestShaderExit = () => {
		if (!session || session.exiting || fastFading) return;
		stopDomUpdateObserver();
		state.stage = "exiting";
		session.exit();
	};

	/**
	 * 真实用户交互（滑动/滚动/点击/移鼠/按键）或页面更新时：
	 * 立即停止 WebGL 多通道 FBO 渲染循环（零 GPU 抢占，不拖慢页面滑动帧率），
	 * 仅保留最后一帧纹理交由浏览器合成器做极轻量的 opacity 淡出后彻底隐藏。
	 */
	const dismissOnInteraction = (fadeMs = 220) => {
		if (!session || fastFading) return;
		stopDomUpdateObserver();
		if (rafId !== null) {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
		fastFading = true;
		state.stage = "exiting";
		canvas.style.transition = `opacity ${fadeMs}ms ease-out`;
		canvas.style.opacity = "0";
		fastFadeTimer = setTimeout(() => {
			endSession();
		}, fadeMs + 20);
	};

	const startDomUpdateObserver = () => {
		stopDomUpdateObserver();
		if (typeof MutationObserver === "undefined" || !document.body) return;
		domUpdateObserver = new MutationObserver((mutations) => {
			if (!session || session.exiting || fastFading) return;
			for (const m of mutations) {
				if (m.target === canvas) continue;
				const onlySelf =
					m.type === "childList" &&
					m.addedNodes.length + m.removedNodes.length > 0 &&
					[...m.addedNodes, ...m.removedNodes].every((node) => node === canvas);
				if (onlySelf) continue;
				dismissOnInteraction(240);
				return;
			}
		});
		domUpdateObserver.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
		});
	};

	const tick = (nowMs: number) => {
		rafId = null;
		if (disposed || !session || fastFading) return;
		if (document.visibilityState !== "visible") {
			endSession();
			return;
		}
		if (!session.exiting && window.location.href !== sessionHref) {
			dismissOnInteraction(180);
			return;
		}
		const dt = Math.min(0.08, Math.max(0, (nowMs - lastFrameMs) / 1000));
		lastFrameMs = nowMs;

		try {
			session.frame(dt);
		} catch {
			endSession();
			return;
		}

		if (session.rendered && canvas.style.visibility !== "visible") {
			canvas.style.visibility = "visible";
		}

		state.elapsed = session.elapsed;
		state.progress = session.exiting
			? clamp(1 - state.exitElapsed / 3.6, 0, 1)
			: clamp(session.elapsed / 12, 0, 1);

		if (session.exiting) {
			state.stage = "exiting";
			state.exitElapsed += dt;
		} else if (session.elapsed >= 6) {
			state.stage = "immersed";
		} else {
			state.stage = "entering";
		}

		if (session.done) {
			endSession();
			return;
		}

		rafId = requestAnimationFrame(tick);
	};

	const startSession = (initialTimeSec = 0) => {
		if (disposed || session || prefersReducedMotion()) return;
		if (document.visibilityState !== "visible") return;

		const w = document.documentElement.clientWidth || window.innerWidth;
		const h = document.documentElement.clientHeight || window.innerHeight;
		if (w <= 0 || h <= 0) return;

		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const next = createFrostSession(
			canvas,
			w,
			h,
			dpr,
			() => dark,
			initialTimeSec,
		);
		if (!next) return;

		clearFastFadeTimer();
		session = next;
		sessionStartedAtMs = performance.now();
		sessionHref = window.location.href;
		sessionPointerPos = null;
		state.stage = initialTimeSec >= 6 ? "immersed" : "entering";
		state.elapsed = initialTimeSec;
		state.exitElapsed = 0;
		canvas.style.transition = "";
		canvas.style.opacity = "1";
		// 在离屏烘焙完成并真正绘制出第一帧之前保持隐藏，避免复用 canvas 时闪现旧帧
		canvas.style.visibility = "hidden";
		canvas.style.display = "block";
		startDomUpdateObserver();
		lastFrameMs = performance.now();
		rafId = requestAnimationFrame(tick);
	};

	const handleScrollOrSwipe = () => {
		if (disposed) return;
		clearBlurTimer();
		lastActivityMs = performance.now();
		if (session && !fastFading) {
			dismissOnInteraction(120);
		}
	};

	const handleAnyUserAction = () => {
		if (disposed) return;
		clearBlurTimer();
		lastActivityMs = performance.now();
		if (session && !fastFading) {
			dismissOnInteraction(220);
		}
	};

	const onPointerMove = (e: PointerEvent) => {
		if (disposed) return;
		if (session) {
			if (!fastFading) {
				const prev = sessionPointerPos;
				sessionPointerPos = { x: e.clientX, y: e.clientY };
				if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 4) {
					handleAnyUserAction();
				}
			}
			return;
		}
		const prev = idlePointerPos;
		idlePointerPos = { x: e.clientX, y: e.clientY };
		if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > 2) {
			lastActivityMs = performance.now();
			clearBlurTimer();
		}
	};

	const scrollEvents = ["wheel", "scroll", "touchstart", "touchmove"] as const;
	const actionEvents = [
		"pointerdown",
		"mousedown",
		"click",
		"touchend",
		"keydown",
		"input",
		"compositionstart",
		"paste",
		"focusin",
		"popstate",
		"hashchange",
	] as const;

	for (const evt of scrollEvents) {
		window.addEventListener(evt, handleScrollOrSwipe, {
			passive: true,
			capture: true,
		});
	}
	// 捕获内部局部滚动容器（如 /chat 消息列表、侧栏会话列表）的 scroll 事件（scroll 不冒泡）
	document.addEventListener("scroll", handleScrollOrSwipe, {
		passive: true,
		capture: true,
	});
	for (const evt of actionEvents) {
		window.addEventListener(evt, handleAnyUserAction, {
			passive: true,
			capture: true,
		});
	}
	window.addEventListener("pointermove", onPointerMove, {
		passive: true,
		capture: true,
	});

	const onResize = () => {
		if (session) endSession();
	};
	const onWebglLost = (e: Event) => {
		e.preventDefault();
		endSession();
	};

	const onVisibilityChange = () => {
		if (disposed) return;
		if (document.visibilityState === "hidden") {
			state.hiddenAtMs = Date.now();
			clearBlurTimer();
			if (session) endSession();
			return;
		}
		const hiddenAt = state.hiddenAtMs;
		state.hiddenAtMs = null;
		if (hiddenAt !== null) {
			const awayMs = Date.now() - hiddenAt;
			if (
				awayMs >= config.hiddenFreezeThresholdMs &&
				!hasBlockingOverlay() &&
				!hasPlayingMedia() &&
				!isEditableElement(document.activeElement)
			) {
				const presetTime = clamp(
					2.8 + ((awayMs - config.hiddenFreezeThresholdMs) / 1000) * 0.45,
					2.8,
					12,
				);
				startSession(presetTime);
				return;
			}
		}
		lastActivityMs = performance.now();
	};

	const onWindowBlur = () => {
		if (disposed || session || document.visibilityState !== "visible") return;
		clearBlurTimer();
		blurTimer = setTimeout(() => {
			blurTimer = null;
			if (
				!disposed &&
				!session &&
				!document.hasFocus() &&
				document.visibilityState === "visible" &&
				!hasBlockingOverlay() &&
				!hasPlayingMedia() &&
				!isEditableElement(document.activeElement)
			) {
				startSession(0);
			}
		}, config.blurDelayMs);
	};

	const onWindowFocus = () => {
		clearBlurTimer();
		lastActivityMs = performance.now();
		if (
			session &&
			!fastFading &&
			performance.now() - sessionStartedAtMs > 150
		) {
			dismissOnInteraction(220);
		}
	};

	window.addEventListener("resize", onResize, { passive: true });
	window.addEventListener("blur", onWindowBlur);
	window.addEventListener("focus", onWindowFocus);
	document.addEventListener("visibilitychange", onVisibilityChange);
	canvas.addEventListener("webglcontextlost", onWebglLost);

	const themeObserver = new MutationObserver(() => {
		const nextDark = isDarkMode();
		if (nextDark !== dark) {
			dark = nextDark;
			if (session && !fastFading) {
				dismissOnInteraction(220);
			}
		}
	});
	themeObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});

	const checkInterval = window.setInterval(() => {
		if (disposed || session || prefersReducedMotion()) return;
		if (document.visibilityState !== "visible") return;
		if (performance.now() - lastActivityMs < config.idleTimeoutMs) return;
		if (
			hasBlockingOverlay() ||
			hasPlayingMedia() ||
			isEditableElement(document.activeElement)
		) {
			return;
		}
		startSession(0);
	}, 1000);

	const controller: PageFreezeController = {
		freeze: (initialTimeSec = 0) => {
			clearBlurTimer();
			if (session) endSession();
			startSession(Math.max(0, initialTimeSec));
		},
		thaw: () => {
			requestShaderExit();
		},
		getState: () => ({ ...state }),
		dispose: () => {
			if (disposed) return;
			disposed = true;
			clearBlurTimer();
			stopDomUpdateObserver();
			clearFastFadeTimer();
			window.clearInterval(checkInterval);
			endSession();
			themeObserver.disconnect();
			for (const evt of scrollEvents) {
				window.removeEventListener(evt, handleScrollOrSwipe, { capture: true });
			}
			document.removeEventListener("scroll", handleScrollOrSwipe, {
				capture: true,
			});
			for (const evt of actionEvents) {
				window.removeEventListener(evt, handleAnyUserAction, { capture: true });
			}
			window.removeEventListener("pointermove", onPointerMove, {
				capture: true,
			});
			window.removeEventListener("resize", onResize);
			window.removeEventListener("blur", onWindowBlur);
			window.removeEventListener("focus", onWindowFocus);
			document.removeEventListener("visibilitychange", onVisibilityChange);
			canvas.removeEventListener("webglcontextlost", onWebglLost);
			canvas.remove();
			if (activeFreezeDispose === controller.dispose) {
				activeFreezeDispose = null;
			}
			if (window.__galzyPageFreeze) {
				delete window.__galzyPageFreeze;
			}
		},
	};

	activeFreezeDispose = controller.dispose;
	window.__galzyPageFreeze = {
		freeze: controller.freeze,
		thaw: controller.thaw,
		getState: controller.getState,
	};

	return controller;
}
