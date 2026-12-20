// 필터: { b: 밝기(1=원본), c: 대비, s: 채도, w: 색온도(-1 차갑게 ~ +1 따뜻하게) }
export const NEUTRAL = { b: 1, c: 1, s: 1, w: 0 };

export const PRESETS = {
  none:  { ...NEUTRAL },
  warm:  { b: 1.03, c: 1.0,  s: 1.08, w: 0.45 },
  cool:  { b: 1.02, c: 1.03, s: 1.0,  w: -0.45 },
  vivid: { b: 1.0,  c: 1.15, s: 1.35, w: 0.05 },
  soft:  { b: 1.08, c: 0.88, s: 0.92, w: 0.15 },
  food:  { b: 1.06, c: 1.06, s: 1.25, w: 0.3 },
  mono:  { b: 1.02, c: 1.15, s: 0,    w: 0 },
};

// 장면별 AI 기본 필터
const SCENE_BASE = {
  portrait:  { b: 1.05, c: 0.96, s: 1.0,  w: 0.15 },
  group:     { b: 1.04, c: 1.0,  s: 1.05, w: 0.1 },
  food:      { b: 1.06, c: 1.05, s: 1.22, w: 0.28 },
  pet:       { b: 1.03, c: 1.04, s: 1.08, w: 0.1 },
  landscape: { b: 1.0,  c: 1.1,  s: 1.2,  w: 0.0 },
  night:     { b: 1.12, c: 1.05, s: 1.05, w: -0.05 },
  object:    { b: 1.02, c: 1.05, s: 1.06, w: 0.0 },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 장면 + 색 분석 결과로 AI 추천 필터 계산 */
export function aiFilter(scene, color) {
  const f = { ...(SCENE_BASE[scene] || SCENE_BASE.object) };
  if (!color) return f;
  // 노출 보정
  if (color.luma < 95) f.b += clamp((110 - color.luma) / 220, 0, 0.3);
  else if (color.luma > 175) f.b -= clamp((color.luma - 160) / 300, 0, 0.15);
  // 색온도 보정 (너무 푸르면 따뜻하게, 너무 노라면 차갑게)
  if (color.temp < -0.05 && scene !== 'landscape' && scene !== 'night') f.w += 0.2;
  if (color.temp > 0.14) f.w -= 0.25;
  // 채도/대비
  if (color.sat < 0.18) f.s += 0.15;
  if (color.sat > 0.5) f.s -= 0.12;
  if (color.contrast < 38) f.c += 0.1;
  if (color.clipHigh > 0.08) f.c -= 0.05;
  f.b = clamp(f.b, 0.8, 1.35); f.c = clamp(f.c, 0.8, 1.3);
  f.s = clamp(f.s, 0.6, 1.5);  f.w = clamp(f.w, -0.6, 0.6);
  return f;
}

export function lerpFilter(a, b, t) {
  return { b: a.b + (b.b - a.b) * t, c: a.c + (b.c - a.c) * t, s: a.s + (b.s - a.s) * t, w: a.w + (b.w - a.w) * t };
}

/** 미리보기: CSS filter + 색온도 오버레이 */
export function applyPreview(f, video, tint) {
  video.style.filter = `brightness(${f.b.toFixed(3)}) contrast(${f.c.toFixed(3)}) saturate(${f.s.toFixed(3)})`;
  if (Math.abs(f.w) < 0.01) { tint.style.opacity = 0; return; }
  tint.style.background = f.w > 0 ? 'rgb(255,150,40)' : 'rgb(40,130,255)';
  tint.style.opacity = Math.min(0.7, Math.abs(f.w) * 0.9).toFixed(3);
}

/** 촬영본에 실제 픽셀 처리 (미리보기와 최대한 비슷하게) */
export function applyPixels(ctx, w, h, f) {
  if (f.b === 1 && f.c === 1 && f.s === 1 && f.w === 0) return;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const wr = f.w * 28, wg = f.w * 6, wb = -f.w * 28;
  // LUT 로 밝기/대비 미리 계산
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = (i * f.b - 128) * f.c + 128;
  const s = f.s;
  for (let i = 0; i < d.length; i += 4) {
    let r = lut[d[i]], g = lut[d[i + 1]], b = lut[d[i + 2]];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = l + (r - l) * s + wr; g = l + (g - l) * s + wg; b = l + (b - l) * s + wb;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; // Uint8ClampedArray 가 자동으로 0~255 클램프
  }
  ctx.putImageData(img, 0, 0);
}
