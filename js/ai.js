// AI 코치 / 사진 평가 — Cloudflare Worker 를 통해 Claude 호출 (API 키는 Worker 에만 있음)
import { byId } from './patterns.js';
import { Tracker } from './track.js';

const DEFAULT_URL = 'https://ai-gudo-cam.sinjisub99.workers.dev';
const LIVE_MAX_MS = 3 * 60 * 1000;   // LIVE 코칭 자동 종료 (사용료 보호)
const LIVE_GAP_MS = 1200;            // 응답 후 다음 분석까지 쉬는 시간
const MOVE_TTL_MS = 8000;            // 화살표 표시 시간 (1회 분석, 주인공 없을 때)
const AIM_MAX_MS = 45000;            // 주인공 따라가기 최대 시간
const AIM_OK = 0.07;                 // 목표까지 이만큼(화면 너비 비율) 가까우면 OK
const PHONE_SAY = { left: '폰을 왼쪽으로', right: '폰을 오른쪽으로', up: '폰을 위로', down: '폰을 아래로' };
const COACH_SIDE = 640;              // 코치용 사진 크기 (작을수록 빨라요)

// AI 가 고른 움직임 → 큰 화살표 (dx/dy 는 화살표가 살짝 움직이는 방향)
const MOVE_ICON = {
  ok: ['✓', 0, 0], left: ['←', -10, 0], right: ['→', 10, 0], up: ['↑', 0, -10], down: ['↓', 0, 10],
  closer: ['＋', 0, 0], back: ['－', 0, 0], lower: ['⤓', 0, 10], higher: ['⤒', 0, -10],
};

const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const cfg = {
  get url() { return (localStorage.getItem('ai-url') || DEFAULT_URL).replace(/\/+$/, ''); },
  get token() { return localStorage.getItem('ai-token') || ''; },
};

class AIError extends Error { constructor(msg, code) { super(msg); this.code = code; } }

// ----- 크레딧 추정: Worker 가 호출마다 실제 사용량으로 계산한 요금을 모아서 남은 잔액을 추정 -----
const LOW_CREDIT = 0.5;
let notify = () => {};
const credit = {
  get base() { const v = localStorage.getItem('credit-base'); return v === null ? null : Number(v); },
  get spent() { return Number(localStorage.getItem('credit-spent') || 0); },
  get remaining() { return this.base === null ? null : Math.max(0, this.base - this.spent); },
  set(balance) {
    localStorage.setItem('credit-base', String(balance));
    localStorage.setItem('credit-spent', '0');
    localStorage.removeItem('credit-warned');
    localStorage.removeItem('credit-empty');
    checkCredit();
  },
  add(cost) {
    if (!(cost > 0)) return;
    localStorage.setItem('credit-spent', String(this.spent + cost));
    checkCredit();
  },
};
function checkCredit() {
  const r = credit.remaining, empty = localStorage.getItem('credit-empty') === '1';
  const low = empty || (r !== null && r <= LOW_CREDIT);
  const dot = $('credit-dot'); if (dot) dot.hidden = !low;
  if (low && !localStorage.getItem('credit-warned')) {
    localStorage.setItem('credit-warned', '1');
    notify(empty ? 'Anthropic 크레딧이 다 떨어졌어요. 충전해 주세요.' : `크레딧이 약 $${r.toFixed(2)} 남았어요. 충전할 때가 됐어요!`, 5000);
  }
}

/** Worker 호출 공통 */
async function callWorker(mode, frame, signal) {
  if (!cfg.token) throw new AIError('먼저 ⚙︎ 설정에서 앱 비밀번호를 입력해 주세요.', 'no_token');
  let res;
  try {
    res = await fetch(`${cfg.url}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-App-Token': cfg.token },
      body: JSON.stringify({ mode, image: frame.base64, width: frame.width, height: frame.height }),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new AIError('AI 서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.', 'network');
  }
  const data = await res.json().catch(() => ({}));
  if (data.code === 'no_credit') { localStorage.setItem('credit-empty', '1'); localStorage.removeItem('credit-warned'); checkCredit(); }
  if (!res.ok || !data.result) throw new AIError(data.error || `서버 오류 (${res.status})`, data.code);
  credit.add(data.usage?.cost_usd);
  return data.result;
}

/** 영상/이미지를 긴 변 maxSide 로 줄여 JPEG base64 로 */
export function toFrame(source, sw, sh, maxSide = 1280) {
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL('image/jpeg', 0.82);
  return { canvas: c, dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1), width: c.width, height: c.height };
}

/** 촬영한 사진 AI 평가 */
export async function reviewPhoto(blob) {
  const bmp = await createImageBitmap(blob);
  const frame = toFrame(bmp, bmp.width, bmp.height);
  bmp.close?.();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 90_000);
  try { return await callWorker('review', frame, ctrl.signal); }
  catch (e) { if (e.name === 'AbortError') throw new AIError('응답이 너무 오래 걸려요. 다시 시도해 주세요.'); throw e; }
  finally { clearTimeout(t); }
}

/**
 * 촬영 화면 AI 코치
 * @param video   <video>
 * @param toast   알림 함수
 * @param onPattern (patternId) => void  AI 가 추천한 구도로 오버레이 변경
 */
export function setupAI({ video, toast, onPattern }) {
  const btn = $('ai-btn'), liveBtn = $('live-btn'), coach = $('coach'), move = $('move');
  let busy = false, live = false, liveStart = 0, liveTimer = null, ctrl = null, moveTimer = null, last = null;
  const tracker = new Tracker(), aim = $('aim');
  let aimRaf = 0, aimTarget = null, aimStart = 0, lostSince = 0;

  notify = toast;
  checkCredit();

  // ----- 설정 -----
  const fmt = v => (Math.round(v * 100) / 100).toString();
  const openSettings = () => {
    $('set-token').value = cfg.token; $('set-url').value = cfg.url;
    const r = credit.remaining;
    $('set-credit').value = r === null ? '' : fmt(r);
    const st = $('credit-status');
    st.textContent = r === null ? '잔액을 입력하면 $0.50 이하가 될 때 알려드려요.'
      : `추정 남은 크레딧 $${r.toFixed(2)} · 입력 후 이 앱에서 $${credit.spent.toFixed(3)} 사용 (같은 키를 다른 곳에서 쓴 건 포함 안 됨)`;
    st.classList.toggle('low', localStorage.getItem('credit-empty') === '1' || (r !== null && r <= LOW_CREDIT));
    $('settings').hidden = false;
  };
  $('settings-btn').addEventListener('click', openSettings);
  $('set-save').addEventListener('click', () => {
    const t = $('set-token').value.trim(), u = $('set-url').value.trim().replace(/\/+$/, '');
    t ? localStorage.setItem('ai-token', t) : localStorage.removeItem('ai-token');
    u && u !== DEFAULT_URL ? localStorage.setItem('ai-url', u) : localStorage.removeItem('ai-url');
    const c = $('set-credit').value.trim();
    const r = credit.remaining;
    if (c === '') { localStorage.removeItem('credit-base'); localStorage.removeItem('credit-empty'); checkCredit(); }
    else if (Number(c) >= 0 && (r === null || fmt(r) !== fmt(Number(c)))) credit.set(Number(c));   // 바뀐 경우만 새 잔액으로
    $('settings').hidden = true;
    toast('저장했어요');
  });
  $('set-test').addEventListener('click', async () => {
    const url = $('set-url').value.trim().replace(/\/+$/, '') || DEFAULT_URL;
    const token = $('set-token').value.trim();
    try {
      const h = await fetch(`${url}/health`, { cache: 'no-store' }).then(r => r.json());
      if (!h.apiKey || !h.appToken) { toast(`서버는 켜져 있지만 Secret 이 빠졌어요: ${!h.apiKey ? 'ANTHROPIC_API_KEY ' : ''}${!h.appToken ? 'APP_TOKEN' : ''}`, 4000); return; }
      // 이미지 없이 보내면: 비밀번호가 맞으면 400, 틀리면 401
      const r = await fetch(`${url}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: '{}' });
      toast(r.status === 401 ? '서버 연결 OK, 하지만 앱 비밀번호가 틀렸어요' : r.status === 400 ? '연결 성공! 비밀번호도 맞아요 ✅' : `응답 코드 ${r.status}`, 3500);
    } catch {
      toast('AI 서버에 연결할 수 없어요. 주소와 배포 상태를 확인해 주세요.', 3500);
    }
  });

  // ----- 코치 1회 -----
  async function analyzeOnce() {
    if (busy || !video.videoWidth) return;
    busy = true; btn.classList.add('busy');
    if (!live || !last) showCoach('…', '보는 중…', '', true);
    ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const frame = toFrame(video, video.videoWidth, video.videoHeight, COACH_SIDE);
      const r = await callWorker('coach', frame, ctrl.signal);
      last = { ...r, thumb: frame.dataUrl, at: Date.now() };
      onPattern(r.pattern, true);
      const positional = ['left', 'right', 'up', 'down', 'ok'].includes(r.move);
      if (r.has_subject && positional && tracker.start(frame.canvas, frame.width, frame.height, r.subject.x, r.subject.y)) {
        startAim(r);                         // 주인공을 따라가며 목표 지점까지 안내
      } else {
        stopAim();
        showCoach(r.score, r.say, r.color, false, false, r.move === 'ok');
        showMove(r.move);
      }
    } catch (e) {
      if (e.name === 'AbortError') { if (live) showCoach('--', '응답이 늦어요. 다시 볼게요'); else showCoach('!', '응답이 늦어요. 다시 눌러 주세요', '', false, true); }
      else {
        showCoach('!', e.message, '', false, true); move.hidden = true; stopAim();
        if (e.code === 'no_token' || e.code === 'bad_token') { stopLive(); openSettings(); }
        else if (live) stopLive('오류로 LIVE 코칭을 멈췄어요');
      }
    } finally {
      clearTimeout(timeout);
      busy = false; btn.classList.remove('busy');
    }
  }

  btn.addEventListener('click', () => {
    if (live) { stopLive('LIVE 코칭을 껐어요'); return; }
    analyzeOnce();
  });

  // ----- LIVE 코칭: 응답이 오면 잠깐 쉬고 다시 분석 -----
  async function liveLoop() {
    if (!live) return;
    if (Date.now() - liveStart > LIVE_MAX_MS) { stopLive('LIVE 코칭 3분이 지나 자동으로 껐어요'); return; }
    if (document.visibilityState === 'visible' && !anySheetOpen()) await analyzeOnce();
    if (live) liveTimer = setTimeout(liveLoop, LIVE_GAP_MS);
  }
  function startLive() {
    if (!cfg.token) { toast('먼저 앱 비밀번호를 입력해 주세요'); openSettings(); return; }
    if (!localStorage.getItem('live-ok')) {
      if (!confirm('LIVE 코칭은 몇 초마다 AI 를 호출해서 그만큼 API 사용료가 나와요. (3분 뒤 자동 종료)\n켤까요?')) return;
      localStorage.setItem('live-ok', '1');
    }
    live = true; liveStart = Date.now();
    liveBtn.setAttribute('aria-pressed', 'true');
    btn.innerHTML = 'STOP<small>LIVE</small>';
    liveLoop();
  }
  function stopLive(msg) {
    if (!live) return;
    live = false; clearTimeout(liveTimer); ctrl?.abort();
    liveBtn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = 'AI<small>코치</small>';
    if (msg) toast(msg);
  }
  liveBtn.addEventListener('click', () => (live ? stopLive('LIVE 코칭을 껐어요') : startLive()));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') stopLive(); });

  // ----- 화면 위 코치 배너 / 큰 화살표 -----
  function showCoach(score, text, sub = '', loading = false, error = false, ok = false) {
    $('coach-score').textContent = score;
    $('coach-text').textContent = text;
    $('coach-sub').textContent = sub;
    coach.classList.toggle('loading', loading);
    coach.classList.toggle('error', error);
    coach.classList.toggle('ok', ok);
    coach.hidden = false;
  }
  function hideCoach() { coach.hidden = true; move.hidden = true; stopAim(); }
  coach.addEventListener('click', () => {
    if (!last || coach.classList.contains('error') || coach.classList.contains('loading')) { hideCoach(); return; }
    renderDetail(last);
    $('ai-sheet').hidden = false;
  });

  function showMove(m, keep = false) {
    clearTimeout(moveTimer);
    if (keep && !move.hidden && move.dataset.m === m) return;   // 같은 화살표면 애니메이션 유지
    move.dataset.m = m;
    const [icon, dx, dy] = MOVE_ICON[m] || MOVE_ICON.ok;
    $('move-icon').textContent = icon;
    move.style.setProperty('--dx', dx + 'px');
    move.style.setProperty('--dy', dy + 'px');
    move.classList.toggle('ok', m === 'ok');
    move.classList.remove('fade');
    move.hidden = false;
    if (!live && !keep) moveTimer = setTimeout(() => move.classList.add('fade'), MOVE_TTL_MS);
  }

  // ----- 주인공 따라가기: 흰 점(지금) → 민트 원(목표) -----
  function startAim(r) {
    stopAim();
    aimTarget = r; aimStart = Date.now(); lostSince = 0;
    const ring = $('aim-ring');
    ring.style.left = `${r.target.x * 100}%`; ring.style.top = `${r.target.y * 100}%`;
    $('aim-label').textContent = r.subject.label || '주인공';
    aim.hidden = false; aim.classList.remove('ok');
    let lastT = 0;
    const tick = t => {
      aimRaf = requestAnimationFrame(tick);
      if (t - lastT < 66) return;            // 초당 약 15번
      lastT = t;
      if (Date.now() - aimStart > AIM_MAX_MS) { stopAim(); move.hidden = true; return; }
      updateAim(tracker.find(video));
    };
    aimRaf = requestAnimationFrame(tick);
  }
  function stopAim() {
    cancelAnimationFrame(aimRaf); aimRaf = 0; aimTarget = null;
    if (aim) aim.hidden = true;
  }
  function updateAim(pos) {
    const r = aimTarget, dot = $('aim-dot'), line = $('aim-line');
    if (!pos) {
      lostSince ||= Date.now();
      if (Date.now() - lostSince > 1200) {
        dot.hidden = true; line.style.display = 'none'; move.hidden = true;
        showCoach(r.score, `${r.subject.label || '주인공'}을(를) 놓쳤어요`, 'AI 코치를 다시 눌러 주세요');
      }
      return;
    }
    lostSince = 0;
    dot.hidden = false; line.style.display = '';
    dot.style.left = `${pos.x * 100}%`; dot.style.top = `${pos.y * 100}%`;
    line.setAttribute('x1', pos.x * 100); line.setAttribute('y1', pos.y * 100);
    line.setAttribute('x2', r.target.x * 100); line.setAttribute('y2', r.target.y * 100);
    const k = aim.clientHeight / Math.max(1, aim.clientWidth);   // 세로 거리를 가로 기준으로
    const dx = r.target.x - pos.x, dy = (r.target.y - pos.y) * k, dist = Math.hypot(dx, dy);
    const ok = dist < AIM_OK;
    aim.classList.toggle('ok', ok);
    if (ok) {
      showCoach(r.score, '✓ 여기서 찍으세요!', r.color, false, false, true);
      showMove('ok');
      return;
    }
    // 주인공이 화면에서 오른쪽으로 가야 하면 → 폰은 왼쪽으로
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'up' : 'down');
    const amount = dist > 0.25 ? '많이' : dist > 0.13 ? '조금 더' : '살짝만';
    showCoach(r.score, `${PHONE_SAY[dir]} ${amount}`, '흰 점이 민트 원 안에 들어가면 돼요');
    showMove(dir, true);
  }

  function renderDetail(r) {
    const p = byId(r.pattern);
    $('ai-body').innerHTML = `
      <div class="ai-top">
        <img src="${r.thumb}" alt="분석한 화면" />
        <div>
          <div class="ai-score">${esc(r.score)}<small>점</small></div>
          <div class="ai-scene">추천 구도 · ${esc(p.name)}</div>
        </div>
      </div>
      <div class="ai-summary">${esc(r.say)}</div>
      <section class="ai-sec"><h3>💡 이유</h3><p>${esc(r.why)}</p></section>
      <section class="ai-sec"><h3>🎨 색감·밝기</h3><p>${esc(r.color)}</p></section>
      <p class="note">화살표 방향으로 폰을 움직여 <b>흰 점(주인공)</b>을 <b class="mint">민트 원</b> 안에 넣으세요. ✓ 가 나오면 바로 찍으면 돼요!</p>`;
  }

  return { stopLive };
}

function anySheetOpen() { return [...document.querySelectorAll('.sheet')].some(s => !s.hidden); }
