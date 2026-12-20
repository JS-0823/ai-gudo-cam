// AI 구도캠 — 카메라 · 구도 카탈로그 · 수평계 · 촬영/포트폴리오 · 주간 챌린지
import { PATTERNS, byId, miniSvg, weeklyChallenge } from './patterns.js';
import { addPhoto, putPhoto, getPhoto, deletePhoto, listPhotos, prevScore } from './store.js';
import { setupAI, reviewPhoto, esc } from './ai.js';
import { setupLookEditor } from './edit.js';

const $ = id => document.getElementById(id);
const video = $('video'), viewfinder = $('viewfinder'), stage = $('stage');

const state = {
  stream: null,
  pattern: localStorage.getItem('pattern') || 'thirds',
  dz: 1, hwZoom: 1,   // 디지털 확대 배율 (카메라 줌 미지원일 때) · 카메라 줌 배율
  tilt: 0, pitch: 0, motionOn: false, orientOn: false, flat: false,
  current: null,      // 지금 보고 있는 사진 { id, blob, time, review }
  currentUrl: null,
};

// ================= 시작 / 카메라 =================
// 한 번 카메라를 허용하면 다음부터는 시작 버튼 없이 바로 켜요 (iOS 가 권한을 기억하면 팝업도 안 떠요)
async function boot(fromTap) {
  const hint = $('start-hint');
  hint.textContent = '';
  // 동작 센서 권한은 맨 처음 한 번만 자동으로 물어요. 그 뒤로는 "수평계" 버튼을 눌렀을 때만.
  const askMotion = fromTap && !localStorage.getItem('motion-asked');
  if (askMotion) localStorage.setItem('motion-asked', '1');
  const motionReq = askMotion ? requestMotion(true) : Promise.resolve(listenMotion());
  try {
    await startCamera();
  } catch (e) {
    console.error(e);
    if (!fromTap) return;                    // 자동 시작 실패 → 시작 화면 그대로
    hint.textContent = !window.isSecureContext ? 'HTTPS 주소에서만 카메라를 쓸 수 있어요.'
      : e.name === 'NotAllowedError' ? '카메라 권한이 거부됐어요. 설정 > 앱 > Safari > 카메라 에서 허용해 주세요.'
      : `카메라를 켤 수 없어요 (${e.name})`;
    return;
  }
  localStorage.setItem('cam-ok', '1');
  await motionReq;
  $('start-screen').hidden = true;
  $('camera-screen').hidden = false;
  layout();
  refreshThumb();
  setTimeout(() => { if (!state.motionOn && needsMotionPermission()) $('motion-btn').hidden = false; }, 1500);
}
$('start-btn').addEventListener('click', () => boot(true));

// 렌즈: iOS Safari 는 초광각(0.5×)·망원 렌즈를 각각 다른 카메라로 보여줘요 → 버튼으로 바꿔 끼우기
async function startCamera(lensId = localStorage.getItem('lens-id')) {
  state.stream?.getTracks().forEach(t => t.stop());
  const base = { width: { ideal: 4032 }, height: { ideal: 3024 } };
  const get = video => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, ...video } });
  state.stream = null;
  if (lensId) {
    try { state.stream = await get({ deviceId: { exact: lensId } }); }
    catch (e) { if (e.name === 'NotAllowedError') throw e; localStorage.removeItem('lens-id'); lensId = null; }
  }
  if (!state.stream) {
    try { state.stream = await get({ facingMode: { exact: 'environment' } }); }
    catch (e) {
      if (e.name === 'NotAllowedError') throw e;
      state.stream = await get({ facingMode: 'environment' });
    }
  }
  video.srcObject = state.stream;
  await video.play();
  video.addEventListener('resize', layout);
  state.lensId = lensId || state.stream.getVideoTracks()[0]?.getSettings?.().deviceId;
  setupLenses().catch(() => {});
  setupZoom();
}

async function setupLenses() {
  const bar = $('lens');
  if (!state.lenses) {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.label);
    const back = cams.filter(d => !/front|전면|facetime/i.test(d.label));
    const ultra = back.find(d => /ultra ?wide|초광각/i.test(d.label));
    const tele = back.find(d => /tele|망원/i.test(d.label));
    const wide = back.find(d => !/ultra|초광각|tele|망원|dual|듀얼|triple|트리플|desk|데스크/i.test(d.label));
    state.lenses = [
      ultra && { name: '0.5×', id: ultra.deviceId },
      (ultra || tele) && { name: '1×', id: wide?.deviceId || '' },
      tele && { name: '망원', id: tele.deviceId },
    ].filter(Boolean);
  }
  if (state.lenses.length < 2) { bar.hidden = true; return; }
  const cur = state.lenses.find(l => l.id && l.id === state.lensId) || state.lenses.find(l => l.name === '1×');
  bar.innerHTML = state.lenses.map(l => `<button data-id="${esc(l.id)}" class="${l === cur ? 'on' : ''}">${l.name}</button>`).join('');
  bar.hidden = false;
}
$('lens').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || b.classList.contains('on')) return;
  const id = b.dataset.id;
  id ? localStorage.setItem('lens-id', id) : localStorage.removeItem('lens-id');
  try { await startCamera(id || null); layout(); }
  catch { toast('렌즈를 바꿀 수 없어요'); }
});

// 두 손가락으로 확대/축소 — 카메라가 줌을 지원하면 카메라 줌, 아니면 화면 가운데를 키우는 디지털 확대
// (디지털 확대로 찍으면 보이는 가운데 부분만 잘라서 저장해요)
const DZ_MAX = 4;
let zoomCap = null, pinch = null;
function setupZoom() {
  const track = state.stream.getVideoTracks()[0];
  const c = track?.getCapabilities?.().zoom;
  zoomCap = c && c.max > c.min ? { min: c.min, max: Math.min(c.max, 10), track } : null;
  state.hwZoom = zoomCap ? (track.getSettings().zoom || zoomCap.min) : 1;
  setDigitalZoom(1);
}
function setDigitalZoom(z) {
  state.dz = Math.min(DZ_MAX, Math.max(1, z));
  $('frame').style.setProperty('--dz', state.dz.toFixed(3));
}
function setHwZoom(z) {
  state.hwZoom = Math.min(zoomCap.max, Math.max(zoomCap.min, z));
  zoomCap.track.applyConstraints({ advanced: [{ zoom: state.hwZoom }] }).catch(() => {});
}
const currentZoom = () => (zoomCap ? state.hwZoom : state.dz);
function showZoomLevel() {
  const zl = $('zoom-level'); zl.textContent = `${currentZoom().toFixed(1)}×`; zl.hidden = false;
  clearTimeout(zl._t); zl._t = setTimeout(() => { zl.hidden = true; }, 900);
}
viewfinder.addEventListener('touchstart', e => {
  if (e.touches.length !== 2 || !state.stream) return;
  const [a, b] = e.touches;
  pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: currentZoom() };
}, { passive: true });
viewfinder.addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const [a, b] = e.touches;
  const z = pinch.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d;
  zoomCap ? setHwZoom(z) : setDigitalZoom(z);
  showZoomLevel();
}, { passive: false });
viewfinder.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.stream) return;
  const live = state.stream.getVideoTracks().some(t => t.readyState === 'live');
  if (!live) startCamera().catch(() => toast('카메라를 다시 켜려면 앱을 새로 열어주세요'));
  else video.play().catch(() => {});
});

// 뷰파인더 크기는 CSS 가 정해요 (가운데 남는 공간 전체). 여기서는 영상 비율만 알려줘서
// #frame(영상+구도선+점+줌 틀)이 그 공간을 cover 로 채우게 해요 → 위아래 바와 절대 안 겹침
function layout() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  viewfinder.style.setProperty('--ar', (vw / vh).toFixed(5));
}
window.addEventListener('resize', layout);

// ================= 구도 카탈로그 =================
function setPattern(id, fromAI = false) {
  const p = byId(id);
  state.pattern = p.id;
  if (!fromAI) localStorage.setItem('pattern', p.id);
  $('grid').innerHTML = p.svg();
  $('pattern-name').textContent = p.name;
  $('pattern-ai').hidden = !fromAI;
  document.querySelectorAll('.cat-card').forEach(c => c.classList.toggle('active', c.dataset.id === p.id));
  if (p.tip && !fromAI) showTip(`${p.name} · ${p.tip}`);   // AI 코치 중엔 화살표만 보이게
}

let tipTimer;
function showTip(text) {
  const el = $('pattern-tip');
  el.textContent = text; el.hidden = false; el.classList.remove('out');
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => { el.classList.add('out'); setTimeout(() => { el.hidden = true; }, 400); }, 2600);
}

$('catalog-grid').innerHTML = PATTERNS.map(p => `
  <button class="cat-card" data-id="${p.id}">
    ${miniSvg(p)}
    <div class="cat-text">
      <b>${esc(p.name)}</b>
      <p>${esc(p.desc)}</p>
      ${p.best ? `<span class="cat-best">${esc(p.best)}</span>` : ''}
    </div>
  </button>`).join('');
$('catalog-grid').addEventListener('click', e => {
  const card = e.target.closest('.cat-card'); if (!card) return;
  setPattern(card.dataset.id);
  $('catalog').hidden = true;
});
$('pattern-btn').addEventListener('click', () => { $('catalog').hidden = false; });
setPattern(state.pattern);
$('pattern-tip').hidden = true;

// ================= 수평계 =================
// iOS 는 동작 센서 권한을 버튼 탭에서만 물어볼 수 있어요. 자동 시작 때는 묻지 않고,
// 센서가 안 들어오면 작은 "수평계" 버튼을 보여줘서 필요할 때만 허용하게 해요.
const needsMotionPermission = () => typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
async function requestMotion(quiet) {
  try {
    if (needsMotionPermission() && await DeviceMotionEvent.requestPermission() !== 'granted') {
      if (!quiet) toast('수평계를 쓰려면 동작 센서 권한을 허용해 주세요');
      return;
    }
  } catch (e) { console.warn(e); return; }
  listenMotion();
}
let motionListening = false;
function listenMotion() {
  if (motionListening) return;
  motionListening = true;
  window.addEventListener('devicemotion', e => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null || g.y == null) return;
    state.motionOn = true;
    $('motion-btn').hidden = true;
    state.flat = Math.abs(g.z) > 8.5;                         // 바닥과 평행(탑뷰)
    // 앞뒤 기울기(pitch): 0° = 폰을 똑바로 세움, ±90° = 바닥과 평행 (기울기 센서가 따로 안 오면 이 값 사용)
    if (!state.orientOn) state.pitch = Math.atan2(g.z, Math.hypot(g.x, g.y)) * 180 / Math.PI;
    const ang = Math.atan2(g.x, g.y) * 180 / Math.PI;         // 화면 평면에서 중력 방향
    const dev = ang - Math.round(ang / 90) * 90;              // 가장 가까운 90° 기준 편차
    state.tilt += (dev - state.tilt) * 0.25;
  });
}
// DeviceOrientation 이 오면 앞뒤 기울기는 그 값(beta)을 사용 — 세로로 똑바로 들면 beta ≈ 90°
window.addEventListener('deviceorientation', e => {
  if (e.beta == null) return;
  state.orientOn = true;
  state.pitch = e.beta - 90;
});
$('motion-btn').addEventListener('click', () => requestMotion(false));
(function renderLevel() {
  const el = $('level');
  el.hidden = !state.motionOn || state.flat;
  if (!el.hidden) {
    const t = state.tilt;
    $('level-line').style.transform = `rotate(${t.toFixed(2)}deg)`;
    $('level-text').textContent = `${Math.abs(t) < 0.5 ? 0 : Math.abs(t).toFixed(0)}°`;
    el.classList.toggle('ok', Math.abs(t) < 1);
  }
  requestAnimationFrame(renderLevel);
})();

// ================= 촬영 =================
$('shutter').addEventListener('click', async () => {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return;
  const flash = $('flash');
  flash.classList.add('on'); setTimeout(() => flash.classList.remove('on'), 60);
  const c = document.createElement('canvas');
  // 디지털 확대 중이면 화면에 보이는 가운데만 잘라서
  const sw = Math.round(vw / state.dz), sh = Math.round(vh / state.dz);
  c.width = sw; c.height = sh;
  c.getContext('2d').drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, sw, sh);
  const stats = ai?.captureStats() || null;              // 성장 기록: 목표 구도 일치율 · 촬영 점수
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
  c.width = c.height = 0;                                // iOS: 큰 캔버스 메모리 바로 돌려주기
  if (!blob) { toast('사진을 만들 수 없어요'); return; }
  const id = await addPhoto(blob, { guide: state.pattern, edit: ai?.lastEdit() || null, match: stats?.match ?? null, score: stats?.score ?? null });
  const photo = await getPhoto(id);
  await openPhoto(photo, '방금 찍은 사진');
  showGrowth(photo);
  refreshThumb();
});

// 성장 루프: 찍은 직후 미리보기 위에 잠깐 — "목표 구도 일치율 92%" + "78점 (+14점)"
async function showGrowth(photo) {
  const el = $('growth');
  if (photo.score == null) { el.hidden = true; return; }
  const prev = await prevScore(photo);
  const d = prev == null ? null : photo.score - prev;
  el.innerHTML = `${photo.match != null ? `<b>목표 구도 일치율 ${photo.match}%</b>` : ''}
    <small>촬영 점수 ${photo.score}점${d == null ? '' : ` <span class="${d >= 0 ? 'up' : 'down'}">(${d >= 0 ? '+' : ''}${d}점)</span>`}</small>`;
  el.classList.remove('out'); el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.classList.add('out'); el._t = setTimeout(() => { el.hidden = true; }, 500); }, 3500);
}

async function refreshThumb() {
  const [p] = await listPhotos();
  const img = $('thumb');
  if (img.src) URL.revokeObjectURL(img.src);
  if (p) { img.src = URL.createObjectURL(p.blob); $('thumb-empty').hidden = true; }
  else { img.removeAttribute('src'); $('thumb-empty').hidden = false; }
}

// ================= 사진 보기 / 저장 / AI 평가 =================
async function openPhoto(photo, title) {
  state.current = photo;
  if (state.currentUrl) URL.revokeObjectURL(state.currentUrl);
  state.currentUrl = URL.createObjectURL(photo.blob);
  $('preview-title').textContent = title || new Date(photo.time).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  $('growth').hidden = true;
  renderReview(photo.review);
  $('preview').hidden = false;
  editor.open(photo).catch(e => console.error(e));
}

// 필름 색감 편집기: 손을 떼면 전체 해상도로 보정해서 저장 (원본은 photo.original 에 보관)
const editor = setupLookEditor({
  toast,
  onCommit: photo => {
    if (state.current?.id === photo.id) { URL.revokeObjectURL(state.currentUrl); state.currentUrl = URL.createObjectURL(photo.blob); }
    refreshThumb();
    if (!$('portfolio').hidden) renderPortfolio();
  },
});

function renderReview(r) {
  const btn = $('preview-review');
  btn.textContent = r ? '다시 평가' : 'AI 평가';
  if (!r) { $('review').innerHTML = ''; return; }
  const p = byId(r.pattern);
  $('review').innerHTML = `
    <div class="ai-top">
      <div class="ai-score">${esc(r.score)}<small>점</small></div>
      <div><span class="chip">${esc(p.name)} 구도</span><div class="ai-summary small">${esc(r.summary)}</div></div>
    </div>
    <section class="ai-sec"><h3>👍 좋은 점</h3><ul>${(r.good || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>
    <section class="ai-sec"><h3>🔧 다음엔 이렇게</h3><ul>${(r.improve || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>`;
}

$('preview-review').addEventListener('click', async () => {
  const photo = state.current; if (!photo) return;
  const btn = $('preview-review');
  btn.disabled = true; btn.textContent = '평가 중…';
  $('review').innerHTML = `<div class="ai-loading"><div class="spinner"></div>AI가 사진을 평가하고 있어요…</div>`;
  try {
    photo.review = await reviewPhoto(photo.blob);
    await putPhoto(photo);
    renderReview(photo.review);
    if (!$('portfolio').hidden) renderPortfolio();
  } catch (e) {
    $('review').innerHTML = `<div class="ai-error">${esc(e.message)}</div>`;
    btn.textContent = 'AI 평가';
    if (e.code === 'no_token' || e.code === 'bad_token') $('settings-btn').click();
  } finally { btn.disabled = false; }
});

// iPhone: 공유 시트 → "이미지 저장". 공유는 탭 직후에만 되므로 파일을 미리 만들어 둔 상태에서 호출
$('preview-save').addEventListener('click', async () => {
  const photo = state.current; if (!photo) return;
  if (editor.pending()) {
    // 보정 마무리 중이면 기다렸다가 (공유 시트는 탭 직후에만 열려서 한 번 더 눌러야 할 수 있어요)
    await editor.flush();
    toast('보정을 적용했어요. 한 번 더 눌러 저장해 주세요');
    return;
  }
  const file = new File([photo.blob], `AIgudo_${stamp(photo.time)}.jpg`, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
  }
  const a = document.createElement('a');
  a.href = state.currentUrl; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
});

$('preview-delete').addEventListener('click', async () => {
  const photo = state.current; if (!photo || !confirm('이 사진을 포트폴리오에서 삭제할까요?\n(사진 앱에 저장한 사진은 그대로예요)')) return;
  await deletePhoto(photo.id);
  $('preview').hidden = true;
  refreshThumb();
  if (!$('portfolio').hidden) renderPortfolio();
});

function stamp(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ================= 포트폴리오 + 주간 챌린지 =================
let gridUrls = [];
async function renderPortfolio() {
  const photos = await listPhotos();
  const ch = weeklyChallenge();
  const done = photos.filter(p => p.time >= ch.start && p.time < ch.end && p.review?.pattern === ch.pattern.id && p.review.score >= ch.minScore).length;
  const left = Math.ceil((ch.end - Date.now()) / 864e5);
  $('challenge').innerHTML = `
    <div class="challenge ${done >= ch.goal ? 'done' : ''}">
      ${miniSvg(ch.pattern)}
      <div class="ch-text">
        <span class="ch-label">이번 주 챌린지 · ${left}일 남음</span>
        <b>${esc(ch.pattern.name)} 구도로 ${ch.minScore}점 이상 ${ch.goal}장</b>
        <div class="ch-bar"><i style="width:${Math.min(100, done / ch.goal * 100)}%"></i></div>
        <span class="ch-count">${done >= ch.goal ? '달성! 🎉' : `${done} / ${ch.goal}`} <button class="ch-try" data-id="${ch.pattern.id}">이 구도로 찍기 ›</button></span>
      </div>
    </div>`;

  const reviewed = photos.filter(p => p.review);
  const avg = reviewed.length ? Math.round(reviewed.reduce((s, p) => s + p.review.score, 0) / reviewed.length) : null;
  const best = reviewed.length ? Math.max(...reviewed.map(p => p.review.score)) : null;
  $('stats').innerHTML = `
    <div class="stat"><b>${photos.length}</b><span>사진</span></div>
    <div class="stat"><b>${avg ?? '-'}</b><span>평균 점수</span></div>
    <div class="stat"><b>${best ?? '-'}</b><span>최고 점수</span></div>`;

  gridUrls.forEach(u => URL.revokeObjectURL(u));
  gridUrls = photos.map(p => URL.createObjectURL(p.blob));
  $('portfolio-grid').innerHTML = photos.length ? photos.map((p, i) => `
    <button class="pf-item" data-id="${p.id}">
      <img src="${gridUrls[i]}" alt="" loading="lazy" />
      ${p.review ? `<span class="pf-score">${p.review.score}</span>` : ''}
    </button>`).join('') : `<div class="empty">아직 사진이 없어요.<br />찍고 AI 평가를 받아 포트폴리오를 채워보세요.</div>`;
}

$('thumb-btn').addEventListener('click', async () => { await renderPortfolio(); $('portfolio').hidden = false; });
$('portfolio').addEventListener('click', async e => {
  const item = e.target.closest('.pf-item');
  if (item) { const p = await getPhoto(Number(item.dataset.id)); if (p) openPhoto(p); return; }
  const tryBtn = e.target.closest('.ch-try');
  if (tryBtn) { setPattern(tryBtn.dataset.id); $('portfolio').hidden = true; }
});

// ================= 공통 =================
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { $(b.dataset.close).hidden = true; resumeVideo(); }));
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) { s.hidden = true; resumeVideo(); } }));

// 카메라 화면이 멈추지 않게: 시트를 닫으면 영상 다시 재생, 영상이 1초 넘게 멈춰 있으면 재생 → 그래도 안 되면 카메라 다시 켜기
function resumeVideo() { if (state.stream && video.paused) video.play().catch(() => {}); }
const sheetOpen = () => [...document.querySelectorAll('.sheet')].some(s => !s.hidden);
let wd = { t: -1, since: 0, busy: false };
setInterval(async () => {
  if (document.hidden || $('camera-screen').hidden || !state.stream || sheetOpen() || wd.busy) { wd.since = 0; wd.t = -1; return; }
  const dead = !state.stream.getVideoTracks().some(t => t.readyState === 'live');
  if (!dead) {
    if (video.currentTime !== wd.t) { wd.t = video.currentTime; wd.since = 0; return; }
    wd.since ||= Date.now();
    const stuck = Date.now() - wd.since;
    if (stuck < 1000) return;
    if (stuck < 2500) { video.play().catch(() => {}); return; }
  }
  wd.busy = true; wd.since = 0;
  try { await startCamera(state.lensId); layout(); } catch (e) { console.warn(e); }
  finally { wd.busy = false; wd.t = -1; }
}, 500);

let toastTimer;
function toast(msg, ms = 2200) {
  const el = $('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

const ai = setupAI({
  video, toast,
  // 지금 폰 자세 (AI 에 실측값으로 보내고, 정렬 완료 판정에 씀). 센서가 없으면 null
  getPose: () => (state.motionOn ? { pitch: Math.round(state.pitch * 10) / 10, roll: Math.round(state.tilt * 10) / 10 } : null),
  // 햅틱 (아이폰 Safari 는 진동 API 를 지원하지 않아 조용히 넘어가요)
  haptic: ms => { try { navigator.vibrate?.(ms); } catch {} },
  // AI 노출값: 카메라가 노출 보정을 지원하면 바로 적용
  setExposure: ev => {
    const track = state.stream?.getVideoTracks()[0];
    const c = track?.getCapabilities?.().exposureCompensation;
    if (!c) return false;
    track.applyConstraints({ advanced: [{ exposureCompensation: Math.min(c.max, Math.max(c.min, ev)) }] }).catch(() => {});
    return true;
  },
  onPattern: id => setPattern(id, true),
  // AI 가 "여기까지 확대" 를 추천했을 때: 카메라가 줌을 지원하면 탭 한 번에 그 배율로 (target = 절대 배율)
  zoomTo: target => {
    if (!zoomCap) return false;
    setHwZoom(target); showZoomLevel();
    return true;
  },
  // 지금 배율 — supported: 카메라 줌 가능 / dz: 디지털 확대 배율
  getZoom: () => ({ supported: Boolean(zoomCap), cur: currentZoom(), dz: state.dz }),
  // AI 가 "더 넓게" 를 추천하면 0.5× 버튼을 깜빡여서 알려주기
  suggestWide: on => {
    const b = [...$('lens').querySelectorAll('button')].find(x => x.textContent === '0.5×');
    b?.classList.toggle('suggest', on && !b.classList.contains('on'));
  },
});

// 앱 버전 (⚙︎ 설정 아래에 보여요 — 아이폰에 새 버전이 들어왔는지 확인용)
const APP_VERSION = 'v20';
$('app-version').textContent = `앱 버전 ${APP_VERSION}`;

// 서비스 워커: 새 버전이 설치되면 자동으로 한 번 새로고침해서 바로 반영
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => reg.update()).catch(() => {});
  // 홈 화면 앱은 백그라운드에서 다시 열 때도 새 버전 확인
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then(r => r?.update()).catch(() => {});
  });
}

// 한 번 허용했으면 시작 버튼 없이 바로 카메라 켜기 (모든 준비가 끝난 뒤 실행)
if (localStorage.getItem('cam-ok') === '1') boot(false);
