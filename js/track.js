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

const EMA_A = 0.3;
const ema = (p, n) => (p ? { x: p.x + (n.x - p.x) * EMA_A, y: p.y + (n.y - p.y) * EMA_A } : n);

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
    // 떨림 줄이기 (EMA α=0.3)
    const x = (bx + this.offX) / w, y = (by + this.offY) / h;
    this.last = ema(this.last, { x, y });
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

// 정렬 판정 — 흰 점이 민트 원 안(dist < okDist)이면 배치 완료.
// 수평계가 꺼져 있거나 값이 없으면 수평 조건은 건너뛰고, 있으면 ±1.5° 이내일 때 "완벽"
export const LEVEL_OK_DEG = 1.5;
export function judgeAlign(dist, roll, okDist) {
  const placed = dist < okDist;
  const levelKnown = roll != null && Number.isFinite(roll);
  const level = levelKnown && Math.abs(roll) <= LEVEL_OK_DEG;
  return { placed, levelKnown, level, perfect: placed && (level || !levelKnown) };
}

// ===== 인물 추적 — MediaPipe Pose (Apache-2.0). 인물 모드에서만 CDN 에서 필요할 때 불러오고,
// 못 불러오면(오프라인 등) 조용히 위의 조각 추적으로 돌아가요. 모두 폰 안에서 계산, AI 호출 없음.
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const POSE_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
let poseP = null;
export function loadPose() {
  poseP ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import(`${MP}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const make = delegate => PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: POSE_MODEL, delegate }, runningMode: 'VIDEO', numPoses: 2,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { return await make('GPU'); } catch { return await make('CPU'); }
  })().catch(e => { console.warn('pose tracking off:', e); return null; });
  return poseP;
}

const VIS = 0.5;
const avg = pts => { const v = pts.filter(p => p && (p.visibility ?? 1) > VIS); return v.length ? { x: v.reduce((s, p) => s + p.x, 0) / v.length, y: v.reduce((s, p) => s + p.y, 0) / v.length, n: v.length } : null; };
const ok = p => p && (p.visibility ?? 1) > VIS;
// 얼굴(코·눈) 중심과 몸통(어깨·골반) 중심
function centers(lm) {
  const face = avg([lm[0], lm[2], lm[5]]);
  const torso = avg([lm[11], lm[12], lm[23], lm[24]]);
  return { face, torso: torso && torso.n >= 2 ? torso : null };
}
// 관절 잘림 위험 판정에 쓰는 관절 (목은 어깨 가운데에서 코 쪽으로 30%)
function joints(lm) {
  const out = [];
  if (ok(lm[11]) && ok(lm[12]) && ok(lm[0])) {
    const sx = (lm[11].x + lm[12].x) / 2, sy = (lm[11].y + lm[12].y) / 2;
    out.push(['목', sx + (lm[0].x - sx) * 0.3, sy + (lm[0].y - sy) * 0.3]);
  }
  for (const [i, n] of [[15, '손목'], [16, '손목'], [25, '무릎'], [26, '무릎']]) if (ok(lm[i])) out.push([n, lm[i].x, lm[i].y]);
  return out;
}

export class PoseTracker {
  constructor() { this.lm = null; this.t = 0; }
  /** 모델 준비 (한 번만 내려받고 이후엔 브라우저 캐시) */
  async init() { this.lm ||= await loadPose(); return Boolean(this.lm); }
  /** AI 가 알려준 주인공 위치 (nx, ny) 에서 추적 시작 */
  start(nx, ny) { this.seed = { x: nx, y: ny }; this.kind = null; this.off = null; this.last = null; this.pose = null; }

  /** → { x, y, score } (0~1, EMA α=0.3) 또는 null (사람이 안 보이면 조각 추적으로 넘김) */
  find(video) {
    this.pose = null;
    if (!this.lm || !this.seed || !video.videoWidth) return null;
    let t = performance.now(); if (t <= this.t) t = this.t + 1; this.t = t;
    let res;
    try { res = this.lm.detectForVideo(video, t); } catch { return null; }
    const poses = res?.landmarks || [];
    if (!poses.length) return null;
    const ref = this.last || this.seed;
    let best = null, bd = Infinity;
    for (const lm of poses) {
      const c = centers(lm);
      for (const kind of this.kind ? [this.kind, this.kind === 'face' ? 'torso' : 'face'] : ['face', 'torso']) {
        const p = c[kind]; if (!p) continue;
        const off = this.kind === kind ? this.off : this.kind ? { x: 0, y: 0 } : null;
        const q = off ? { x: p.x + off.x, y: p.y + off.y } : p;
        const d = Math.hypot(q.x - ref.x, q.y - ref.y);
        if (d < bd) { bd = d; best = { lm, kind, p, q }; }
        if (this.kind) break;   // 같은 사람의 정해진 부위 우선
      }
    }
    if (!best) return null;
    if (!this.kind) {
      // 첫 프레임: AI 가 고른 주인공과 가장 가까운 사람의 얼굴/몸통 — 너무 멀면 사람 주인공이 아님
      if (bd > 0.3) return null;
      this.kind = best.kind;
      this.off = { x: this.seed.x - best.p.x, y: this.seed.y - best.p.y };
      best.q = this.seed;
    } else if (bd > 0.35) return null;   // 갑자기 다른 사람으로 튀지 않기
    this.pose = best.lm;
    this.last = ema(this.last, best.q);
    return { ...this.last, score: 1 };
  }

  /** 사진 가장자리(b: {x0,y0,x1,y1}) 에 걸친 관절 → [{ dir:'h'|'v', at, from, to, label }] */
  cuts(b, near = 0.04) {
    if (!this.pose) return [];
    const out = [], seen = new Set();
    for (const [label, x, y] of joints(this.pose)) {
      for (const [dir, v, edge, side] of [['h', y, b.y0, 't'], ['h', y, b.y1, 'b'], ['v', x, b.x0, 'l'], ['v', x, b.x1, 'r']]) {
        if (Math.abs(v - edge) > near) continue;
        const o = dir === 'h' ? x : y, key = label + side;
        if (o < (dir === 'h' ? b.x0 : b.y0) - 0.02 || o > (dir === 'h' ? b.x1 : b.y1) + 0.02 || seen.has(key)) continue;
        seen.add(key);
        out.push({ dir, at: v, from: o - 0.12, to: o + 0.12, label });
      }
    }
    return out;
  }
}
