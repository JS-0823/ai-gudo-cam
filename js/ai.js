// AI 코치 / 사진 평가 — Cloudflare Worker 를 통해 Claude 호출 (API 키는 Worker 에만 있음)
import { byId } from './patterns.js';
import { Tracker } from './track.js';

const DEFAULT_URL = 'https://ai-gudo-cam.sinjisub99.workers.dev';
// ----- 자동 가이드 설정 -----
const COACH_SIDE = 640;      // AI 에 보내는 사진 긴 변 (작을수록 빨라요)
const MIN_GAP_MS = 3000;     // AI 호출 최소 간격
const STEADY_MS = 600;       // 이만큼 폰이 멈춰 있어야 분석 (흔들리는 화면은 안 보냄)
const STILL = 7;             // 직전 장면과 이만큼 이하로 다르면 "멈춤"
const CHANGED = 20;          // 분석했던 장면과 이만큼 다르면 "새 장면"
const ERROR_BACKOFF_MS = 15000;
const AIM_OK = 0.07;         // 목표까지 이만큼(화면 너비 비율) 가까우면 OK
const PHONE = {
  left: ['←', '폰을 왼쪽으로'], right: ['→', '폰을 오른쪽으로'], up: ['↑', '폰을 위로'], down: ['↓', '폰을 아래로'],
};
// 받침에 따라 을/를
const obj = w => { const c = (w || '주인공').charCodeAt((w || '주인공').length - 1); return (w || '주인공') + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를'); };
const MOVE_GLYPH = { ok: '✓', left: '←', right: '→', up: '↑', down: '↓', closer: '+', back: '−', lower: '⤓', higher: '⤒' };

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
 * 촬영 화면 자동 AI 가이드
 *  - 장면이 바뀌고 폰이 잠깐 멈추면 자동으로 분석 (같은 장면은 다시 보내지 않아 요금 절약)
 *  - 결과: 구도선(onPattern) · 피사체 배치(흰 점 → 민트 원, 폰 안에서 실시간 추적) · 줌 영역 · 한 줄 조언
 */
export function setupAI({ video, toast, onPattern, zoomTo, suggestWide }) {
  const vf = $('viewfinder'), advice = $('advice'), aim = $('aim'), zf = $('zoomframe'), aiBtn = $('ai-btn');
  const tracker = new Tracker();
  const g = { auto: localStorage.getItem('auto-ai') !== '0', busy: false, last: null, lastCall: 0, pauseUntil: 0,
    analyzedThumb: null, prevThumb: null, steadySince: 0, aimRaf: 0, lostSince: 0, pos: null, ctrl: null };

  notify = toast;
  checkCredit();
  setupSettings(toast, () => { g.pauseUntil = 0; g.analyzedThumb = null; });

  // ----- 장면 변화 감지: 24x32 흑백 미니 화면 비교 (폰 안에서, 요금 없음) -----
  const tc = document.createElement('canvas'); tc.width = 24; tc.height = 32;
  const tctx = tc.getContext('2d', { willReadFrequently: true });
  function thumb() {
    if (!video.videoWidth) return null;
    tctx.drawImage(video, 0, 0, 24, 32);
    const d = tctx.getImageData(0, 0, 24, 32).data, t = new Uint8Array(768);
    for (let i = 0, j = 0; j < 768; i += 4, j++) t[j] = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10;
    return t;
  }
  const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

  setInterval(() => {
    if (!g.auto || document.visibilityState !== 'visible' || anySheetOpen() || $('camera-screen').hidden) return;
    const t = thumb(); if (!t) return;
    const now = Date.now();
    if (!g.prevThumb || diff(t, g.prevThumb) > STILL) g.steadySince = now;
    g.prevThumb = t;
    const changed = !g.analyzedThumb || diff(t, g.analyzedThumb) > CHANGED;
    const tracking = g.aimRaf && g.pos;                 // 주인공을 따라가는 중이면 같은 장면
    const lost = g.aimRaf && g.lostSince && now - g.lostSince > 1500;
    if (changed && !tracking && !g.aimRaf) zf.hidden = true;   // 장면이 바뀌면 옛 줌 영역은 치우기
    if (g.busy || now < g.pauseUntil || now - g.lastCall < MIN_GAP_MS || now - g.steadySince < STEADY_MS) return;
    if (!g.last || (changed && !tracking) || lost) analyze(t);
  }, 250);

  async function analyze(t = thumb()) {
    if (g.busy || !video.videoWidth) return;
    if (!cfg.token) { setAdvice('🔑', 'AI 비밀번호가 필요해요', '⚙︎ 설정에서 앱 비밀번호를 넣어 주세요'); g.pauseUntil = Infinity; return; }
    g.busy = true; g.lastCall = Date.now(); g.analyzedThumb = t;
    vf.classList.add('reading');
    if (!g.last) setAdvice('', '장면을 읽고 있어요', '잠깐만 폰을 멈춰 주세요', true);
    g.ctrl = new AbortController();
    const timeout = setTimeout(() => g.ctrl.abort(), 30_000);
    try {
      const frame = toFrame(video, video.videoWidth, video.videoHeight, COACH_SIDE);
      const r = await callWorker('coach', frame, g.ctrl.signal);
      if (!g.auto && !g.manual) return;
      g.last = { ...r, thumb: frame.dataUrl };
      show(r, frame);
    } catch (e) {
      g.pauseUntil = Date.now() + ERROR_BACKOFF_MS;
      if (e.name === 'AbortError') setAdvice('!', '응답이 늦어요', '잠시 뒤 다시 볼게요');
      else {
        setAdvice('!', e.message.length > 22 ? 'AI 연결에 문제가 있어요' : e.message, e.message.length > 22 ? e.message : '', false, true);
        if (e.code === 'no_token' || e.code === 'bad_token' || e.code === 'no_credit') g.pauseUntil = Infinity;
      }
    } finally {
      clearTimeout(timeout);
      g.busy = false; g.manual = false;
      vf.classList.remove('reading');
    }
  }

  // ----- 결과 그리기 -----
  function show(r, frame) {
    onPattern(r.pattern);
    $('adv-score-n').textContent = r.score;
    $('adv-ring').style.setProperty('--p', Math.max(0, Math.min(100, r.score)));
    drawZoom(r.zoom, 0, 0);
    if (r.zoom.action === 'out') suggestWide(true); else suggestWide(false);
    stopAim();
    if (r.has_subject && tracker.start(frame.canvas, frame.width, frame.height, r.subject.x, r.subject.y)) startAim(r);
    else setAdvice(MOVE_GLYPH[r.move] || '✓', r.headline, r.tip, false, false, r.move === 'ok' && r.zoom.action === 'keep');
  }

  function drawZoom(z, dx, dy) {
    if (z.action !== 'in') { zf.hidden = true; return; }
    const cl = (v, w) => Math.min(1 - w, Math.max(0, v));
    zf.style.left = `${cl(z.x + dx, z.w) * 100}%`; zf.style.top = `${cl(z.y + dy, z.h) * 100}%`;
    zf.style.width = `${z.w * 100}%`; zf.style.height = `${z.h * 100}%`;
    $('zoom-tag').textContent = `${z.factor}× 여기까지 확대`;
    zf.hidden = false;
  }
  $('zoom-tag').addEventListener('click', () => {
    const z = g.last?.zoom; if (!z || z.action !== 'in') return;
    if (zoomTo(z.factor)) { zf.hidden = true; g.analyzedThumb = null; }
    else toast('이 카메라는 확대가 안 돼요. 몸이 다가가서 이 틀에 맞춰 주세요', 3000);
  });

  // ----- 피사체 배치: 흰 점(지금) → 민트 원(목표), 폰 안에서 초당 15번 추적 -----
  function startAim(r) {
    const ring = $('aim-ring');
    ring.style.left = `${r.target.x * 100}%`; ring.style.top = `${r.target.y * 100}%`;
    $('aim-label').textContent = r.subject.label || '주인공';
    aim.hidden = false; aim.classList.remove('ok');
    g.lostSince = 0; g.pos = null;
    let lastT = 0;
    const tick = t => {
      g.aimRaf = requestAnimationFrame(tick);
      if (t - lastT < 66) return;
      lastT = t;
      updateAim(r, tracker.find(video));
    };
    g.aimRaf = requestAnimationFrame(tick);
  }
  function stopAim() { cancelAnimationFrame(g.aimRaf); g.aimRaf = 0; g.pos = null; aim.hidden = true; }

  function updateAim(r, pos) {
    const dot = $('aim-dot'), line = $('aim-line');
    g.pos = pos;
    if (!pos) {
      g.lostSince ||= Date.now();
      if (Date.now() - g.lostSince > 800) {
        dot.hidden = true; line.style.display = 'none';
        setAdvice('…', `${obj(r.subject.label)} 다시 찾는 중`, '폰을 잠깐 멈추면 다시 볼게요');
      }
      return;
    }
    g.lostSince = 0;
    dot.hidden = false; line.style.display = '';
    dot.style.left = `${pos.x * 100}%`; dot.style.top = `${pos.y * 100}%`;
    line.setAttribute('x1', pos.x * 100); line.setAttribute('y1', pos.y * 100);
    line.setAttribute('x2', r.target.x * 100); line.setAttribute('y2', r.target.y * 100);
    drawZoom(r.zoom, pos.x - r.subject.x, pos.y - r.subject.y);   // 줌 영역도 주인공과 함께 움직임
    const k = aim.clientHeight / Math.max(1, aim.clientWidth);
    const dx = r.target.x - pos.x, dy = (r.target.y - pos.y) * k, dist = Math.hypot(dx, dy);
    const ok = dist < AIM_OK;
    aim.classList.toggle('ok', ok);
    if (ok) {
      // 배치 완료 → 남은 조언(몸 움직임·줌)이 있으면 그걸, 없으면 촬영
      if (r.move !== 'ok' && !['left', 'right', 'up', 'down'].includes(r.move)) setAdvice(MOVE_GLYPH[r.move], r.headline, r.tip);
      else if (r.zoom.action === 'in') setAdvice('⤢', `${r.zoom.factor}배 확대하면 더 좋아요`, '노란 틀의 버튼을 누르면 확대돼요');
      else setAdvice('✓', '지금 찍으세요', r.tip, false, false, true);
      return;
    }
    // 주인공이 화면에서 오른쪽으로 가야 하면 → 폰은 왼쪽으로
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'up' : 'down');
    const amount = dist > 0.25 ? '많이' : dist > 0.13 ? '조금 더' : '살짝만';
    setAdvice(PHONE[dir][0], `${PHONE[dir][1]} ${amount}`, `${obj(r.subject.label)} 민트 원에 넣어 주세요`);
  }

  // ----- 하단 조언 띠 -----
  function setAdvice(glyph, head, tip = '', loading = false, error = false, ready = false) {
    if ($('adv-head').textContent !== head) {
      $('adv-head').textContent = head;
      advice.classList.remove('swap'); void advice.offsetWidth; advice.classList.add('swap');
    }
    $('adv-glyph').textContent = glyph;
    $('adv-tip').textContent = tip;
    advice.classList.toggle('loading', loading);
    advice.classList.toggle('error', error);
    advice.classList.toggle('ready', ready);
    advice.classList.toggle('has-score', Boolean(g.last) && !loading && !error);
    advice.hidden = false;
  }
  advice.addEventListener('click', () => {
    if (!g.last) { g.manual = true; g.pauseUntil = 0; analyze(); return; }
    renderDetail(g.last);
    $('ai-sheet').hidden = false;
  });
  $('ai-again')?.addEventListener('click', () => { $('ai-sheet').hidden = true; g.manual = true; g.pauseUntil = 0; g.lastCall = 0; analyze(); });

  // ----- AI 가이드 켜기/끄기 -----
  function setAuto(on) {
    g.auto = on;
    localStorage.setItem('auto-ai', on ? '1' : '0');
    aiBtn.setAttribute('aria-pressed', String(on));
    if (!on) {
      g.ctrl?.abort(); stopAim(); zf.hidden = true; suggestWide(false);
      setAdvice('', 'AI 가이드 꺼짐', '오른쪽 아래 AI 버튼으로 다시 켜요');
    } else {
      g.pauseUntil = 0; g.analyzedThumb = null; g.last = null;
      setAdvice('', '장면을 읽고 있어요', '잠깐만 폰을 멈춰 주세요', true);
    }
  }
  aiBtn.addEventListener('click', () => { setAuto(!g.auto); toast(g.auto ? 'AI 가이드를 켰어요' : 'AI 가이드를 껐어요'); });
  setAuto(g.auto);

  function renderDetail(r) {
    const p = byId(r.pattern);
    const zoomText = r.zoom.action === 'in' ? `${r.zoom.factor}배 확대해서 노란 틀만 담으면 주제가 또렷해져요.`
      : r.zoom.action === 'out' ? '조금 더 넓게 담아 보세요. 0.5× 렌즈나 한 걸음 뒤로.' : '지금 화각이 알맞아요.';
    $('ai-body').innerHTML = `
      <div class="ai-top">
        <img src="${r.thumb}" alt="분석한 화면" />
        <div>
          <div class="ai-score">${esc(r.score)}<small>점</small></div>
          <div class="ai-scene">${esc(r.scene)}</div>
        </div>
      </div>
      <dl class="ai-list">
        <div><dt>구도</dt><dd><b>${esc(p.name)}</b> ${esc(r.pattern_reason)}</dd></div>
        <div><dt>배치</dt><dd>${r.has_subject ? `흰 점(${esc(r.subject.label)})을 민트 원으로 옮겨요.` : '뚜렷한 주인공이 없는 장면이에요.'}</dd></div>
        <div><dt>줌</dt><dd>${zoomText}</dd></div>
        <div><dt>조언</dt><dd><b>${esc(r.headline)}</b> ${esc(r.tip)}</dd></div>
      </dl>`;
  }

  return { setAuto };
}

/** 설정 시트 (앱 비밀번호 · 서버 주소 · 크레딧) */
function setupSettings(toast, onSaved) {
  const fmt = v => (Math.round(v * 100) / 100).toString();
  const open = () => {
    $('set-token').value = cfg.token; $('set-url').value = cfg.url;
    const r = credit.remaining;
    $('set-credit').value = r === null ? '' : fmt(r);
    const st = $('credit-status');
    st.textContent = r === null ? '잔액을 넣으면 $0.50 아래로 내려갈 때 알려드려요.'
      : `남은 크레딧 약 $${r.toFixed(2)}. 입력한 뒤 이 앱에서 $${credit.spent.toFixed(3)} 썼어요. 같은 키를 다른 곳에서 쓴 금액은 빠져 있어요.`;
    st.classList.toggle('low', localStorage.getItem('credit-empty') === '1' || (r !== null && r <= LOW_CREDIT));
    $('settings').hidden = false;
  };
  $('settings-btn').addEventListener('click', open);
  $('set-save').addEventListener('click', () => {
    const t = $('set-token').value.trim(), u = $('set-url').value.trim().replace(/\/+$/, '');
    t ? localStorage.setItem('ai-token', t) : localStorage.removeItem('ai-token');
    u && u !== DEFAULT_URL ? localStorage.setItem('ai-url', u) : localStorage.removeItem('ai-url');
    const c = $('set-credit').value.trim(), r = credit.remaining;
    if (c === '') { localStorage.removeItem('credit-base'); localStorage.removeItem('credit-empty'); checkCredit(); }
    else if (Number(c) >= 0 && (r === null || fmt(r) !== fmt(Number(c)))) credit.set(Number(c));
    $('settings').hidden = true;
    onSaved();
    toast('저장했어요');
  });
  $('set-test').addEventListener('click', async () => {
    const url = $('set-url').value.trim().replace(/\/+$/, '') || DEFAULT_URL;
    const token = $('set-token').value.trim();
    try {
      const h = await fetch(`${url}/health`, { cache: 'no-store' }).then(r => r.json());
      if (!h.apiKey || !h.appToken) { toast(`서버는 켜져 있지만 Secret 이 빠졌어요: ${!h.apiKey ? 'ANTHROPIC_API_KEY ' : ''}${!h.appToken ? 'APP_TOKEN' : ''}`, 4000); return; }
      const r = await fetch(`${url}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: '{}' });
      toast(r.status === 401 ? '서버는 연결됐는데 앱 비밀번호가 달라요' : r.status === 400 ? '연결됐어요. 비밀번호도 맞아요' : `응답 코드 ${r.status}`, 3500);
    } catch {
      toast('AI 서버에 연결하지 못했어요. 주소와 배포 상태를 확인해 주세요.', 3500);
    }
  });
}

function anySheetOpen() { return [...document.querySelectorAll('.sheet')].some(s => !s.hidden); }
