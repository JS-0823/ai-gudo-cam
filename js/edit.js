// 필름 색감 보정 — WebGL 셰이더로 폰 안에서 계산 (원본은 IndexedDB 에 따로 보관해서 언제든 되돌리기)
// 프리셋 값 출처: peva3/EmulsionPresets (MIT) 의 Lightroom 값 → 이 엔진 단위로 그대로 사용
import { putPhoto, addRecipe, deleteRecipe, listRecipes, renameRecipe } from './store.js';
import { ask } from './ui.js';

export const PRESETS = [
  { id: 'portra400', label: '따뜻한 인물 · Portra 400', exposure: 0.50, contrast: -7.5, highlights: -55, shadows: 32, whites: -2, blacks: 12, hsl: { hO: -3, hY: -8, hG: -15, hB: -5, sO: -5, sG: -22.5, sB: -15, lO: 15, lB: -10 }, grade: { shadowH: 210, shadowS: 8, highH: 45, highS: 12 }, grain: 28 },
  { id: 'gold200', label: '황금빛 일상 · Gold 200', exposure: 0.15, contrast: -5, highlights: -50, shadows: 27.5, whites: -20, blacks: 20, hsl: { hR: 7.5, hO: -2.5, hY: -12.5, hG: -22.5, hB: -10, sR: 10, sO: 15, sY: 20, sG: -15, sB: -15, lO: 15, lB: -10 }, grade: { shadowH: 207.5, shadowS: 17.5, highH: 50, highS: 15 }, grain: 35 },
  { id: 'ektar100', label: '선명한 여행 · Ektar 100', exposure: 0.15, contrast: 32, highlights: -30, shadows: 22, whites: 8, blacks: -19, saturation: 5, hsl: { hR: 10, hO: -2.5, hG: -17.5, sR: 21, sO: 17.5, sY: 16, sG: 25, sB: 17.5, lO: -5, lB: -15 }, grade: { shadowH: 210, shadowS: 9, highH: 45, highS: 5 }, grain: 5 },
  { id: 'classic_chrome', label: '차분한 스냅 · Classic Chrome', exposure: 0, contrast: 22, highlights: -50, shadows: -22, blacks: -22, vibrance: -2.5, saturation: -7.5, hsl: { hO: 2.5, hG: -20, hB: -7.5, sR: -22.5, sO: -15, sG: -30, sB: -26, lO: -10, lB: -17.5 }, grade: { shadowH: 212, shadowS: 8, highH: 50, highS: 4.5 }, grain: 22.5 },
  { id: 'classic_neg', label: '빈티지 감성 · Classic Neg', exposure: 0.15, contrast: 24, highlights: -38, shadows: 15, blacks: -5, saturation: 5, hsl: { hR: 24, hG: -19, hB: -19, sR: -29, sO: -14, sY: -34, sG: -19, sB: -14, lO: 5 }, grade: { shadowH: 160, shadowS: 19, highH: 330, highS: 9.5 }, grain: 39 },
  { id: 'pro400h', label: '청량 파스텔 · Pro 400H', exposure: 0.48, contrast: -19, highlights: -50, shadows: 33, whites: -5, blacks: -15, hsl: { hG: -20, hB: -5, sO: -15, sG: -24, sB: -18, lO: 10 }, grade: { shadowH: 190, shadowS: 8, highH: 45, highS: 5 }, grain: 21 },
];
// 세부 조정 — 아이폰 사진 앱 보정 항목 전부 (같은 순서·이름). [키, 이름, 최솟값] (선명도·정의·노이즈 감소는 0~100)
export const ZERO = () => ({ ...ZERO_ADJ });
export const ADJ_KEYS = [
  ['exposure', '노출', -100], ['brilliance', '휘도', -100], ['highlights', '하이라이트', -100], ['shadows', '그림자', -100],
  ['contrast', '대비', -100], ['brightness', '밝기', -100], ['blackpoint', '블랙 포인트', -100],
  ['saturation', '채도', -100], ['vibrance', '색 선명도', -100], ['warmth', '따뜻함', -100], ['tint', '색조', -100],
  ['sharpness', '선명하게', 0], ['definition', '명료도', 0], ['noise', '노이즈 감소', 0], ['vignette', '비네팅', -100],
  ['grain', '필름 그레인', 0],
];
export const ADJ_GROUPS = [['빛', ['exposure', 'brilliance', 'highlights', 'shadows', 'contrast', 'brightness', 'blackpoint']],
  ['색', ['saturation', 'vibrance', 'warmth', 'tint']], ['디테일', ['sharpness', 'definition', 'noise', 'vignette', 'grain']]];
// 항목별 아이콘 (아이폰 사진 앱처럼 원 안의 간단한 기호)
const I = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const ADJ_ICONS = {
  auto: I('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18 16l.7 1.8 1.8.7-1.8.7L18 21l-.7-1.8-1.8-.7 1.8-.7z"/>'),
  exposure: I('<circle cx="12" cy="12" r="8"/><path d="M8 9.5h4M10 7.5v4M12.5 15h4"/>'),
  brilliance: I('<circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 0 1 0 14z" class="fill"/>'),
  highlights: I('<circle cx="12" cy="12" r="7"/><path d="M6 9h12M5.3 12h13.4M6 15h12" opacity=".0"/><path d="M12 5a7 7 0 0 1 6.6 4.7H5.4A7 7 0 0 1 12 5z" class="fill"/>'),
  shadows: I('<circle cx="12" cy="12" r="7"/><path d="M5.4 14.3h13.2A7 7 0 0 1 12 19a7 7 0 0 1-6.6-4.7z" class="fill"/>'),
  contrast: I('<circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 0 0 0 14z" class="fill"/>'),
  brightness: I('<circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M6 18l1.4-1.4M16.6 7.4L18 6"/>'),
  blackpoint: I('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3.5" class="fill"/>'),
  saturation: I('<circle cx="9.5" cy="10" r="4.5"/><circle cx="14.5" cy="10" r="4.5"/><circle cx="12" cy="14.5" r="4.5"/>'),
  vibrance: I('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1.2" class="fill"/>'),
  warmth: I('<path d="M10 14.5V5.5a2 2 0 0 1 4 0v9a3.5 3.5 0 1 1-4 0z"/><path d="M12 9v7"/>'),
  tint: I('<path d="M12 4s5.5 6 5.5 9.5a5.5 5.5 0 0 1-11 0C6.5 10 12 4 12 4z"/>'),
  sharpness: I('<path d="M12 4l8 15H4z"/>'),
  definition: I('<path d="M12 4l8 15H4z"/><path d="M12 4v15" /><path d="M12 4l8 15h-8z" class="fill"/>'),
  noise: I('<circle cx="7" cy="7" r="1.2" class="fill"/><circle cx="12" cy="7" r="1.2" class="fill"/><circle cx="17" cy="7" r="1.2" class="fill"/><circle cx="7" cy="12" r="1.2" class="fill"/><circle cx="12" cy="12" r="1.2" class="fill"/><circle cx="17" cy="12" r="1.2" class="fill"/><circle cx="7" cy="17" r="1.2" class="fill"/><circle cx="12" cy="17" r="1.2" class="fill"/><circle cx="17" cy="17" r="1.2" class="fill"/>'),
  vignette: I('<rect x="4" y="5" width="16" height="14" rx="2"/><ellipse cx="12" cy="12" rx="5" ry="4"/>'),
  grain: I('<circle cx="7" cy="8" r="1" class="fill"/><circle cx="13" cy="6.5" r="1.3" class="fill"/><circle cx="17.5" cy="10" r=".9" class="fill"/><circle cx="9.5" cy="12.5" r="1.4" class="fill"/><circle cx="15" cy="14" r="1.1" class="fill"/><circle cx="6.5" cy="17" r="1.2" class="fill"/><circle cx="11.5" cy="18" r=".9" class="fill"/><circle cx="17" cy="18" r="1.3" class="fill"/>'),
};
/** 세부 조정 슬라이더 묶음 HTML (편집 화면 · 레시피 만들기 공통) */
export function adjSlidersHtml(rowClass) {
  const by = Object.fromEntries(ADJ_KEYS.map(a => [a[0], a]));
  return ADJ_GROUPS.map(([g, keys]) => `<div class="adj-group"><span class="label adj-label">${g}</span>${keys.map(k => { const [, n, min] = by[k];
    return `<label class="${rowClass}"><span>${n}</span><input type="range" min="${min}" max="100" step="1" value="0" data-k="${k}" /><b data-v="${k}">0</b></label>`; }).join('')}</div>`).join('');
}
const ZERO_ADJ = Object.fromEntries(ADJ_KEYS.map(([k]) => [k, 0]));
const BANDS = ['R', 'O', 'Y', 'G', 'A', 'B', 'P', 'M'];
const BAND_HUE = [0, 30, 60, 120, 180, 220, 275, 320, 360];
const DEFAULT_STRENGTH = 80;

const clamp = (v, a = -100, b = 100) => Math.min(b, Math.max(a, v));
const aiBase = e => e ? { exposure: e.exposure / 100, contrast: e.contrast, highlights: e.highlights, shadows: e.shadows, saturation: e.saturation, temp: e.warmth } : {};

/** look { preset: 'clean'|'ai'|프리셋id, strength 0~100, adj{6}, base?, recipe? } → 셰이더 값
 *  base: 내 레시피가 "AI 추천"으로 저장됐을 때의 값 스냅숏 (다른 사진에도 같은 색감이 나오게) */
export function buildParams(look, aiEdit) {
  const base = look.base || (look.preset === 'ai' ? aiBase(aiEdit) : PRESETS.find(p => p.id === look.preset) || {});
  const k = look.strength / 100, a = { ...ZERO_ADJ, ...look.adj };
  const b = key => (base[key] || 0) * k, hsl = base.hsl || {}, gr = base.grade || {};
  const band = ch => { const v = BANDS.map(n => (hsl[ch + n] || 0) * k); return [...v, v[0]]; };
  return {
    ev: b('exposure') + a.exposure / 100,
    contrast: clamp(b('contrast') + a.contrast), highlights: clamp(b('highlights') + a.highlights), shadows: clamp(b('shadows') + a.shadows),
    whites: b('whites'), blacks: b('blacks'), saturation: clamp(b('saturation') + a.saturation),
    temp: clamp(b('temp') + a.warmth),
    vibrance: b('vibrance') + a.vibrance,
    bri: a.brilliance / 100, brt: a.brightness / 100, bp: a.blackpoint / 100, tint: a.tint / 100,
    shp: a.sharpness / 100, dfn: a.definition / 100, nr: a.noise / 100, vig: a.vignette / 100,
    hue: band('h'), sat: band('s'), lum: band('l'),
    shadowH: gr.shadowH || 0, shadowS: (gr.shadowS || 0) * k, highH: gr.highH || 0, highS: (gr.highS || 0) * k,
    grain: (base.grain || 0) * k + a.grain,
  };
}
export const isIdentity = look => !look || ((look.preset === 'clean' || look.strength === 0) && ADJ_KEYS.every(([key]) => !(look.adj?.[key])));

// ---------------- 내 레시피 ↔ 사진 (편집 화면 · 사진 뷰어 · 일괄 적용 공통) ----------------
export const presetName = id => id === 'clean' ? '원본' : id === 'ai' ? 'AI 추천' : (PRESETS.find(p => p.id === id)?.label.split(' · ')[1] || id);
export const recipeSub = r => `${presetName(r.preset)}${r.preset === 'clean' ? '' : ` · ${r.strength}%`}`;
/** 저장된 레시피 → 사진에 적용할 look */
export const recipeLook = r => ({ preset: r.preset, strength: r.strength, adj: { ...ZERO_ADJ, ...r.adj }, recipe: r.id, ...(r.base ? { base: r.base } : {}) });
/** 지금 보정값(look) → 저장할 레시피. AI 추천은 사진마다 값이 달라서 그 순간의 값을 같이 담아요 */
export function makeRecipe(name, look, photo) {
  const r = { name, preset: look.preset, strength: look.strength, adj: { ...ZERO_ADJ, ...look.adj } };
  const base = look.base || (look.preset === 'ai' ? aiBase(photo.edit) : null);
  if (base) r.base = base;
  return r;
}
/** 레시피 저장 기본 이름 제안 */
export const suggestName = (look, photo) => look.recipe ? '' : look.preset === 'clean' ? '내 보정' : look.preset === 'ai'
  ? (photo.edit?.style || 'AI 추천') : PRESETS.find(p => p.id === look.preset)?.label.split(' · ')[0] || '';
/** 사진 한 장에 look 적용 (원본은 photo.original 에 보존, 전체 해상도로 다시 계산해서 저장) */
export async function applyLook(photo, look) {
  const orig = photo.original || photo.blob;
  if (isIdentity(look)) { photo.blob = orig; photo.original = null; photo.look = null; }
  else { photo.blob = await renderBlob(orig, look, photo.edit); photo.original = orig; photo.look = look; }
  await putPhoto(photo);
  return photo;
}

// ---------------- WebGL 엔진 ----------------
const VS = `attribute vec2 p; varying vec2 v; void main(){ v = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }`;
const FS = `precision highp float;
varying vec2 v;
uniform sampler2D img;
uniform vec2 res;
uniform float ev, ct, hi, sh, wh, bl, sat, vib, temp, grain, seed;
uniform float bri, brt, bp, tint, shp, dfn, nr, vig;
uniform float C[9], H[9], S[9], L[9];
uniform vec3 shT, hiT; uniform float shA, hiA;
const vec3 LW = vec3(.2126, .7152, .0722);
vec3 rgb2hsv(vec3 c){ vec4 K = vec4(0., -1./3., 2./3., -1.); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); float e = 1e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6. * d + e)), d / (q.x + e), q.x); }
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1., 2./3., 1./3.)) * 6. - 3.); return c.z * mix(vec3(1.), clamp(p - 1., 0., 1.), c.y); }
float tone(float x){
  x = clamp(x, 0., 1.);
  x += sh * pow(1. - x, 3.) * x * 1.6;              // 그림자
  x += hi * pow(x, 3.) * (1. - x) * 1.6;            // 하이라이트
  x += wh * smoothstep(.55, 1., x) * .12;           // 흰색 계열
  x += bl * (1. - smoothstep(0., .45, x)) * .10;    // 검정 계열
  x += bri * ((1. - x) * (1. - x) * x * .9 - x * x * (1. - x) * .45);   // 휘도: 어두운 곳 올리고 밝은 곳 눌러서 디테일
  x = (x - .5) * (1. + ct * .6) + .5;               // 대비
  x = pow(clamp(x, 0., 1.), exp2(-brt * .7));        // 밝기 (중간톤)
  float b0 = bp * .12; x = (x - b0) / (1. - b0);    // 블랙 포인트
  return clamp(x, 0., 1.);
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
void main(){
  vec3 c = texture2D(img, v).rgb;
  float gs = max(1., max(res.x, res.y) / 1600.);
  if (shp > 0. || nr > 0. || dfn > 0.) {
    vec2 px = gs / res;
    vec3 sum = vec3(0.); float wsum = 0.; vec3 nb = vec3(0.);
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {   // 3×3 이웃
      if (i == 0 && j == 0) continue;
      vec3 s = texture2D(img, v + vec2(float(i), float(j)) * px).rgb;
      nb += s;
      float w = exp(-dot(s - c, s - c) * 60.);                        // 노이즈 감소: 비슷한 색만 섞기 (윤곽 보존)
      sum += s * w; wsum += w;
    }
    nb /= 8.;
    if (nr > 0.) c = mix(c, (c + sum) / (1. + wsum), nr * .85);
    if (shp > 0.) c += (c - nb) * shp * 1.6;                            // 선명도
    if (dfn > 0.) {                                                     // 정의: 넓은 범위 국소 대비
      vec3 wide = vec3(0.);
      for (int k = 0; k < 8; k++) { float a = float(k) * .785398; wide += texture2D(img, v + vec2(cos(a), sin(a)) * px * 14.).rgb; }
      wide /= 8.;
      float yc = dot(c, LW), yw = dot(wide, LW);
      c += (yc - yw) * dfn * .9 * (1. - abs(yc - .5) * 1.2);
    }
    c = clamp(c, 0., 1.);
  }
  c = pow(pow(c, vec3(2.2)) * exp2(ev), vec3(1. / 2.2));            // 노출 (스톱)
  c += vec3(.07, .018, -.07) * temp;                                  // 따뜻함
  c += vec3(.035, -.05, .035) * tint;                                 // 색조 (- 초록 / + 마젠타)
  c = vec3(tone(c.r), tone(c.g), tone(c.b));
  vec3 h = rgb2hsv(clamp(c, 0., 1.));
  float deg = h.x * 360., hs = 0., ss = 0., ls = 0.;
  for (int i = 0; i < 8; i++) {                                      // 색상별 HSL (이웃 색과 부드럽게 섞기)
    if (deg >= C[i] && deg < C[i + 1]) { float t = (deg - C[i]) / (C[i + 1] - C[i]);
      hs = mix(H[i], H[i + 1], t); ss = mix(S[i], S[i + 1], t); ls = mix(L[i], L[i + 1], t); }
  }
  h.x = fract((deg + hs * .3) / 360. + 1.);
  h.y *= max(0., 1. + ss / 100.);
  h.z *= 1. + ls / 100. * .35 * h.y;
  h.y *= max(0., 1. + sat / 100.);
  h.y *= 1. + vib / 100. * (1. - h.y) * 1.2;
  c = hsv2rgb(vec3(h.x, clamp(h.y, 0., 1.), h.z));
  float y = dot(c, LW);
  c += (shT - dot(shT, LW)) * shA * .6 * pow(1. - y, 2.);             // 스플릿 톤: 그림자
  c += (hiT - dot(hiT, LW)) * hiA * .6 * pow(y, 2.);                  // 스플릿 톤: 하이라이트
  vec2 q = (v - .5) * vec2(res.x / max(res.x, res.y), res.y / max(res.x, res.y)) * 2.;
  float vf = smoothstep(.35, 1.15, length(q));                         // 비네트 (+ 어둡게 / - 밝게)
  c = vig > 0. ? c * (1. - vig * .7 * vf) : c + (1. - c) * (-vig) * .55 * vf;
  c += (hash(floor(gl_FragCoord.xy / gs)) - .5) * grain * .1 * (1. - abs(y - .5) * 1.4);   // 필름 입자
  gl_FragColor = vec4(clamp(c, 0., 1.), 1.);
}`;
const hueRGB = deg => { const f = n => { const k = (n + deg / 60) % 6; return 1 - Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)]; };

export class FilmEngine {
  constructor(canvas = document.createElement('canvas')) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) return;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = this.pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.u = n => gl.getUniformLocation(pr, n);
    gl.uniform1fv(this.u('C'), BAND_HUE);
    this.max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }
  get ok() { return Boolean(this.gl && this.pr); }
  /** src(이미지·캔버스) 를 w×h 로 올리기 */
  setSource(src, w, h) {
    const gl = this.gl;
    this.w = w; this.h = h;
    this.canvas.width = w; this.canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
  }
  release() {
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));
    this.canvas.width = this.canvas.height = 1;
  }
  /** scale < 1: 끄는 동안 낮은 해상도로 그려서 부드럽게 (텍스처는 그대로, 그리는 픽셀만 줄이기) */
  render(P, scale = 1) {
    const { gl, u } = this;
    if (this.w) {
      const w = Math.max(1, Math.round(this.w * scale)), h = Math.max(1, Math.round(this.h * scale));
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; gl.viewport(0, 0, w, h); }
    }
    gl.uniform2f(u('res'), this.canvas.width, this.canvas.height);
    for (const [n, val] of [['ev', P.ev], ['ct', P.contrast / 100], ['hi', P.highlights / 100], ['sh', P.shadows / 100], ['wh', P.whites / 100], ['bl', P.blacks / 100],
      ['sat', P.saturation], ['vib', P.vibrance], ['bri', P.bri], ['brt', P.brt], ['bp', P.bp], ['tint', P.tint], ['shp', P.shp], ['dfn', P.dfn], ['nr', P.nr], ['vig', P.vig], ['temp', P.temp / 100], ['grain', P.grain / 100], ['seed', 3.17], ['shA', P.shadowS / 100], ['hiA', P.highS / 100]]) gl.uniform1f(u(n), val);
    gl.uniform1fv(u('H'), P.hue); gl.uniform1fv(u('S'), P.sat); gl.uniform1fv(u('L'), P.lum);
    gl.uniform3fv(u('shT'), hueRGB(P.shadowH)); gl.uniform3fv(u('hiT'), hueRGB(P.highH));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

// WebGL 이 없을 때: 캔버스로 노출·톤·채도·따뜻함만 (가벼운 대체 경로)
function renderCPU(src, w, h, P, out) {
  out.width = w; out.height = h;
  const ctx = out.getContext('2d'); ctx.drawImage(src, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h), d = img.data, lut = new Float32Array(256);
  const ex = 2 ** P.ev, s = P.shadows / 100, hi = P.highlights / 100, ct = 1 + P.contrast / 100 * 0.6;
  for (let i = 0; i < 256; i++) {
    let x = Math.min(1, (i / 255) ** 2.2 * ex) ** (1 / 2.2);
    x += s * (1 - x) ** 3 * x * 1.6; x += hi * x ** 3 * (1 - x) * 1.6;
    x += P.bri * ((1 - x) ** 2 * x * 0.9 - x * x * (1 - x) * 0.45); x = (x - 0.5) * ct + 0.5;
    x = Math.min(1, Math.max(0, x)) ** (2 ** (-P.brt * 0.7)); const b0 = P.bp * 0.12; x = (x - b0) / (1 - b0);
    lut[i] = Math.min(1, Math.max(0, x)) * 255;
  }
  const sat = 1 + P.saturation / 100 + P.vibrance / 200, t = P.temp / 100 * 18, tn = P.tint * 10;
  for (let i = 0; i < d.length; i += 4) {
    let r = lut[d[i]], g = lut[d[i + 1]], b = lut[d[i + 2]];
    const y = r * 0.299 + g * 0.587 + b * 0.114;
    d[i] = y + (r - y) * sat + t; d[i + 1] = y + (g - y) * sat + t * 0.25 - tn; d[i + 2] = y + (b - y) * sat - t + tn * 0.7;
  }
  ctx.putImageData(img, 0, 0);
}

/** 자동 보정값 계산 (64px 로 줄여서 밝기 분포·채도 보기) */
function autoAdjust(src) {
  const c = document.createElement('canvas'); const k = 64 / Math.max(src.width, src.height);
  c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k));
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data, ys = [];
  let satSum = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255, mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
    ys.push(0.2126 * r + 0.7152 * gg + 0.0722 * b); satSum += mx ? (mx - mn) / mx : 0;
  }
  ys.sort((a, b) => a - b);
  const q = t => ys[Math.min(ys.length - 1, Math.floor(t * ys.length))];
  const p2 = q(0.02), p10 = q(0.1), p50 = q(0.5), p90 = q(0.9), p98 = q(0.98), sat = satSum / ys.length;
  const r = v => Math.round(clamp(v));
  return {
    exposure: r((0.46 - p50) * 110),
    brilliance: r(p90 - p10 < 0.55 ? 18 : 8),
    highlights: r(p98 > 0.96 ? -35 : p98 > 0.9 ? -15 : 0),
    shadows: r(p10 < 0.08 ? 30 : p10 < 0.15 ? 15 : 0),
    contrast: r(p90 - p10 < 0.5 ? 12 : 0),
    blackpoint: r(p2 > 0.05 ? Math.min(25, p2 * 200) : 0),
    vibrance: r(sat < 0.25 ? 25 : sat < 0.4 ? 12 : 0),
  };
}

let exportEngine;
/** 원본 사진 전체 해상도로 보정 → JPEG */
export async function renderBlob(blob, look, aiEdit) {
  const bmp = await createImageBitmap(blob);
  try {
    const P = buildParams(look, aiEdit);
    exportEngine ??= new FilmEngine();
    let w = bmp.width, h = bmp.height;
    if (exportEngine.ok) {
      const k = Math.min(1, exportEngine.max / Math.max(w, h));
      w = Math.round(w * k); h = Math.round(h * k);
      // ImageBitmap 은 WebGL 에서 UNPACK_FLIP_Y 가 무시돼서 위아래가 뒤집혀요 → 항상 캔버스로 거쳐서 올리기
      const src = scaled(bmp, w, h);
      exportEngine.setSource(src, w, h);
      src.width = src.height = 0;
      try {
        if (exportEngine.gl.drawingBufferWidth === w) {
          exportEngine.render(P);
          return await new Promise(r => exportEngine.canvas.toBlob(r, 'image/jpeg', 0.92));
        }
      } finally { exportEngine.release(); }      // iOS: 큰 GPU 메모리를 바로 돌려줘서 카메라 영상이 안 멈추게
    }
    const c = document.createElement('canvas');
    renderCPU(bmp, bmp.width, bmp.height, P, c);
    try { return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92)); } finally { c.width = c.height = 0; }
  } finally { bmp.close?.(); }
}
function scaled(src, w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, w, h);
  return c;
}

/** 작은 미리보기 렌더러 (레시피 만들기 패널용): set(이미지/캔버스) → draw(look) */
export function previewRenderer(canvas) {
  let engine = null, src = null;
  try { engine = new FilmEngine(canvas); if (!engine.ok) engine = null; } catch { engine = null; }
  return {
    set(img, side = 900) {
      const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
      const k = Math.min(1, side / Math.max(w0, h0));
      src = scaled(img, Math.round(w0 * k), Math.round(h0 * k));
      if (engine) engine.setSource(src, src.width, src.height);
    },
    draw(look) {
      if (!src) return;
      const P = buildParams(look && !isIdentity(look) ? look : { preset: 'clean', strength: 0, adj: ZERO_ADJ }, null);
      if (engine) engine.render(P); else renderCPU(src, src.width, src.height, P, canvas);
    },
    release() { if (engine) engine.release(); if (src) src.width = src.height = 0; src = null; },
  };
}

// ---------------- 미리보기 편집기 (원탭 프리셋 · 강도 · 원본↔보정 비교 · 세부 조정) ----------------
const $ = id => document.getElementById(id);
const PREVIEW_SIDE = 1600;

export function setupLookEditor({ onCommit, toast }) {
  const cmp = $('cmp'), img = $('preview-img'), cv = $('edit-canvas'), handle = $('cmp-handle');
  const strength = $('strength'), dials = $('adj-dials'), range = $('adj-range');
  let engine = null;
  try { engine = new FilmEngine(cv); if (!engine.ok) engine = null; } catch (e) { console.warn(e); engine = null; }
  const st = { photo: null, orig: null, look: null, src: null, url: null, raf: 0, timer: 0, chain: Promise.resolve(), busy: 0, ver: 0, x: 50, recipes: [] };
  const loadRecipes = async () => { try { st.recipes = await listRecipes(); } catch (e) { console.warn(e); st.recipes = []; } if (st.photo) renderChips(); };
  loadRecipes();

  // 아이폰 사진 앱처럼: 원형 아이콘 가로 줄 + 고른 항목의 슬라이더 1개
  const MIN = Object.fromEntries(ADJ_KEYS.map(([k, , m]) => [k, m]));
  const NAME = Object.fromEntries(ADJ_KEYS.map(([k, n]) => [k, n]));
  dials.innerHTML = `<button type="button" class="dial" data-k="auto" aria-label="자동"><span class="ring">${ADJ_ICONS.auto}</span><small>자동</small><b data-dv="auto">&nbsp;</b></button>`
    + ADJ_KEYS.map(([k, n]) => `<button type="button" class="dial" data-k="${k}" aria-label="${n}"><span class="ring">${ADJ_ICONS[k]}</span><small>${n}</small><b data-dv="${k}">0</b></button>`).join('');
  st.key = 'exposure';

  const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 칩 순서: 깨끗한 원본 · AI 추천 · 내 레시피(최근 저장 순) · 기본 필름 6종
  function renderChips() {
    const cur = st.look?.recipe ? `r:${st.look.recipe}` : st.look?.preset || 'clean';
    const items = [['clean', '깨끗한 원본', '원본'], ...(st.photo.edit ? [['ai', 'AI 추천', st.photo.edit.style || '맞춤']] : []),
      ...st.recipes.map(r => [`r:${r.id}`, r.name, recipeSub(r), r.id]),
      ...PRESETS.map(p => { const [a, b] = p.label.split(' · '); return [p.id, a, b]; })];
    $('looks').innerHTML = items.map(([id, a, b, rid]) =>
      `<button data-id="${id}" class="${id === cur ? 'on' : ''}${rid ? ' mine' : ''}" aria-pressed="${id === cur}"><b>${esc(a)}</b><small>${esc(b)}</small>${
        rid ? `<span class="del" data-del="${rid}" role="button" aria-label="${esc(a)} 레시피 삭제">×</span>` : ''}</button>`).join('');
  }
  function syncControls() {
    const l = st.look || { preset: 'clean', strength: DEFAULT_STRENGTH, adj: ZERO_ADJ };
    strength.value = l.strength; $('strength-val').textContent = `${l.strength}%`;
    $('strength-row').classList.toggle('off', l.preset === 'clean');
    for (const [k] of ADJ_KEYS) paintDial(k, l.adj?.[k] || 0);
    dials.querySelector('[data-k="auto"]').classList.toggle('on', Boolean(st.autoPrev));
    selectKey(st.key, false);
  }

  async function open(photo) {
    st.photo = photo; st.ver++;
    // 취소하면 되돌릴 수 있게 편집 시작 시점 상태를 기억
    st.autoPrev = null;
    st.snap = { blob: photo.blob, original: photo.original ?? null, look: photo.look ?? null }; st.dirty = false;
    if (!$('recipe-form').hidden) { $('recipe-form').hidden = true; $('recipe-save').hidden = false; }
    st.orig = photo.original || photo.blob;
    // v16 이전에 "AI 보정" 한 사진은 AI 추천 100% 로 취급
    st.look = photo.look || (photo.original ? { preset: 'ai', strength: 100, adj: { ...ZERO_ADJ } } : null);
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(st.orig);
    img.src = st.url;
    cv.hidden = true; handle.hidden = true; st.src = null;
    renderChips(); syncControls();
    const ver = st.ver;
    const bmp = await createImageBitmap(st.orig);
    if (ver !== st.ver) { bmp.close?.(); return; }
    cmp.style.setProperty('--iar', (bmp.width / bmp.height).toFixed(4));
    const k = Math.min(1, PREVIEW_SIDE / Math.max(bmp.width, bmp.height));
    st.src = { c: scaled(bmp, Math.round(bmp.width * k), Math.round(bmp.height * k)) };
    bmp.close?.();
    if (engine) engine.setSource(st.src.c, st.src.c.width, st.src.c.height);
    draw();
  }

  // fast: 슬라이더를 끄는 동안엔 절반 해상도로 (손을 떼면 다시 선명하게)
  function draw(fast = false) {
    cancelAnimationFrame(st.raf);
    st.raf = requestAnimationFrame(() => {
      const on = !isIdentity(st.look) && !st.peek;
      cv.hidden = !on; handle.hidden = !on;
      if (!on || !st.src || !st.photo) return;
      const P = buildParams(st.look, st.photo.edit);
      if (engine) engine.render(P, fast ? 0.5 : 1);
      else { const s = fast ? (st.src.lo ||= scaled(st.src.c, Math.round(st.src.c.width / 2), Math.round(st.src.c.height / 2))) : st.src.c; renderCPU(s, s.width, s.height, P, cv); }
      setX(st.x);
    });
  }
  function setX(x) {
    st.x = Math.min(100, Math.max(0, x));
    cv.style.clipPath = `inset(0 0 0 ${st.x}%)`;
    handle.style.left = `${st.x}%`;
  }

  // 바뀔 때마다 미리보기는 즉시, 전체 해상도 저장은 손을 뗀 뒤 잠깐 있다가
  function changed(fast = false) {
    draw(fast);
    clearTimeout(st.timer);
    st.timer = setTimeout(commit, 700);
  }
  function commit() {
    clearTimeout(st.timer); st.timer = 0;
    const photo = st.photo, look = st.look && { ...st.look, adj: { ...st.look.adj } };
    if (!photo) return st.chain;
    st.busy++; st.dirty = true;
    st.chain = st.chain.then(async () => {
      await applyLook(photo, look);
      onCommit(photo);
    }).catch(e => { console.error(e); toast('보정을 저장하지 못했어요'); }).finally(() => { st.busy--; });
    return st.chain;
  }

  // ----- 내 레시피: 저장 · 적용 · 삭제 (모두 이 폰의 IndexedDB 에 영구 저장) -----
  async function removeRecipe(id, confirmFirst = true) {
    const r = st.recipes.find(x => x.id === id); if (!r) return;
    if (confirmFirst && !await ask({ title: `'${r.name}' 레시피를 지울까요?`, msg: '이미 보정한 사진은 그대로예요', ok: '삭제', danger: true })) return;
    try { await deleteRecipe(id); } catch (e) { console.error(e); toast('레시피를 지우지 못했어요'); return; }
    if (st.look?.recipe === id) delete st.look.recipe;
    await loadRecipes();
    toast(`'${r.name}' 레시피를 지웠어요`);
  }
  function applyRecipe(id) {
    const r = st.recipes.find(x => x.id === id); if (!r) return;
    const prev = st.look;
    st.look = recipeLook(r);
    if (isIdentity(prev)) st.x = 50;
    renderChips(); syncControls(); changed();
  }
  // 이름 입력 창: 새 레시피 저장 / 저장된 레시피 이름 바꾸기(칩을 길게 누르면) 둘 다 이 창으로
  const form = $('recipe-form'), nameIn = $('recipe-name');
  let editing = null;      // 이름 바꾸는 중인 레시피 id (null = 새로 저장)
  function openForm(value, editId = null) {
    editing = editId;
    nameIn.value = value;
    $('recipe-form-title').textContent = editId ? '레시피 이름 바꾸기' : '새 레시피 이름';
    $('recipe-del').hidden = !editId;
    form.hidden = false; $('recipe-save').hidden = true;
    form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    nameIn.focus(); nameIn.select();
  }
  $('recipe-save').addEventListener('click', () => {
    if (!st.photo) return;
    if (isIdentity(st.look)) { toast('먼저 필름을 고르거나 슬라이더를 움직여 주세요'); return; }
    const l = st.look;
    openForm(suggestName(l, st.photo));
  });
  const closeForm = () => { form.hidden = true; $('recipe-save').hidden = false; editing = null; nameIn.blur(); };
  $('recipe-del').addEventListener('click', async () => {
    const id = editing; if (!id) return;
    const r = st.recipes.find(x => x.id === id);
    if (!r || !await ask({ title: `'${r.name}' 레시피를 지울까요?`, msg: '이미 보정한 사진은 그대로예요', ok: '삭제', danger: true })) return;
    closeForm(); await removeRecipe(id, false);
  });
  $('recipe-cancel').addEventListener('click', closeForm);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name = nameIn.value.trim().slice(0, 14);
    if (!name) { toast('레시피 이름을 넣어 주세요'); nameIn.focus(); return; }
    if (st.recipes.some(r => r.name === name && r.id !== editing)) { toast('같은 이름의 레시피가 있어요. 다른 이름으로 해 주세요'); nameIn.focus(); return; }
    if (editing) {
      const id = editing;
      try { await renameRecipe(id, name); await loadRecipes(); closeForm(); toast(`이름을 '${name}'(으)로 바꿨어요`); }
      catch (err) { console.error(err); toast('이름을 바꾸지 못했어요'); }
      return;
    }
    const l = st.look;
    if (isIdentity(l)) { closeForm(); return; }
    const recipe = makeRecipe(name, l, st.photo);
    try {
      const id = await addRecipe(recipe);
      st.look.recipe = id;
      await loadRecipes();
      closeForm();
      $('looks').scrollTo({ left: 0, behavior: 'smooth' });
      toast(`'${name}' 레시피를 저장했어요`);
    } catch (err) { console.error(err); toast('레시피를 저장하지 못했어요'); }
  });

  // 길게 누르면 이름 바꾸기 · 삭제 창 (가로 스크롤하면 취소)
  let press = null;
  $('looks').addEventListener('pointerdown', e => {
    const b = e.target.closest('button.mine'); if (!b || e.target.closest('[data-del]')) return;
    const id = Number(b.dataset.id.slice(2));
    press = { x: e.clientX, y: e.clientY, fired: false, t: setTimeout(() => {
      press.fired = true; navigator.vibrate?.(15);
      const r = st.recipes.find(x => x.id === id); if (r) openForm(r.name, id);
    }, 550) };
  });
  const cancelPress = e => { if (press && (!e || e.type !== 'pointermove' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)) { clearTimeout(press.t); if (!press.fired) press = null; } };
  $('looks').addEventListener('pointermove', cancelPress);
  $('looks').addEventListener('pointerup', () => { if (press) clearTimeout(press.t); });
  $('looks').addEventListener('pointercancel', cancelPress);
  $('looks').addEventListener('contextmenu', e => { if (e.target.closest('button.mine')) e.preventDefault(); });

  $('looks').addEventListener('click', e => {
    if (press?.fired) { press = null; return; }      // 길게 누른 직후의 탭은 무시
    press = null;
    const del = e.target.closest('[data-del]');
    if (del) { removeRecipe(Number(del.dataset.del)); return; }
    const b = e.target.closest('button'); if (!b || !st.photo) return;
    if (b.dataset.id.startsWith('r:')) { applyRecipe(Number(b.dataset.id.slice(2))); return; }
    const prev = st.look;
    st.look = { preset: b.dataset.id, strength: b.dataset.id === 'clean' ? DEFAULT_STRENGTH : (prev && prev.preset !== 'clean' ? prev.strength : DEFAULT_STRENGTH), adj: { ...ZERO_ADJ, ...prev?.adj } };
    if (b.dataset.id === 'clean') st.look.adj = { ...ZERO_ADJ };
    if (isIdentity(prev)) st.x = 50;
    renderChips(); syncControls(); changed();
  });
  strength.addEventListener('input', () => {
    if (!st.look || st.look.preset === 'clean') return;
    st.look.strength = Number(strength.value); $('strength-val').textContent = `${strength.value}%`;
    if (st.look.recipe) { delete st.look.recipe; renderChips(); }
    changed();
  });
  // ----- 조정 항목: 아이콘 줄 · 슬라이더 1개 -----
  function paintDial(k, v) {
    const d = dials.querySelector(`[data-k="${k}"]`); if (!d) return;
    d.querySelector('b').textContent = v > 0 && MIN[k] < 0 ? `+${v}` : v;
    d.classList.toggle('set', v !== 0);
  }
  function selectKey(k, scroll = true) {
    st.key = k;
    dials.querySelectorAll('.dial').forEach(d => d.classList.toggle('cur', d.dataset.k === k));
    const v = st.look?.adj?.[k] || 0;
    range.min = MIN[k]; range.max = 100; range.value = v;
    $('adj-name').textContent = NAME[k];
    $('adj-val').textContent = v > 0 && MIN[k] < 0 ? `+${v}` : v;
    $('adj-slider').classList.toggle('uni', MIN[k] === 0);
    range.style.setProperty('--fill', `${(v - MIN[k]) / (100 - MIN[k]) * 100}%`);
    range.style.setProperty('--zero', `${(0 - MIN[k]) / (100 - MIN[k]) * 100}%`);
    if (scroll) dials.querySelector(`[data-k="${k}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  }
  function setAdj(k, v, fast) {
    if (!st.photo) return;
    st.look ||= { preset: 'clean', strength: DEFAULT_STRENGTH, adj: { ...ZERO_ADJ } };
    st.look.adj = { ...ZERO_ADJ, ...st.look.adj, [k]: v };
    if (st.autoPrev) { st.autoPrev = null; dials.querySelector('[data-k="auto"]').classList.remove('on'); }
    if (st.look.recipe) { delete st.look.recipe; renderChips(); }
    paintDial(k, v);
    if (k === st.key) {
      $('adj-val').textContent = v > 0 && MIN[k] < 0 ? `+${v}` : v;
      range.style.setProperty('--fill', `${(v - MIN[k]) / (100 - MIN[k]) * 100}%`);
    }
    changed(fast);
  }
  range.addEventListener('input', () => {
    let v = Number(range.value);
    if (MIN[st.key] < 0 && Math.abs(v) <= 2) v = 0;                 // 0 근처에서 살짝 붙기
    if (v === 0 && Number(range.value) !== 0) range.value = 0;
    if (v === 0 && (st.look?.adj?.[st.key] || 0) !== 0) navigator.vibrate?.(8);
    setAdj(st.key, v, true);
  });
  range.addEventListener('change', () => draw(false));
  // 두 번 탭하면 0 으로 (iOS 는 dblclick 이 불안정해서 직접 판정)
  let lastTap = { k: null, t: 0 };
  const isDouble = k => { const now = Date.now(), dbl = lastTap.k === k && now - lastTap.t < 320; lastTap = dbl ? { k: null, t: 0 } : { k, t: now }; return dbl; };
  dials.addEventListener('click', e => {
    const d = e.target.closest('.dial'); if (!d || !st.photo) return;
    const k = d.dataset.k;
    if (k === 'auto') { toggleAuto(); return; }
    if (isDouble(k) && (st.look?.adj?.[k] || 0) !== 0) { setAdj(k, 0, false); selectKey(k, false); toast(`${NAME[k]} 0 으로`, 900); return; }
    if (k !== st.key) selectKey(k);
  });
  $('adj-val').addEventListener('click', () => {
    if (isDouble('val:' + st.key) && (st.look?.adj?.[st.key] || 0) !== 0) { setAdj(st.key, 0, false); selectKey(st.key, false); }
  });
  // 자동: 사진 밝기 분포를 보고 노출·휘도·하이라이트·그림자·블랙 포인트·색 선명도를 맞추기 (폰 안에서 계산, 다시 누르면 해제)
  function toggleAuto() {
    if (!st.photo || !st.src) return;
    st.look ||= { preset: 'clean', strength: DEFAULT_STRENGTH, adj: { ...ZERO_ADJ } };
    if (st.autoPrev) { st.look.adj = st.autoPrev; st.autoPrev = null; }
    else { st.autoPrev = { ...ZERO_ADJ, ...st.look.adj }; st.look.adj = { ...st.autoPrev, ...autoAdjust(st.src.c) }; }
    if (st.look.recipe) { delete st.look.recipe; renderChips(); }
    syncControls(); changed();
  }
  // 모두 초기화: 필름 · 강도 · 조정 전부 원본으로
  $('e-reset').addEventListener('click', () => {
    if (!st.photo || isIdentity(st.look)) { toast('이미 원본 상태예요', 1200); return; }
    st.look = { preset: 'clean', strength: DEFAULT_STRENGTH, adj: { ...ZERO_ADJ } }; st.autoPrev = null;
    renderChips(); syncControls(); changed();
    toast('모두 초기화했어요 · 취소를 누르면 편집 전으로', 1600);
  });
  // 원본 보기: 꾹 누르는 동안만 보정 전
  const orig = $('e-orig');
  const peek = on => { if (st.peek === on) return; st.peek = on; orig.classList.toggle('on', on); draw(); };
  orig.addEventListener('pointerdown', e => { e.preventDefault(); orig.setPointerCapture?.(e.pointerId); peek(true); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) orig.addEventListener(ev, () => peek(false));
  orig.addEventListener('contextmenu', e => e.preventDefault());

  // 원본 ↔ 보정 비교: 사진 위를 좌우로 끌기 (세로로 끌면 시트 스크롤)
  let drag = null;
  cmp.addEventListener('pointerdown', e => { if (handle.hidden) return; drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, on: false }; });
  cmp.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.on) {
      if (Math.abs(e.clientY - drag.y0) > 10 && Math.abs(e.clientY - drag.y0) > Math.abs(e.clientX - drag.x0)) { drag = null; return; }
      if (Math.abs(e.clientX - drag.x0) < 6) return;
      drag.on = true; cmp.setPointerCapture?.(e.pointerId);
    }
    const r = cmp.getBoundingClientRect();
    setX((e.clientX - r.left) / r.width * 100);
  });
  const end = () => { drag = null; };
  cmp.addEventListener('pointerup', end); cmp.addEventListener('pointercancel', end);

  // 편집 취소: 아직 안 끝난 저장을 마저 끝낸 뒤 편집 시작 전 상태로 되돌리기
  async function cancel() {
    clearTimeout(st.timer); st.timer = 0;
    const photo = st.photo, snap = st.snap;
    st.ver++;
    await st.chain.catch(() => {});
    if (photo && snap && st.dirty) {
      Object.assign(photo, snap);
      await putPhoto(photo);
      onCommit(photo);
    }
    st.photo = null; st.dirty = false;
  }
  async function done() {
    if (st.timer) await commit(); else await st.chain.catch(() => {});
    st.photo = null; st.dirty = false;
  }

  return {
    open, cancel, done,
    reloadRecipes: loadRecipes,
    hasChanges: () => st.dirty || Boolean(st.timer),
    pending: () => Boolean(st.timer) || st.busy > 0,
    /** 저장/공유 전에: 아직 안 끝난 전체 해상도 보정이 있으면 기다리기 */
    flush: () => (st.timer ? commit() : st.chain),
  };
}
