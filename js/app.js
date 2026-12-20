import { NEUTRAL, PRESETS, aiFilter, lerpFilter, applyPreview, applyPixels } from './filters.js';
import { SAMPLE_W, SAMPLE_H, analyzeColor, regionLuma, colorTips } from './color.js';
import { SCENES, GRID_MODES, GRID_LABEL, computeGuide, drawOverlay } from './composition.js';
import { savePhoto, listPhotos, deletePhoto, exportPhoto } from './gallery.js';
import { analyzeWithClaude } from './claude.js';

const $ = id => document.getElementById(id);
const video = $('video'), tint = $('tint'), overlay = $('overlay'), octx = overlay.getContext('2d');
const sample = document.createElement('canvas'); sample.width = SAMPLE_W; sample.height = SAMPLE_H;
const sctx = sample.getContext('2d', { willReadFrequently: true });

const opts = {
  vibrate: localStorage.getItem('opt-vibrate') !== '0',
  boxes: localStorage.getItem('opt-boxes') === '1',
  share: localStorage.getItem('opt-share') === '1',
  key: localStorage.getItem('opt-key') || '',
};

const S = {
  stream: null, facing: 'environment', mirror: false,
  gridMode: localStorage.getItem('grid') || 'auto',
  filter: 'none', curF: { ...NEUTRAL }, customF: null,
  model: null, dets: [], color: null, backlit: false,
  motion: { available: false, tilt: 0, flat: false },
  guide: null, wasGood: false, score: 0,
  msg: '', msgCandidate: '', msgCount: 0, colorTip: '',
};

// ---------- 시작 ----------
$('start-btn').addEventListener('click', async () => {
  $('start-hint').textContent = '카메라를 켜는 중…';
  await requestMotion();
  try {
    await startCamera();
  } catch (e) {
    console.error(e);
    $('start-hint').textContent = location.protocol !== 'https:' && location.hostname !== 'localhost'
      ? 'HTTPS 주소에서만 카메라를 쓸 수 있어요' : '카메라 권한이 거부됐어요. 브라우저 설정에서 허용해주세요';
    return;
  }
  $('start-screen').hidden = true;
  $('camera-screen').hidden = false;
  resize();
  setGuideText('AI 모델 불러오는 중…');
  loadModel();
  detectLoop(); colorLoop(); setInterval(tick, 120);
  refreshThumb();
});

async function startCamera() {
  S.stream?.getTracks().forEach(t => t.stop());
  S.stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: S.facing }, width: { ideal: 3840 }, height: { ideal: 2160 } },
  });
  video.srcObject = S.stream;
  await video.play();
  const settings = S.stream.getVideoTracks()[0].getSettings();
  S.mirror = (settings.facingMode || S.facing) === 'user';
  for (const el of [video, tint, overlay]) el.classList.toggle('mirror', S.mirror);
}

async function loadModel() {
  try {
    if (!window.cocoSsd) throw new Error('coco-ssd 스크립트 로드 실패');
    S.model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
  } catch (e) {
    console.warn('객체 인식 모델을 불러오지 못했어요. 색감/풍경 모드로 동작합니다.', e);
    toast('AI 객체 인식을 불러오지 못했어요\n(풍경·색감 분석만 동작)');
  }
}

// ---------- 화면 좌표 매핑 (object-fit: cover) ----------
function viewMap() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (!vw || !vh || !W || !H) return null;
  const scale = Math.max(W / vw, H / vh);
  const sw = W / scale, sh = H / scale;
  return { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh, vw, vh };
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  overlay.width = overlay.clientWidth * dpr;
  overlay.height = overlay.clientHeight * dpr;
}
window.addEventListener('resize', resize);

// ---------- 객체 인식 루프 ----------
const iou = (a, b) => {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
};

async function detectLoop() {
  const m = viewMap();
  if (S.model && m && !document.hidden) {
    try {
      const raw = await S.model.detect(video, 10, 0.4);
      const next = [];
      for (const r of raw) {
        let [x, y, w, h] = r.bbox;
        let nx = (x - m.sx) / m.sw, ny = (y - m.sy) / m.sh, nw = w / m.sw, nh = h / m.sh;
        const x0 = Math.max(0, nx), y0 = Math.max(0, ny);
        const x1 = Math.min(1, nx + nw), y1 = Math.min(1, ny + nh);
        if (x1 - x0 < 0.02 || y1 - y0 < 0.02) continue; // 화면 밖
        const d = { cls: r.class, score: r.score, x: x0, y: y0, w: x1 - x0, h: y1 - y0, seen: 0 };
        // 이전 프레임과 매칭해 부드럽게
        const prev = S.dets.find(p => p.cls === d.cls && iou(p, d) > 0.3);
        if (prev) for (const k of ['x', 'y', 'w', 'h']) d[k] = prev[k] + (d[k] - prev[k]) * 0.55;
        next.push(d);
      }
      // 잠깐 놓친 객체는 몇 프레임 유지 (깜빡임 방지)
      for (const p of S.dets) if (!next.some(n => n.cls === p.cls && iou(n, p) > 0.3) && p.seen < 2) next.push({ ...p, seen: p.seen + 1 });
      S.dets = next.sort((a, b) => b.w * b.h - a.w * a.h);
    } catch (e) { console.warn(e); }
  }
  setTimeout(detectLoop, 200);
}

// ---------- 색감 분석 루프 ----------
function colorLoop() {
  const m = viewMap();
  if (m && !document.hidden) {
    sctx.drawImage(video, m.sx, m.sy, m.sw, m.sh, 0, 0, SAMPLE_W, SAMPLE_H);
    const d = sctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
    S.color = analyzeColor(d);
    const subj = S.guide?.subject;
    S.backlit = !!subj && S.color.clipHigh > 0.04 && regionLuma(d, subj) < S.color.luma - 30;
    S.colorTip = colorTips(S.color, S.guide?.scene || 'object', S.backlit);
    $('palette').innerHTML = S.color.palette.map(c => `<span style="background:rgb(${c.join(',')})"></span>`).join('');
    $('color-tip').textContent = S.colorTip;
  }
  setTimeout(colorLoop, 500);
}

// ---------- 메인 틱 ----------
function tick() {
  if (document.hidden) return;
  const g = computeGuide({ dets: S.dets, color: S.color, motion: S.motion, mirror: S.mirror, gridMode: S.gridMode });
  S.guide = g;

  // 장면 / 그리드 라벨
  const sc = SCENES[g.scene];
  $('scene-icon').textContent = sc.icon;
  $('scene-name').textContent = S.model || g.scene === 'landscape' || g.scene === 'night' ? sc.name : '분석 중…';
  $('grid-label').textContent = S.gridMode === 'auto' ? `AI·${GRID_LABEL[g.mode]}` : GRID_LABEL[S.gridMode];

  // 메시지 깜빡임 방지: 같은 메시지가 3틱 연속이면 반영
  if (g.msg === S.msgCandidate) S.msgCount++; else { S.msgCandidate = g.msg; S.msgCount = 0; }
  if (S.msgCount === 2 || (!S.msg && g.msg)) setGuideText(g.msg, g.good);

  if (g.good && !S.wasGood && S.msgCount >= 2 && opts.vibrate) navigator.vibrate?.(35);
  if (S.msgCount >= 2) S.wasGood = g.good;
  $('shutter').classList.toggle('good', S.wasGood);

  S.score += (g.score - S.score) * 0.25;
  $('score').textContent = Math.round(S.score);

  // AI 필터는 천천히 따라감
  let target = S.filter === 'ai' ? aiFilter(g.scene, S.color)
    : S.filter === 'claude' && S.customF ? S.customF : PRESETS[S.filter] || NEUTRAL;
  S.curF = lerpFilter(S.curF, target, 0.2);
  applyPreview(S.curF, video, tint);

  // 수평계
  const lv = $('level');
  lv.classList.toggle('hidden', !S.motion.available || S.motion.flat);
  lv.classList.toggle('ok', Math.abs(S.motion.tilt) < 1.5);
  $('level-line').style.transform = `rotate(${S.motion.tilt.toFixed(1)}deg)`;
  $('level-text').textContent = `${Math.abs(S.motion.tilt).toFixed(0)}°`;

  drawOverlay(octx, overlay.width, overlay.height, g, {
    dpr: overlay.width / (overlay.clientWidth || 1), gridMode: S.gridMode, showBoxes: opts.boxes,
  });
}

function setGuideText(text, good = false) {
  S.msg = text;
  $('guide-text').textContent = text;
  $('guide-bubble').classList.toggle('good', good);
}

// ---------- 기울기 센서 ----------
async function requestMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      if (await DeviceMotionEvent.requestPermission() !== 'granted') return;
    }
  } catch { return; }
  window.addEventListener('devicemotion', e => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x === null) return;
    S.motion.available = true;
    const flat = Math.abs(g.z) > 8.3;
    // 화면 평면에서의 회전각 → 가장 가까운 90° 기준 편차 (세로/가로, iOS/Android 부호 차이 모두 처리)
    const ang = Math.atan2(g.x, g.y) * 180 / Math.PI;
    const dev = ang - Math.round(ang / 90) * 90;
    S.motion.tilt += (dev - S.motion.tilt) * 0.2;
    S.motion.flat = flat;
  });
}

// ---------- 촬영 ----------
$('shutter').addEventListener('click', capture);
async function capture() {
  const m = viewMap(); if (!m) return;
  const flash = $('flash'); flash.classList.add('on'); setTimeout(() => flash.classList.remove('on'), 80);
  const maxSide = 4096, k = Math.min(1, maxSide / Math.max(m.sw, m.sh));
  const cw = Math.round(m.sw * k), ch = Math.round(m.sh * k);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const cx = c.getContext('2d', { willReadFrequently: true });
  if (S.mirror) { cx.translate(cw, 0); cx.scale(-1, 1); }
  cx.drawImage(video, m.sx, m.sy, m.sw, m.sh, 0, 0, cw, ch);
  cx.setTransform(1, 0, 0, 1, 0, 0);
  applyPixels(cx, cw, ch, S.curF);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
  await savePhoto(blob, { scene: S.guide?.scene, score: Math.round(S.score), filter: S.filter });
  refreshThumb();
  toast(`저장됨 · 구도 ${Math.round(S.score)}점`);
  if (opts.share) exportPhoto(blob);
}

let thumbUrl = null;
async function refreshThumb() {
  const [last] = await listPhotos();
  if (thumbUrl) URL.revokeObjectURL(thumbUrl);
  thumbUrl = last ? URL.createObjectURL(last.blob) : null;
  if (thumbUrl) $('last-thumb').src = thumbUrl; else $('last-thumb').removeAttribute('src');
}

// ---------- 컨트롤 ----------
$('grid-btn').addEventListener('click', () => {
  S.gridMode = GRID_MODES[(GRID_MODES.indexOf(S.gridMode) + 1) % GRID_MODES.length];
  localStorage.setItem('grid', S.gridMode);
  toast(`구도 가이드: ${GRID_LABEL[S.gridMode]}`);
});

$('filter-bar').addEventListener('click', e => {
  const b = e.target.closest('.filter-chip'); if (!b) return;
  setFilter(b.dataset.filter);
});
function setFilter(name) {
  S.filter = name;
  document.querySelectorAll('.filter-chip').forEach(c => c.classList.toggle('active', c.dataset.filter === name));
}

$('flip-btn').addEventListener('click', async () => {
  S.facing = S.facing === 'environment' ? 'user' : 'environment';
  S.dets = [];
  try { await startCamera(); } catch (e) { toast('카메라를 전환할 수 없어요'); }
});

// 시트 열고 닫기
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { $(b.dataset.close).hidden = true; }));
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) s.hidden = true; }));

// 설정
$('settings-btn').addEventListener('click', () => {
  $('opt-vibrate').checked = opts.vibrate; $('opt-boxes').checked = opts.boxes;
  $('opt-share').checked = opts.share; $('opt-key').value = opts.key;
  $('settings').hidden = false;
});
for (const k of ['vibrate', 'boxes', 'share']) {
  $(`opt-${k}`).addEventListener('change', e => { opts[k] = e.target.checked; localStorage.setItem(`opt-${k}`, opts[k] ? '1' : '0'); });
}
$('save-key').addEventListener('click', () => {
  opts.key = $('opt-key').value.trim();
  if (opts.key) localStorage.setItem('opt-key', opts.key); else localStorage.removeItem('opt-key');
  toast(opts.key ? 'API 키 저장됨' : 'API 키 삭제됨');
  $('settings').hidden = true;
});

// 갤러리
$('gallery-btn').addEventListener('click', openGallery);
async function openGallery() {
  const grid = $('gallery-grid');
  grid.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src));
  const photos = await listPhotos();
  grid.innerHTML = photos.length ? '' : '<div class="empty">아직 찍은 사진이 없어요</div>';
  for (const p of photos) {
    const img = document.createElement('img');
    img.src = URL.createObjectURL(p.blob);
    img.addEventListener('click', () => openViewer(p));
    grid.appendChild(img);
  }
  $('gallery').hidden = false;
}

let viewing = null;
function openViewer(p) {
  viewing = p;
  $('viewer-img').src = URL.createObjectURL(p.blob);
  $('viewer').hidden = false;
}
$('viewer-close').addEventListener('click', () => { $('viewer').hidden = true; URL.revokeObjectURL($('viewer-img').src); });
$('viewer-save').addEventListener('click', () => viewing && exportPhoto(viewing.blob, viewing.time));
$('viewer-del').addEventListener('click', async () => {
  if (!viewing || !confirm('이 사진을 삭제할까요?')) return;
  await deletePhoto(viewing.id);
  $('viewer').hidden = true; refreshThumb(); openGallery();
});

// Claude 정밀 분석
$('claude-btn').addEventListener('click', async () => {
  if (!opts.key) { toast('설정에서 Anthropic API 키를 먼저 입력해주세요'); $('settings-btn').click(); return; }
  const m = viewMap(); if (!m) return;
  const k = Math.min(1, 1280 / Math.max(m.sw, m.sh));
  const c = document.createElement('canvas'); c.width = Math.round(m.sw * k); c.height = Math.round(m.sh * k);
  const cx = c.getContext('2d');
  if (S.mirror) { cx.translate(c.width, 0); cx.scale(-1, 1); }
  cx.drawImage(video, m.sx, m.sy, m.sw, m.sh, 0, 0, c.width, c.height);

  const body = $('sheet-body');
  body.innerHTML = '<div class="loading">Claude가 장면을 보고 있어요… 🤔</div>';
  $('sheet').hidden = false;
  try {
    const r = await analyzeWithClaude(opts.key, c);
    const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    body.innerHTML = `
      <div class="sec"><span class="big-score">${esc(r.score)}</span> 점 · ${esc(r.scene)}</div>
      <div class="sec"><h4>📐 구도</h4><p>${esc(r.composition)}</p></div>
      <div class="sec"><h4>🎨 색감·빛</h4><p>${esc(r.color)}</p></div>
      <div class="sec"><h4>✅ 지금 해보세요</h4><ul>${r.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
      <button class="primary" id="apply-claude">추천 보정 적용하기</button>`;
    $('apply-claude').addEventListener('click', () => {
      const f = r.filter, cl = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
      S.customF = { b: cl(f.brightness, 0.8, 1.3), c: cl(f.contrast, 0.8, 1.3), s: cl(f.saturation, 0, 1.5), w: cl(f.warmth, -0.6, 0.6) };
      setFilter('claude');
      $('sheet').hidden = true;
      toast('Claude 추천 보정 적용됨');
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="loading">${String(e.message || e).replace(/</g, '&lt;')}</div>`;
  }
});

// ---------- 기타 ----------
let toastTimer;
function toast(t) {
  const el = $('toast'); el.textContent = t; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.stream && S.stream.getVideoTracks().every(t => t.readyState === 'ended')) startCamera().catch(() => {});
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
