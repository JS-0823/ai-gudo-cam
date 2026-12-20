// AI 코치 / 사진 평가 — Cloudflare Worker 를 통해 Claude 호출 (API 키는 Worker 에만 있음)
import { byId } from './patterns.js';

const DEFAULT_URL = 'https://ai-gudo-cam-api.sinjisub99.workers.dev';
const LIVE_MAX_MS = 3 * 60 * 1000;   // LIVE 코칭 자동 종료 (사용료 보호)
const LIVE_GAP_MS = 2500;            // 응답 후 다음 분석까지 쉬는 시간
const BOX_TTL_MS = 15000;            // 한 번 분석한 박스 가이드 표시 시간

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
  return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1), width: c.width, height: c.height };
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
  const btn = $('ai-btn'), liveBtn = $('live-btn'), coach = $('coach'), boxes = $('boxes');
  let busy = false, live = false, liveStart = 0, liveTimer = null, ctrl = null, boxTimer = null, last = null;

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
    showCoach(last ? last.score : '…', live ? 'LIVE 코칭 중… 화면을 보고 있어요' : 'AI가 화면을 보고 있어요…', true);
    ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 60_000);
    try {
      const frame = toFrame(video, video.videoWidth, video.videoHeight);
      const r = await callWorker('coach', frame, ctrl.signal);
      last = { ...r, thumb: frame.dataUrl, at: Date.now() };
      onPattern(r.pattern, true);
      showCoach(r.score, r.guide);
      drawBoxes(r.subjects || []);
    } catch (e) {
      if (e.name === 'AbortError') { if (live) showCoach('--', '응답이 늦어요. 다시 시도할게요'); else hideCoach(); }
      else {
        showCoach('!', e.message, false, true);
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

  // ----- 화면 위 코치 배너 / 박스 가이드 -----
  function showCoach(score, text, loading = false, error = false) {
    $('coach-score').textContent = score;
    $('coach-text').textContent = text;
    coach.classList.toggle('loading', loading);
    coach.classList.toggle('error', error);
    coach.hidden = false;
  }
  function hideCoach() { coach.hidden = true; }
  coach.addEventListener('click', () => {
    if (!last || coach.classList.contains('error')) { hideCoach(); return; }
    renderDetail(last);
    $('ai-sheet').hidden = false;
  });

  function drawBoxes(subjects) {
    clearTimeout(boxTimer);
    const pct = v => (Math.max(0, Math.min(1, v)) * 100).toFixed(2);
    boxes.innerHTML = subjects.slice(0, 3).map((s, i) => {
      const b = s.box, t = s.target;
      const bc = [b.x + b.w / 2, b.y + b.h / 2], tc = [t.x + t.w / 2, t.y + t.h / 2];
      const far = Math.hypot(bc[0] - tc[0], (bc[1] - tc[1]) * 1.3) > 0.04;
      return `
        <rect x="${pct(b.x)}" y="${pct(b.y)}" width="${pct(b.w)}" height="${pct(b.h)}" class="cur"/>
        <rect x="${pct(t.x)}" y="${pct(t.y)}" width="${pct(t.w)}" height="${pct(t.h)}" class="tgt${far ? '' : ' ok'}"/>
        ${far ? `<line x1="${pct(bc[0])}" y1="${pct(bc[1])}" x2="${pct(tc[0])}" y2="${pct(tc[1])}" class="arrow" marker-end="url(#ah)"/>` : ''}
        <text x="${pct(t.x)}" y="${pct(Math.max(0.03, t.y - 0.008))}" class="lbl">${i + 1}. ${esc(s.label)}</text>`;
    }).join('') + `<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="ahead"/></marker></defs>`;
    boxes.classList.remove('fade');
    if (!live) boxTimer = setTimeout(() => boxes.classList.add('fade'), BOX_TTL_MS);
  }

  function renderDetail(r) {
    const p = byId(r.pattern);
    $('ai-body').innerHTML = `
      <div class="ai-top">
        <img src="${r.thumb}" alt="분석한 화면" />
        <div>
          <div class="ai-score">${esc(r.score)}<small>점</small></div>
          <div class="ai-scene">${esc(r.scene)}</div>
        </div>
      </div>
      <div class="ai-summary">${esc(r.summary)}</div>
      <section class="ai-sec"><h3>🧭 추천 구도 · ${esc(p.name)}</h3><p>${esc(r.pattern_reason)}</p></section>
      <section class="ai-sec"><h3>📐 구도</h3><p>${esc(r.composition)}</p></section>
      <section class="ai-sec"><h3>🎨 색감·빛</h3><p>${esc(r.color)}</p></section>
      <section class="ai-sec"><h3>✅ 지금 해보세요</h3><ol>${(r.tips || []).map(t => `<li>${esc(t)}</li>`).join('')}</ol></section>
      <p class="note">화면의 <b class="mint">민트 박스</b>가 주인공이 가야 할 자리, 흰 점선이 지금 위치예요.</p>`;
  }

  return { stopLive };
}

function anySheetOpen() { return [...document.querySelectorAll('.sheet')].some(s => !s.hidden); }
