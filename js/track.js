// 주인공 따라가기 — AI 가 알려준 주인공 위치의 작은 조각을 기억해 두고,
// 카메라 화면에서 매 프레임 그 조각을 찾아 지금 위치를 알아내요 (폰 안에서만 계산, AI 호출 없음).
const TW = 96;          // 추적용으로 줄인 화면 너비 (px)
const TS = 15;          // 기억하는 조각 크기 (px, 홀수)
const NEAR = 18;        // 직전 위치 주변 먼저 찾는 범위 (px)
const MIN_SCORE = 0.55; // 이보다 덜 닮으면 놓친 걸로

function gray(src, sw, sh, w, h, cv) {
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  return g;
}

export class Tracker {
  constructor() { this.cv = document.createElement('canvas'); this.tpl = null; }

  /** src(사진/캔버스)에서 (nx, ny) 0~1 위치의 조각을 기억 */
  start(src, sw, sh, nx, ny) {
    this.w = TW; this.h = Math.round(TW * sh / sw);
    const g = gray(src, sw, sh, this.w, this.h, this.cv);
    const r = TS >> 1;
    const cx = Math.min(this.w - r - 1, Math.max(r, Math.round(nx * this.w)));
    const cy = Math.min(this.h - r - 1, Math.max(r, Math.round(ny * this.h)));
    const t = new Float32Array(TS * TS);
    let m = 0;
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) m += t[y * TS + x] = g[(cy - r + y) * this.w + cx - r + x];
    m /= t.length;
    let n = 0;
    for (let i = 0; i < t.length; i++) { t[i] -= m; n += t[i] * t[i]; }
    this.tpl = n / t.length > 4 ? { t, n: Math.sqrt(n), v: n / t.length } : null;   // 무늬가 없는 곳(하늘 등)은 추적 불가
    this.offX = nx * this.w - cx; this.offY = ny * this.h - cy;
    this.last = null; this.px = null;
    return Boolean(this.tpl);
  }

  /** 지금 화면에서 찾기 → { x, y, score } (0~1) 또는 null */
  find(video) {
    if (!this.tpl || !video.videoWidth) return null;
    const { w, h } = this, g = gray(video, video.videoWidth, video.videoHeight, w, h, this.cv);
    const r = TS >> 1;
    let best = -2, bx = 0, by = 0;
    const scan = (x0, x1, y0, y1, step) => {
      for (let cy = Math.max(r, y0); cy <= Math.min(h - r - 1, y1); cy += step)
        for (let cx = Math.max(r, x0); cx <= Math.min(w - r - 1, x1); cx += step) {
          const s = this.ncc(g, cx, cy);
          if (s > best) { best = s; bx = cx; by = cy; }
        }
    };
    if (this.px) {                                // 1) 직전 위치 주변 (폰은 조금씩 움직이니까)
      scan(this.px.x - NEAR, this.px.x + NEAR, this.px.y - NEAR, this.px.y + NEAR, 1);
    }
    if (best < MIN_SCORE + 0.1) {                 // 2) 못 찾으면 전체를 성기게 → 주변을 촘촘히
      best = -2; scan(0, w, 0, h, 2);
      scan(bx - 2, bx + 2, by - 2, by + 2, 1);
    }
    if (best < MIN_SCORE) return null;
    this.px = { x: bx, y: by };
    // 떨림 줄이기
    const x = (bx + this.offX) / w, y = (by + this.offY) / h;
    this.last = this.last ? { x: this.last.x * 0.5 + x * 0.5, y: this.last.y * 0.5 + y * 0.5 } : { x, y };
    return { ...this.last, score: best };
  }

  ncc(g, cx, cy) {
    const { t, n } = this.tpl, r = TS >> 1, w = this.w;
    let s = 0, s2 = 0, st = 0;
    for (let y = 0; y < TS; y++) {
      const row = (cy - r + y) * w + cx - r, tr = y * TS;
      for (let x = 0; x < TS; x++) { const v = g[row + x]; s += v; s2 += v * v; st += v * t[tr + x]; }
    }
    const N = TS * TS, varP = s2 - s * s / N;
    if (varP / N < this.tpl.v * 0.3) return -1;   // 밋밋한 곳(하늘 등)과는 비교하지 않기
    return st / (Math.sqrt(varP) * n);
  }
}

// 정렬 판정 — 흰 점이 민트 원 안(dist < okDist)이고, 수평 오차가 ±1.5° 이내면 "완벽"
export const LEVEL_OK_DEG = 1.5;
export function judgeAlign(dist, roll, okDist) {
  const placed = dist < okDist;
  const levelKnown = roll != null && Number.isFinite(roll);
  const level = levelKnown && Math.abs(roll) <= LEVEL_OK_DEG;
  return { placed, levelKnown, level, perfect: placed && level };
}
