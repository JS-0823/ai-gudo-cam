// AI 구도캠 — 1단계: 후면 카메라 + 삼분할 격자 + 수평계 + 촬영·저장 / 2단계: AI 분석(js/ai.js)
import { setupAI } from './ai.js';

const $ = id => document.getElementById(id);
const video = $('video'), viewfinder = $('viewfinder'), stage = $('stage');

const state = {
  stream: null,
  grid: localStorage.getItem('grid') !== 'off',
  tilt: 0,            // 화면 평면 기준 기울기(°)
  motionOn: false,
  flat: false,        // 폰을 바닥과 평행하게 든 상태 (탑뷰)
  lastFile: null,     // 마지막 촬영 사진 (File)
  lastUrl: null,
};

// ---------- 시작 ----------
$('start-btn').addEventListener('click', async () => {
  const hint = $('start-hint');
  hint.textContent = '';
  // 기울기 센서 권한은 반드시 탭 이벤트 안에서 먼저 요청 (iOS 규칙)
  const motionReq = requestMotion();
  try {
    await startCamera();
  } catch (e) {
    console.error(e);
    hint.textContent = !window.isSecureContext
      ? 'HTTPS 주소에서만 카메라를 쓸 수 있어요.'
      : e.name === 'NotAllowedError'
        ? '카메라 권한이 거부됐어요. 설정 > Safari > 카메라 에서 허용해 주세요.'
        : `카메라를 켤 수 없어요 (${e.name})`;
    return;
  }
  await motionReq;
  $('start-screen').hidden = true;
  $('camera-screen').hidden = false;
  layout();
});

async function startCamera() {
  state.stream?.getTracks().forEach(t => t.stop());
  const base = { width: { ideal: 4032 }, height: { ideal: 3024 } };
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: { exact: 'environment' } } });
  } catch (e) {
    if (e.name === 'NotAllowedError') throw e;
    // 후면 카메라가 없는 기기(PC 등)에서는 아무 카메라나
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: 'environment' } });
  }
  video.srcObject = state.stream;
  await video.play();
  video.addEventListener('resize', layout);
}

// 앱이 백그라운드에 갔다 돌아오면 iOS가 카메라를 끊는 경우가 있어 다시 연결
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.stream) return;
  const live = state.stream.getVideoTracks().some(t => t.readyState === 'live');
  if (!live) startCamera().catch(() => toast('카메라를 다시 켜려면 앱을 새로 열어주세요'));
  else video.play().catch(() => {});
});

// ---------- 뷰파인더 크기: 영상 비율 그대로 → 격자 = 실제 사진의 삼분할 ----------
function layout() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  const W = stage.clientWidth, H = stage.clientHeight;
  const a = vw / vh;
  let w = W, h = W / a;
  if (h > H) { h = H; w = H * a; }
  viewfinder.style.width = `${Math.round(w)}px`;
  viewfinder.style.height = `${Math.round(h)}px`;
}
window.addEventListener('resize', layout);

// ---------- 삼분할 격자 ----------
function renderGrid() {
  $('grid').classList.toggle('off', !state.grid);
  $('grid-btn').setAttribute('aria-pressed', String(state.grid));
  $('grid-btn').textContent = state.grid ? '격자 켜짐' : '격자 꺼짐';
}
$('grid-btn').addEventListener('click', () => {
  state.grid = !state.grid;
  localStorage.setItem('grid', state.grid ? 'on' : 'off');
  renderGrid();
});
renderGrid();

// ---------- 수평계 ----------
async function requestMotion() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      const r = await DeviceMotionEvent.requestPermission();
      if (r !== 'granted') { toast('수평계를 쓰려면 동작 센서 권한을 허용해 주세요'); return; }
    }
  } catch (e) { console.warn(e); return; }
  window.addEventListener('devicemotion', onMotion);
}

function onMotion(e) {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x == null || g.y == null) return;
  state.motionOn = true;
  // 화면과 수직(폰을 바닥과 평행)에 가까우면 좌우 기울기가 의미 없음
  state.flat = Math.abs(g.z) > 8.5;
  // 중력 방향의 화면 평면 각도 → 가장 가까운 90° 기준 편차
  // (세로/가로로 들어도, iOS/Android 부호가 반대여도 같은 결과)
  const ang = Math.atan2(g.x, g.y) * 180 / Math.PI;
  const dev = ang - Math.round(ang / 90) * 90;
  state.tilt += (dev - state.tilt) * 0.25;   // 떨림 완화
}

function renderLevel() {
  const el = $('level');
  el.hidden = !state.motionOn || state.flat;
  if (!el.hidden) {
    const t = state.tilt;
    $('level-line').style.transform = `rotate(${t.toFixed(2)}deg)`;
    $('level-text').textContent = `${Math.abs(t) < 0.5 ? 0 : Math.abs(t).toFixed(0)}°`;
    el.classList.toggle('ok', Math.abs(t) < 1);
  }
  requestAnimationFrame(renderLevel);
}
requestAnimationFrame(renderLevel);

// ---------- 촬영 ----------
$('shutter').addEventListener('click', capture);

async function capture() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return;
  const flash = $('flash');
  flash.classList.add('on'); setTimeout(() => flash.classList.remove('on'), 60);

  const c = document.createElement('canvas');
  c.width = vw; c.height = vh;
  c.getContext('2d').drawImage(video, 0, 0, vw, vh);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
  if (!blob) { toast('사진을 만들 수 없어요'); return; }

  const name = `AIgudo_${stamp()}.jpg`;
  state.lastFile = new File([blob], name, { type: 'image/jpeg' });
  if (state.lastUrl) URL.revokeObjectURL(state.lastUrl);
  state.lastUrl = URL.createObjectURL(blob);
  $('thumb').src = state.lastUrl;
  openPreview();
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function openPreview() {
  if (!state.lastUrl) return;
  $('preview-img').src = state.lastUrl;
  $('preview').hidden = false;
}
$('thumb-btn').addEventListener('click', openPreview);
$('preview-close').addEventListener('click', () => { $('preview').hidden = true; });
$('preview').addEventListener('click', e => { if (e.target.id === 'preview') $('preview').hidden = true; });

// 저장: iPhone은 공유 시트 → "이미지 저장" 으로 사진 앱에 저장
// (공유는 탭 직후에만 허용되므로, 사진을 미리 만들어두고 버튼 탭에서 바로 호출)
$('preview-save').addEventListener('click', async () => {
  const file = state.lastFile;
  if (!file) return;
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;   // 사용자가 공유 시트를 닫음
      console.warn(e);
    }
  }
  // 공유를 못 쓰는 브라우저: 파일 다운로드
  const a = document.createElement('a');
  a.href = state.lastUrl; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
});

// ---------- 공통 ----------
let toastTimer;
export function toast(msg, ms = 2200) {
  const el = $('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

setupAI({ video, toast });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
