// 장면 인식 + 구도 가이드 계산 + 오버레이 그리기
import { findHorizon } from './color.js';

const FOOD = new Set(['pizza', 'cake', 'sandwich', 'donut', 'hot dog', 'banana', 'apple', 'orange', 'broccoli', 'carrot', 'bowl', 'cup', 'wine glass', 'fork', 'knife', 'spoon', 'dining table', 'bottle']);
const PET = new Set(['dog', 'cat', 'bird', 'horse', 'sheep', 'cow', 'teddy bear']);
const IGNORE = new Set(['dining table', 'chair', 'couch', 'bed', 'tv', 'potted plant']);

export const SCENES = {
  portrait:  { icon: '🧑', name: '인물' },
  group:     { icon: '👥', name: '단체 사진' },
  food:      { icon: '🍽️', name: '음식' },
  pet:       { icon: '🐾', name: '반려동물' },
  landscape: { icon: '🏞️', name: '풍경' },
  night:     { icon: '🌙', name: '야경' },
  object:    { icon: '📦', name: '사물' },
};

export const GRID_MODES = ['auto', 'thirds', 'golden', 'center', 'diagonal', 'off'];
export const GRID_LABEL = { auto: 'AI 자동', thirds: '3분할', golden: '황금비', center: '중앙', diagonal: '대각선', off: '끄기' };
const SCENE_GRID = { portrait: 'thirds', group: 'center', food: 'center', pet: 'thirds', landscape: 'thirds', night: 'thirds', object: 'golden' };

const PHI = 0.382;
const linesFor = mode => mode === 'golden' ? [PHI, 1 - PHI] : mode === 'center' ? [0.5] : [1 / 3, 2 / 3];

/** 감지 결과로 장면 분류 */
export function classifyScene(dets, color) {
  const people = dets.filter(d => d.cls === 'person' && d.score > 0.5);
  const food = dets.filter(d => FOOD.has(d.cls));
  const pets = dets.filter(d => PET.has(d.cls));
  if (pets.length && pets[0].w * pets[0].h > 0.03) return 'pet';
  if (people.length >= 2 && people.filter(p => p.h > 0.25).length >= 2) return 'group';
  if (people.length && people[0].h > 0.2) return 'portrait';
  if (food.length && food.some(f => !['dining table', 'fork', 'knife', 'spoon'].includes(f.cls))) return 'food';
  if (color && color.luma < 55) return 'night';
  const main = dets.find(d => !IGNORE.has(d.cls) && d.w * d.h > 0.03);
  if (main) return 'object';
  return 'landscape';
}

function union(boxes) {
  const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y));
  const x1 = Math.max(...boxes.map(b => b.x + b.w)), y1 = Math.max(...boxes.map(b => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function pickSubject(scene, dets) {
  const byArea = arr => arr.slice().sort((a, b) => b.w * b.h - a.w * a.h);
  if (scene === 'group') return union(dets.filter(d => d.cls === 'person' && d.h > 0.2));
  if (scene === 'portrait') return byArea(dets.filter(d => d.cls === 'person'))[0];
  if (scene === 'pet') return byArea(dets.filter(d => PET.has(d.cls)))[0];
  if (scene === 'food') {
    const items = dets.filter(d => FOOD.has(d.cls) && !['dining table', 'fork', 'knife', 'spoon'].includes(d.cls));
    return items.length > 1 ? union(items) : items[0];
  }
  if (scene === 'object') return byArea(dets.filter(d => !IGNORE.has(d.cls)))[0];
  return null;
}

/**
 * 구도 가이드 계산
 * @param ctx { dets, color, motion:{tilt, flat}, mirror, gridMode }
 */
export function computeGuide({ dets, color, motion, mirror, gridMode }) {
  const scene = classifyScene(dets, color);
  const mode = gridMode === 'auto' ? SCENE_GRID[scene] : gridMode;
  const out = { scene, mode, subject: null, target: null, horizon: null, horizonTarget: null, msg: '', good: false, score: 0 };
  const tilt = motion?.tilt ?? 0;
  const tiltBad = motion?.available && !motion.flat && Math.abs(tilt) > 2.5;
  let posErr = 0, sizeMsg = '', sizePenalty = 0;
  const L = linesFor(mode === 'diagonal' || mode === 'off' ? 'thirds' : mode);

  const subj = pickSubject(scene, dets);
  if (subj) {
    out.subject = subj;
    const cx = subj.x + subj.w / 2;
    // 기준점 y: 사람/동물은 머리(눈) 위치, 음식/사물은 중심
    const isLiving = scene === 'portrait' || scene === 'pet' || scene === 'group';
    const eyeY = scene === 'pet' ? subj.y + subj.h * 0.3 : subj.y + Math.min(subj.h * 0.12, 0.1);
    const cy = isLiving ? eyeY : subj.y + subj.h / 2;

    let tx, ty;
    if (scene === 'group' || mode === 'center' || subj.w > 0.55) {
      tx = 0.5;
    } else if (mode === 'diagonal') {
      tx = cx < 0.5 ? 1 / 3 : 2 / 3;
    } else {
      tx = L.reduce((a, b) => Math.abs(b - cx) < Math.abs(a - cx) ? b : a, L[0]);
    }
    if (isLiving) {
      // 눈은 위쪽 3분할선 근처, 단 화면을 꽉 채우면 그대로 둠
      ty = subj.h > 0.85 ? cy : (mode === 'golden' ? PHI : 1 / 3);
    } else if (mode === 'center' || scene === 'food') {
      ty = 0.5;
    } else {
      ty = L.reduce((a, b) => Math.abs(b - cy) < Math.abs(a - cy) ? b : a, L[0]);
    }
    out.target = { x: tx, y: ty, sx: cx, sy: cy };
    const dx = tx - cx, dy = ty - cy;
    posErr = Math.hypot(dx, dy);

    // 크기 조언
    const area = subj.w * subj.h;
    const cutTop = subj.y < 0.01 && isLiving && subj.h < 0.95;
    if (scene === 'portrait' && subj.h < 0.35) { sizeMsg = '조금 더 가까이 다가가세요'; sizePenalty = 15; }
    else if (scene === 'group' && (subj.x < 0.02 || subj.x + subj.w > 0.98)) { sizeMsg = '양 끝 사람이 잘려요. 한 걸음 뒤로'; sizePenalty = 20; }
    else if ((scene === 'food' || scene === 'object' || scene === 'pet') && area < 0.08) { sizeMsg = '피사체가 작아요. 가까이 다가가세요'; sizePenalty = 15; }
    else if (area > 0.9 && scene !== 'portrait') { sizeMsg = '너무 가까워요. 살짝 뒤로'; sizePenalty = 10; }
    else if (cutTop) { sizeMsg = '머리가 잘려요. 카메라를 살짝 위로'; sizePenalty = 15; }

    const moveMsg = directionMsg(dx, dy, mirror);
    if (tiltBad) out.msg = `수평을 맞춰주세요 (${Math.abs(tilt).toFixed(0)}° 기울어짐)`;
    else if (sizeMsg && sizePenalty >= 15) out.msg = sizeMsg;
    else if (posErr > 0.07) out.msg = moveMsg;
    else if (sizeMsg) out.msg = sizeMsg;
    else { out.good = true; out.msg = goodMsg(scene, motion); }
  } else {
    // 피사체 없음: 풍경 → 수평선 3분할
    const hz = color ? findHorizon(color.rowLuma) : null;
    if (hz !== null && scene !== 'night') {
      out.horizon = hz;
      // 하늘이 파랗고 예쁘면 하늘을 많이(수평선 아래 1/3), 아니면 땅을 많이
      const target = color.topBlue > 0.05 || color.sat > 0.3 ? 2 / 3 : 1 / 3;
      out.horizonTarget = target;
      posErr = Math.abs(hz - target);
      if (tiltBad) out.msg = `수평을 맞춰주세요 (${Math.abs(tilt).toFixed(0)}° 기울어짐)`;
      // 수평선이 목표보다 아래 → 화면에서 올라가야 함 → 카메라를 아래로 숙임
      else if (posErr > 0.06) out.msg = hz > target
        ? `카메라를 살짝 아래로 숙여 수평선을 ${target > 0.5 ? '아래' : '위'}쪽 선에 맞추세요`
        : `카메라를 살짝 위로 들어 수평선을 ${target > 0.5 ? '아래' : '위'}쪽 선에 맞추세요`;
      else { out.good = true; out.msg = target > 0.5 ? '좋아요! 하늘이 돋보이는 구도예요 📸' : '좋아요! 안정적인 풍경 구도예요 📸'; }
    } else {
      if (tiltBad) out.msg = `수평을 맞춰주세요 (${Math.abs(tilt).toFixed(0)}° 기울어짐)`;
      else if (scene === 'night') { out.good = !tiltBad; out.msg = '야경: 폰을 고정하고 밝은 빛을 3분할 교차점에 두세요'; }
      else out.msg = '주인공(사람·음식·사물)을 화면에 담아보세요';
      posErr = 0.1;
    }
  }

  // 점수
  let score = 100 - Math.min(60, posErr * 260) - sizePenalty;
  if (tiltBad) score -= Math.min(25, Math.abs(tilt) * 3);
  if (color) {
    if (color.luma < 70 || color.luma > 190) score -= 8;
    if (color.clipHigh > 0.12) score -= 6;
  }
  if (!subj && out.horizon === null) score = Math.min(score, 60);
  out.score = Math.max(5, Math.round(score));
  return out;
}

function directionMsg(dx, dy, mirror) {
  // dx>0 : 피사체가 화면에서 오른쪽으로 가야 함 → (후면) 카메라는 왼쪽으로
  const sx = mirror ? -dx : dx;
  const parts = [];
  if (Math.abs(dx) > 0.04) parts.push(mirror ? (sx > 0 ? '폰을 왼쪽으로' : '폰을 오른쪽으로') : (dx > 0 ? '카메라를 왼쪽으로' : '카메라를 오른쪽으로'));
  if (Math.abs(dy) > 0.04) parts.push(dy > 0 ? '위로' : '아래로');
  if (!parts.length) return '거의 다 왔어요!';
  return `${parts.join(' · ')} 살짝 → 점을 ◎ 에 맞추세요`;
}

function goodMsg(scene, motion) {
  const flat = motion?.flat;
  return {
    portrait: '완벽해요! 눈이 3분할선 위에 있어요 📸',
    group: '좋아요! 모두 잘 담겼어요 📸',
    food: flat ? '좋아요! 탑뷰 구도 완성 📸' : '좋아요! 45° 각도도 맛있어 보여요 📸',
    pet: '좋아요! 눈높이를 낮추면 더 좋아요 📸',
    object: '좋아요! 균형 잡힌 구도예요 📸',
    landscape: '좋아요! 📸', night: '좋아요! 흔들리지 않게 📸',
  }[scene];
}

/** 오버레이 그리기 (캔버스는 CSS 픽셀 * dpr) */
export function drawOverlay(cx, W, H, guide, opts) {
  cx.clearRect(0, 0, W, H);
  const dpr = opts.dpr;
  const mode = guide?.mode || 'thirds';
  cx.lineWidth = 1 * dpr;
  cx.strokeStyle = 'rgba(255,255,255,0.55)';
  cx.shadowColor = 'rgba(0,0,0,0.5)'; cx.shadowBlur = 2 * dpr;

  if (opts.gridMode !== 'off') {
    cx.beginPath();
    if (mode === 'diagonal') {
      cx.moveTo(0, 0); cx.lineTo(W, H); cx.moveTo(W, 0); cx.lineTo(0, H);
      for (const t of [1 / 3, 2 / 3]) { cx.moveTo(W * t, 0); cx.lineTo(W * t, H); cx.moveTo(0, H * t); cx.lineTo(W, H * t); }
      cx.strokeStyle = 'rgba(255,255,255,0.35)';
    } else {
      for (const t of linesFor(mode)) { cx.moveTo(W * t, 0); cx.lineTo(W * t, H); cx.moveTo(0, H * t); cx.lineTo(W, H * t); }
    }
    cx.stroke();
    // 교차점
    if (mode === 'thirds' || mode === 'golden') {
      cx.fillStyle = 'rgba(255,255,255,0.7)';
      for (const a of linesFor(mode)) for (const b of linesFor(mode)) { cx.beginPath(); cx.arc(W * a, H * b, 2.5 * dpr, 0, 7); cx.fill(); }
    }
  }
  cx.shadowBlur = 0;
  if (!guide) return;
  const good = guide.good;
  const color = good ? '#51cf66' : '#ffd43b';

  if (guide.subject && opts.showBoxes) {
    const s = guide.subject;
    cx.strokeStyle = 'rgba(255,255,255,0.8)'; cx.setLineDash([6 * dpr, 4 * dpr]); cx.lineWidth = 1.5 * dpr;
    cx.strokeRect(s.x * W, s.y * H, s.w * W, s.h * H); cx.setLineDash([]);
  }

  if (guide.target) {
    const t = guide.target;
    const tx = t.x * W, ty = t.y * H, sx = t.sx * W, sy = t.sy * H;
    // 목표 ◎
    cx.lineWidth = 2.5 * dpr; cx.strokeStyle = color;
    cx.beginPath(); cx.arc(tx, ty, 22 * dpr, 0, 7); cx.stroke();
    cx.beginPath(); cx.arc(tx, ty, 6 * dpr, 0, 7); cx.stroke();
    // 현재 피사체 점
    cx.fillStyle = color;
    cx.beginPath(); cx.arc(sx, sy, 8 * dpr, 0, 7); cx.fill();
    // 화살표
    const d = Math.hypot(tx - sx, ty - sy);
    if (!good && d > 30 * dpr) {
      const ang = Math.atan2(ty - sy, tx - sx);
      const ex = tx - Math.cos(ang) * 26 * dpr, ey = ty - Math.sin(ang) * 26 * dpr;
      cx.setLineDash([8 * dpr, 6 * dpr]); cx.lineWidth = 3 * dpr;
      cx.beginPath(); cx.moveTo(sx, sy); cx.lineTo(ex, ey); cx.stroke(); cx.setLineDash([]);
      cx.beginPath();
      cx.moveTo(ex, ey);
      cx.lineTo(ex - Math.cos(ang - 0.5) * 14 * dpr, ey - Math.sin(ang - 0.5) * 14 * dpr);
      cx.lineTo(ex - Math.cos(ang + 0.5) * 14 * dpr, ey - Math.sin(ang + 0.5) * 14 * dpr);
      cx.closePath(); cx.fill();
    }
  }

  if (guide.horizon !== null && guide.horizon !== undefined) {
    cx.lineWidth = 2 * dpr;
    cx.strokeStyle = 'rgba(255,212,59,0.8)'; cx.setLineDash([10 * dpr, 6 * dpr]);
    cx.beginPath(); cx.moveTo(0, guide.horizon * H); cx.lineTo(W, guide.horizon * H); cx.stroke(); cx.setLineDash([]);
    cx.strokeStyle = color; cx.lineWidth = 3 * dpr;
    cx.beginPath(); cx.moveTo(0, guide.horizonTarget * H); cx.lineTo(W, guide.horizonTarget * H); cx.stroke();
  }
}
