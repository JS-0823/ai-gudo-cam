// AI 코치 / 사진 평가 — Cloudflare Worker 를 통해 Claude 호출 (API 키는 Worker 에만 있음)
import { byId } from './patterns.js';
import { Tracker, PoseTracker, judgeAlign } from './track.js';

const DEFAULT_URL = 'https://ai-gudo-cam.sinjisub99.workers.dev';
const COACH_SIDE = 640;      // AI 에 보내는 사진 긴 변 (작을수록 빨라요)
const AIM_OK = 0.07;         // 목표까지 이만큼(화면 너비 비율) 가까우면 OK
const NUDGE = { left: '왼쪽', right: '오른쪽', up: '위로', down: '아래로' };
const PHONE = {
  left: ['←', '폰을 왼쪽으로'], right: ['→', '폰을 오른쪽으로'], up: ['↑', '폰을 위로'], down: ['↓', '폰을 아래로'],
};
// 받침에 따라 을/를
const obj = w => { const c = (w || '주인공').charCodeAt((w || '주인공').length - 1); return (w || '주인공') + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를'); };
const BREAKDOWN = [['level', '수평'], ['headroom', '여백'], ['placement', '배치'], ['lighting', '빛'], ['distraction', '깔끔함']];
export const EDIT_KEYS = [['exposure', '노출'], ['highlights', '하이라이트'], ['shadows', '그림자'], ['contrast', '대비'], ['saturation', '채도'], ['warmth', '따뜻함']];
// 라이브 코치: 비용·배터리를 지키는 한도 (Haiku 1회 약 1원)
const LIVE = { minGap: 4500, fallback: 15000, maxCalls: 40, maxMs: 3 * 60_000, stableMs: 600 };
const STEP_ICON = { place: '◎', zoom: '⊕', step: '👣', angle: '↕', hide: '⊘', level: '⟷', light: '☀', wait: '⏳', shoot: '✓' };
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
async function callWorker(mode, frame, signal, extra = {}) {
  if (!cfg.token) throw new AIError('먼저 ⚙︎ 설정에서 앱 비밀번호를 입력해 주세요.', 'no_token');
  let res;
  try {
    res = await fetch(`${cfg.url}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-App-Token': cfg.token },
      body: JSON.stringify({ mode, image: frame.base64, width: frame.width, height: frame.height, scene_mode: sceneMode(), ...extra }),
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

// ----- 촬영 모드 (원탭 칩) -----
export const SCENE_MODES = [['auto', '자동'], ['portrait', '인물'], ['food', '카페·음식'], ['landscape', '풍경·여행'], ['night', '야경']];
const sceneMode = () => localStorage.getItem('scene-mode') || 'auto';

/**
 * 픽셀 실측 — AI 가 눈대중이 아니라 숫자로 노출·보정을 계산하도록 폰에서 먼저 잰 값
 *  avgLuma(0~255) · highlightClipPct(>245 비율 %) · shadowClipPct(<12 비율 %) · estimatedWarmth(R-B 평균) · dynamicRange(밝기 1~99% 폭)
 */
export function measure(canvas) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const hist = new Uint32Array(256);
  let sum = 0, hi = 0, lo = 0, rb = 0, n = 0;
  for (let i = 0; i < d.length; i += 8) {             // 2픽셀마다 (충분히 정확하고 2배 빠름)
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const y = (r * 299 + g * 587 + b * 114) / 1000 | 0;
    hist[y]++; sum += y; rb += r - b; n++;
    if (y > 245) hi++; else if (y < 12) lo++;
  }
  const pct = q => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * q) return v; } return 255; };
  const r1 = v => Math.round(v * 10) / 10;
  return {
    avgLuma: Math.round(sum / n), highlightClipPct: r1(hi / n * 100), shadowClipPct: r1(lo / n * 100),
    estimatedWarmth: Math.round(rb / n), dynamicRange: pct(0.99) - pct(0.01),
  };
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
 * 촬영 화면 AI 구도 가이드 — "AI 구도" 버튼을 누르면 한 번 분석해서
 *  구도선 · 피사체 배치(흰 점 → 노란 원, 폰 안에서 실시간 추적) · 줌 영역 · 노출 · 보정 · 한 줄 조언을 보여줘요.
 */
export function setupAI({ video, toast, onPattern, zoomTo, getZoom, suggestWide, setExposure, getPose, haptic }) {
  const vf = $('viewfinder'), advice = $('advice'), aim = $('aim'), zf = $('zoomframe'), aiBtn = $('ai-btn'), expo = $('expo');
  const nudge = $('nudge'), cutsG = $('aim-cuts');
  const tracker = new Tracker(), pose = new PoseTracker();
  const g = { busy: false, last: null, raf: 0, aimOn: false, usePose: false, lostSince: 0, pos: null, dist: null, ctrl: null, perfect: false, zoomBase: 1, dx: 0, dy: 0 };
  // 인물 모드면 사람 추적 모델을 미리 내려받아 두기 (실패하면 조용히 조각 추적)
  const warmPose = () => { if (sceneMode() === 'portrait') pose.init(); };
  setTimeout(warmPose, 2500);

  // ----- 촬영 모드 칩 -----
  const modes = $('modes');
  const renderModes = () => {
    modes.innerHTML = SCENE_MODES.map(([id, name]) =>
      `<button data-id="${id}" class="${id === sceneMode() ? 'on' : ''}" aria-pressed="${id === sceneMode()}">${name}</button>`).join('');
  };
  renderModes();
  modes.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('scene-mode', b.dataset.id);
    renderModes();
    warmPose();
    if (g.last) setAdvice('', `${b.textContent} 모드`, 'AI 구도를 누르면 이 모드 규칙으로 다시 봐요');
  });

  notify = toast;
  checkCredit();
  setupSettings(toast, () => {});

  async function analyze(opts = {}) {
    if (g.busy || !video.videoWidth) return;
    if (!cfg.token) { toast('먼저 ⚙︎ 설정에서 앱 비밀번호를 넣어 주세요'); $('settings-btn').click(); setLive(false); return; }
    const quiet = opts.live && g.last;             // 라이브 중엔 지금 안내를 그대로 두고 조용히 다시 보기
    g.busy = true;
    aiBtn.classList.add('busy'); liveBtn.classList.add('busy');
    if (!quiet) { vf.classList.add('reading'); setAdvice('', '장면을 읽고 있어요', '잠깐만 폰을 멈춰 주세요', true); }
    g.ctrl = new AbortController();
    const timeout = setTimeout(() => g.ctrl.abort(), 30_000);
    try {
      const frame = toFrame(video, video.videoWidth, video.videoHeight, COACH_SIDE);
      // 픽셀 실측 + 폰 자세를 같이 보내기 (추가 호출 없음, 같은 요청에 숫자 몇 개만 더해요)
      const p = getPose();
      const metrics = { ...measure(frame.canvas), pitch: p?.pitch ?? null, roll: p?.roll ?? null };
      const zi = getZoom();
      const zoomBase = zi.supported ? zi.cur : 1;    // AI 가 본 화면의 배율 (디지털 확대는 잘라내기 전 전체 화면을 봐요)
      const prevR = g.last;
      const prev = opts.live && prevR ? { score: g.shown ?? prevR.score, ago: Math.round((Date.now() - prevR.at) / 1000), steps: (prevR.steps || []).map(x => x.say) } : null;
      const r = await callWorker('coach', frame, g.ctrl.signal, prev ? { metrics, prev } : { metrics });
      r.metrics = metrics;
      r.at = Date.now();
      g.last = { ...r, thumb: frame.dataUrl };
      g.zoomBase = zoomBase;
      if (opts.live) { live.ref = sample(); live.lastAt = Date.now(); live.calls++; live.fails = 0; paintLive(); }
      // 점수가 올랐으면 바로 알려주기
      if (prevR && opts.live && r.score - (g.shown ?? prevR.score) >= 3) { haptic(20); toast(`+${r.score - (g.shown ?? prevR.score)}점! 좋아졌어요`, 1400); }
      show(r, frame);
    } catch (e) {
      // 라이브 중 연달아 실패하면 크레딧·배터리 낭비 없게 자동으로 끄기
      if (opts.live && ++live.fails >= 2) { setLive(false); toast('AI 연결 문제로 라이브 코치를 껐어요', 2500); }
      if (e.name === 'AbortError') setAdvice('!', '응답이 늦어요', 'AI 구도를 다시 눌러 주세요', false, true);
      else {
        setAdvice('!', e.message.length > 22 ? 'AI 연결에 문제가 있어요' : e.message, e.message.length > 22 ? e.message : '', false, true);
        if (e.code === 'no_token' || e.code === 'bad_token') $('settings-btn').click();
      }
    } finally {
      clearTimeout(timeout);
      g.busy = false;
      vf.classList.remove('reading'); aiBtn.classList.remove('busy'); liveBtn.classList.remove('busy');
      if (opts.live) live.lastAt = Date.now();
    }
  }
  aiBtn.addEventListener('click', () => analyze());

  // ----- 라이브 코치 -----
  // 장면이 충분히 바뀌었거나(걸어서 옮김·줌) 안내한 행동을 해냈고 폰이 잠깐 멈춰 있으면 → 다시 분석해서 다음 행동
  const liveBtn = $('live-btn');
  const live = { on: false, calls: 0, startedAt: 0, lastAt: 0, ref: null, prev: null, stillSince: 0, timer: 0 };
  const sc = document.createElement('canvas'); sc.width = 24; sc.height = 18;
  const scx = sc.getContext('2d', { willReadFrequently: true });
  function sample() {
    if (!video.videoWidth) return null;
    scx.drawImage(video, 0, 0, 24, 18);
    const d = scx.getImageData(0, 0, 24, 18).data, out = new Float32Array(24 * 18);
    for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 255000;
    return out;
  }
  const diff = (a, b) => { if (!a || !b) return 1; let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
  function paintLive() {
    liveBtn.classList.toggle('on', live.on);
    liveBtn.setAttribute('aria-pressed', live.on);
    $('live-n').textContent = live.on && live.calls ? ` ${live.calls}` : '';
  }
  function setLive(on) {
    if (on === live.on) return;
    live.on = on;
    clearInterval(live.timer);
    if (on) {
      if (!cfg.token) { live.on = false; toast('먼저 ⚙︎ 설정에서 앱 비밀번호를 넣어 주세요'); $('settings-btn').click(); return; }
      Object.assign(live, { calls: 0, fails: 0, startedAt: Date.now(), lastAt: 0, ref: null, prev: null, stillSince: 0 });
      toast('라이브 코치 ON · 따라 움직이면 다음 행동을 알려줘요', 1500);
      live.timer = setInterval(liveTick, 400);
      if (!g.busy) analyze({ live: true });
    } else toast(live.calls ? `라이브 코치 OFF · ${live.calls}번 분석했어요` : '라이브 코치 OFF', 1600);
    paintLive();
  }
  liveBtn.addEventListener('click', () => setLive(!live.on));
  function liveTick() {
    if (!live.on || g.busy || document.hidden || anySheetOpen()) { live.stillSince = 0; return; }
    const now = Date.now();
    if (live.calls >= LIVE.maxCalls || now - live.startedAt > LIVE.maxMs) {
      setLive(false); toast('라이브 코치를 잠시 쉬어요 (배터리·크레딧 보호). LIVE 를 다시 누르면 이어서 해요', 3200); return;
    }
    const s = sample(); if (!s) return;
    const moving = diff(s, live.prev) > 0.02;
    live.prev = s;
    if (moving) { live.stillSince = 0; return; }
    live.stillSince ||= now;
    if (now - live.stillSince < LIVE.stableMs || now - live.lastAt < LIVE.minGap) return;
    const changed = diff(s, live.ref) > 0.07;
    if (changed || g.stepDone || now - live.lastAt > LIVE.fallback) { g.stepDone = false; analyze({ live: true }); }
  }

  // ----- 결과 그리기 -----
  function show(r, frame) {
    onPattern(r.pattern);
    $('adv-score-n').textContent = r.score;
    $('adv-ring').style.setProperty('--p', Math.max(0, Math.min(100, r.score)));
    suggestWide(r.zoom.action === 'out');
    // 노출: 0 이 아니면 해 아이콘 칩 (누르면 카메라에 바로 적용, 안 되면 보정 안내)
    if (Math.abs(r.exposure.ev) >= 0.3) {
      $('expo-val').textContent = `${r.exposure.ev > 0 ? '+' : '−'}${Math.abs(r.exposure.ev).toFixed(1)}`;
      expo.classList.remove('applied'); expo.hidden = false;
    } else expo.hidden = true;
    stopGuide();
    g.dx = g.dy = 0;
    drawHides(r.hide);
    renderSteps(r);
    const patchOk = r.has_subject && tracker.start(frame.canvas, frame.width, frame.height, r.subject.x, r.subject.y);
    // 인물 모드: 얼굴·몸통 랜드마크로 추적 (모델이 아직이면 준비되는 대로 바꿔 타기)
    g.usePose = r.has_subject && sceneMode() === 'portrait';
    if (g.usePose) { pose.start(r.subject.x, r.subject.y); pose.init(); }
    g.aimOn = patchOk || g.usePose;
    if (g.aimOn) startAim(r);
    else setAdvice(MOVE_GLYPH[r.move] || '✓', r.headline, r.tip, false, false, r.move === 'ok' && r.zoom.action === 'keep');
    startGuide(r);
  }

  // 화면 안 "안전 영역" (뷰파인더 가장자리 · 아래 조언 띠를 피해서) → #frame 좌표 0~1
  function safeBounds(pad = 8) {
    const fr = $('frame').getBoundingClientRect(), v = vf.getBoundingClientRect();
    let bottom = v.bottom - pad;
    const top = Math.max(v.top + pad, $('livebar').getBoundingClientRect().bottom + 4);   // 위쪽 LIVE 띠도 피해서
    if (!advice.hidden) bottom = Math.min(bottom, advice.getBoundingClientRect().top - pad);
    const dz = getZoom().dz || 1, un = t => 0.5 + (t - 0.5) / dz;     // 디지털 확대 중이면 그만큼 안쪽
    return {
      x0: un((v.left + pad - fr.left) / fr.width), x1: un((v.right - pad - fr.left) / fr.width),
      y0: un((top - fr.top) / fr.height), y1: un((bottom - fr.top) / fr.height),
    };
  }
  // 찍히는 사진의 가장자리 (디지털 확대면 가운데를 잘라 저장)
  function photoBounds() { const h = 0.5 / (getZoom().dz || 1); return { x0: 0.5 - h, x1: 0.5 + h, y0: 0.5 - h, y1: 0.5 + h }; }

  // 추적 · 줌 틀을 초당 15번 갱신 (폰 안에서만 계산)
  function startGuide(r) {
    let lastT = 0;
    const tick = t => {
      g.raf = requestAnimationFrame(tick);
      if (t - lastT < 66) return;
      lastT = t;
      if (anySheetOpen() || document.hidden) return;   // 사진 보는 동안엔 추적 쉬기 (폰 부담 ↓)
      if (g.aimOn) {
        let pos = g.usePose && pose.lm ? pose.find(video) : null;
        drawCuts(pos ? pose.cuts(photoBounds()) : []);
        if (!pos) pos = tracker.find(video);
        updateAim(r, pos);
      }
      drawZoom(r.zoom, g.dx, g.dy);
      moveHides(g.dx, g.dy);
      updateSteps(r);
    };
    g.raf = requestAnimationFrame(tick);
  }
  function stopGuide() { cancelAnimationFrame(g.raf); g.raf = 0; stopAim(); }

  // ----- 방해 요소 표시: "이거 안 보이게" 빨간 점선 박스 (주인공이 움직인 만큼 같이 이동) -----
  const hidesEl = $('hides');
  function drawHides(list = []) {
    hidesEl.innerHTML = list.map(b => `<div class="hide-box" data-x="${b.x}" data-y="${b.y}" data-w="${b.w}" data-h="${b.h}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"><span>${esc(b.label || '방해물')} 빼기</span></div>`).join('');
  }
  function moveHides(dx, dy) {
    if (!hidesEl.children.length) return;
    const zi = getZoom(), s = zi.supported ? zi.cur / g.zoomBase : 1, sb = safeBounds();
    for (const el of hidesEl.children) {
      const x = 0.5 + (Number(el.dataset.x) + dx - 0.5) * s, y = 0.5 + (Number(el.dataset.y) + dy - 0.5) * s;
      el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`;
      el.style.width = `${Number(el.dataset.w) * s * 100}%`; el.style.height = `${Number(el.dataset.h) * s * 100}%`;
      const w = Number(el.dataset.w) * s;      // 이름표가 화면 밖으로 잘리지 않게 왼쪽/오른쪽 맞춤
      el.classList.toggle('lr', x + w / 2 > sb.x1 - 0.12); el.classList.toggle('ll', x + w / 2 < sb.x0 + 0.12);
      el.classList.toggle('lb', y < sb.y0 + 0.05);
    }
  }

  // ----- 점수 올리기 단계: "62점 → 최대 78점" + 할 일 목록 (해낸 건 체크, 지금 점수는 실시간) -----
  function renderSteps(r) {
    const list = r.steps || [];
    $('st-pot').textContent = r.potential > r.score ? `→${r.potential}` : '';
    $('steps').hidden = !list.length;
    g.done = new Set(); g.shown = null; g.curStep = -1;
  }
  function stepIsDone(st) {
    if (st.kind === 'place') return g.aimOn ? aim.classList.contains('ok') || g.perfect : false;
    if (st.kind === 'zoom') { const z = g.last?.zoom; return z?.action === 'in' && getZoom().cur >= zoomTarget(z) - 0.1; }
    if (st.kind === 'level') { const roll = getPose()?.roll; return roll != null && Math.abs(roll) < 1; }
    return false;
  }
  function updateSteps(r) {
    const list = r.steps || [];
    list.forEach((st, i) => {
      const done = stepIsDone(st);
      if (done && !g.done.has(i)) { g.done.add(i); g.stepDone = true; haptic(15); }
      else if (!done && g.done.has(i) && st.kind !== 'zoom') g.done.delete(i);
    });
    // 지금 할 일 하나만 한 줄로 (나머지는 띠를 누르면 자세히)
    const ci = list.findIndex((_, i) => !g.done.has(i));
    if (ci !== g.curStep) {
      g.curStep = ci;
      const st = list[ci];
      $('st-now').textContent = st ? `${STEP_ICON[st.kind] || '•'} ${st.say}` : '✓ 다 했어요 · 지금 찍으세요';
      $('st-gain').textContent = st?.gain ? `+${st.gain}` : '';
      $('st-count').textContent = list.length > 1 ? `${Math.min(list.length, (ci < 0 ? list.length : ci + 1))}/${list.length}` : '';
      $('steps').classList.toggle('alldone', ci < 0);
      if (g.curStep >= 0 && g.done.size) { const el = $('steps'); el.classList.remove('next'); void el.offsetWidth; el.classList.add('next'); }
    }
    // 실시간 점수: 배치·수평은 지금 실측, 해낸 줌 단계는 그만큼 더하기 (최대 점수는 넘지 않게)
    const cs = captureStats();
    let sc2 = cs?.score ?? r.score;
    (r.steps || []).forEach((st, i) => { if (st.kind === 'zoom' && g.done.has(i)) sc2 += st.gain; });
    sc2 = Math.min(r.potential ?? 100, sc2);
    if (sc2 !== g.shown) {
      const up = g.shown != null && sc2 > g.shown;
      g.shown = sc2;
      $('st-score').textContent = sc2;
      $('adv-score-n').textContent = sc2;
      $('adv-ring').style.setProperty('--p', Math.max(0, Math.min(100, sc2)));
      if (up) { const el = $('st-score'); el.classList.remove('up'); void el.offsetWidth; el.classList.add('up'); }
    }
  }

  // 관절 잘림 위험 (목 · 손목 · 무릎이 사진 가장자리에 걸리면) — 얇은 경고 점선
  function drawCuts(list) {
    cutsG.innerHTML = list.map(c => {
      const [x1, y1, x2, y2] = c.dir === 'h' ? [c.from, c.at, c.to, c.at] : [c.at, c.from, c.at, c.to];
      return `<line class="cut" x1="${x1 * 100}" y1="${y1 * 100}" x2="${x2 * 100}" y2="${y2 * 100}" />`;
    }).join('');
    const lab = $('cut-label');
    if (!list.length) { lab.hidden = true; return; }
    const names = [...new Set(list.map(c => c.label))].join('·');
    const c = list[0];
    lab.textContent = `${names} 잘림 주의`;
    const sb = safeBounds(), cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v));   // 조언 띠·화면 끝에 안 가리게
    lab.style.left = `${cl(c.dir === 'h' ? (c.from + c.to) / 2 : c.at, sb.x0 + 0.13, sb.x1 - 0.13) * 100}%`;
    lab.style.top = `${cl(c.dir === 'h' ? c.at : (c.from + c.to) / 2, sb.y0 + 0.06, sb.y1 - 0.01) * 100}%`;
    lab.hidden = false;
  }

  // 노란 확대 틀: 바깥은 어둡게, 네 변 이어진 테두리, 조언 띠에 안 가리게, 목표 배율 ±0.1× 안이면 자동으로 숨김
  const zoomTarget = z => Math.round(g.zoomBase * z.factor * 10) / 10;
  function drawZoom(z, dx = 0, dy = 0) {
    if (!z || z.action !== 'in') { zf.hidden = true; return; }
    const zi = getZoom(), target = zoomTarget(z);
    if (zi.cur >= target - 0.1) { zf.hidden = true; return; }
    // 카메라 줌을 올리는 중이면 틀도 그만큼 가운데 기준으로 커져요 (디지털 확대는 화면째 커지니 그대로)
    const s = zi.supported ? zi.cur / g.zoomBase : 1;
    let w = z.w * s, h = z.h * s, x = 0.5 + (z.x + dx - 0.5) * s, y = 0.5 + (z.y + dy - 0.5) * s;
    const b = safeBounds();
    w = Math.min(w, b.x1 - b.x0); h = Math.min(h, b.y1 - b.y0);
    x = Math.min(b.x1 - w, Math.max(b.x0, x)); y = Math.min(b.y1 - h, Math.max(b.y0, y));
    zf.style.left = `${x * 100}%`; zf.style.top = `${y * 100}%`;
    zf.style.width = `${w * 100}%`; zf.style.height = `${h * 100}%`;
    const text = zi.supported ? `탭해서 ${target}× 맞추기` : '두 손가락으로 틀까지 확대';
    if ($('zoom-tag').textContent !== text) $('zoom-tag').textContent = text;
    zf.hidden = false;
  }
  $('zoom-tag').addEventListener('click', () => {
    const z = g.last?.zoom; if (!z || z.action !== 'in') return;
    if (!zoomTo(zoomTarget(z))) toast('두 손가락으로 벌려서 노란 틀만큼 확대해 주세요', 3000);
  });

  // ----- 피사체 배치: 흰 점(지금) → 노란 원(목표), 폰 안에서 초당 15번 추적 -----
  function startAim(r) {
    const ring = $('aim-ring');
    ring.style.left = `${r.target.x * 100}%`; ring.style.top = `${r.target.y * 100}%`;
    $('aim-label').textContent = r.subject.label || '주인공';
    aim.hidden = false; aim.classList.remove('ok', 'perfect');
    g.lostSince = 0; g.pos = null; g.perfect = false;
  }
  function stopAim() {
    g.aimOn = false; g.pos = null; g.dist = null; g.perfect = false;
    aim.hidden = true; aim.classList.remove('ok', 'perfect'); nudge.hidden = true; drawCuts([]);
  }
  // 화면 가운데 큰 화살표 + 짧은 말
  function showNudge(dir, word) {
    if (!dir) { nudge.hidden = true; return; }
    $('nudge-glyph').textContent = PHONE[dir][0];
    $('nudge-word').textContent = word;
    nudge.hidden = false;
  }
  // 완벽해지는 순간 화면 테두리 초록 번쩍 (한 번)
  function goFlash() {
    const el = $('goflash');
    el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
  }

  function updateAim(r, pos) {
    const dot = $('aim-dot'), line = $('aim-line');
    g.pos = pos;
    if (!pos) {
      g.lostSince ||= Date.now();
      if (Date.now() - g.lostSince > 800) {
        dot.hidden = true; line.style.display = 'none'; $('aim-line-bg').style.display = 'none'; showNudge(null);
        g.perfect = false; g.dist = null; aim.classList.remove('ok', 'perfect');
        setAdvice('…', `${obj(r.subject.label)} 놓쳤어요`, 'AI 구도를 다시 눌러 주세요');
      }
      return;
    }
    g.lostSince = 0;
    dot.hidden = false;
    dot.style.left = `${pos.x * 100}%`; dot.style.top = `${pos.y * 100}%`;
    for (const l of [line, $('aim-line-bg')]) {
      l.style.display = '';
      l.setAttribute('x1', pos.x * 100); l.setAttribute('y1', pos.y * 100);
      l.setAttribute('x2', r.target.x * 100); l.setAttribute('y2', r.target.y * 100);
    }
    g.dx = pos.x - r.subject.x; g.dy = pos.y - r.subject.y;   // 줌 영역도 주인공과 함께 움직임
    const k = aim.clientHeight / Math.max(1, aim.clientWidth);
    const dx = r.target.x - pos.x, dy = (r.target.y - pos.y) * k, dist = Math.hypot(dx, dy);
    g.dist = dist;
    const roll = getPose()?.roll;
    const j = judgeAlign(dist, roll, AIM_OK);          // 수평계가 꺼져 있으면 배치만으로 완벽
    aim.classList.toggle('ok', j.placed && !j.perfect);
    aim.classList.toggle('perfect', j.perfect);
    if (j.perfect && !g.perfect) { haptic(25); goFlash(); }   // 완벽해지는 순간 한 번만
    g.perfect = j.perfect;
    if (j.placed) {
      // 배치 완료 → 수평 → (남은 몸 움직임·줌 조언은 아래 줄로) → 셔터
      const extra = r.move !== 'ok' && !['left', 'right', 'up', 'down'].includes(r.move) ? `더 좋게: ${r.headline}`
        : r.zoom.action === 'in' ? `더 좋게: ${r.zoom.factor}배 확대` : r.tip;
      showNudge(null);
      if (j.perfect) setAdvice('✓', '지금 찍으세요!', extra, false, false, true);
      else setAdvice(roll > 0 ? '↺' : '↻', `수평만 맞추면 돼요 (${Math.abs(roll).toFixed(1)}°)`, '가운데 수평선이 초록이 될 때까지 살짝 돌려요');
      return;
    }
    // 주인공이 화면에서 오른쪽으로 가야 하면 → 폰은 왼쪽으로
    const dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'left' : 'right') : (dy > 0 ? 'up' : 'down');
    const amount = dist > 0.25 ? '많이' : dist > 0.13 ? '조금 더' : '살짝만';
    showNudge(dir, `${dist > 0.25 ? '많이' : dist > 0.13 ? '조금' : '살짝'} ${NUDGE[dir]}`);
    setAdvice(PHONE[dir][0], `${PHONE[dir][1]} ${amount}`, `${obj(r.subject.label)} 노란 원에 넣어 주세요`);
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
  $('steps').addEventListener('click', () => { if (g.last) { renderDetail(g.last); $('ai-sheet').hidden = false; } });
  advice.addEventListener('click', () => {
    if (!g.last) { analyze(); return; }
    renderDetail(g.last);
    $('ai-sheet').hidden = false;
  });
  $('ai-again').addEventListener('click', () => { $('ai-sheet').hidden = true; analyze(); });
  $('ai-clear').addEventListener('click', () => { $('ai-sheet').hidden = true; clearGuides(); });
  function clearGuides() {
    g.ctrl?.abort(); stopGuide(); g.last = null; zf.hidden = true; expo.hidden = true; advice.hidden = true; suggestWide(false);
    setLive(false); drawHides([]); $('steps').hidden = true;
  }

  expo.addEventListener('click', () => {
    const r = g.last; if (!r) return;
    if (setExposure(r.exposure.ev)) { expo.classList.add('applied'); toast(`노출 ${$('expo-val').textContent} 적용했어요`); }
    else toast(`${r.exposure.say} 찍은 뒤 미리보기에서 "AI 추천" 색감을 누르면 맞춰드려요`, 3500);
  });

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
      ${r.distraction_note ? `<p class="warn">⚠ ${esc(r.distraction_note)}</p>` : ''}
      <div class="bars">${r.appeal ? `
        <div class="bar appeal"><span class="bar-name">주제</span><span class="bar-track"><i style="width:${r.appeal.s * 5}%"></i></span><b>${r.appeal.s}</b><small>${esc(r.appeal.why)}</small></div>` : ''}${BREAKDOWN.map(([k, n]) => { const it = r.breakdown?.[k] || { s: 0, why: '' }; return `
        <div class="bar"><span class="bar-name">${n}</span><span class="bar-track"><i style="width:${it.s * 5}%"></i></span><b>${it.s}</b><small>${esc(it.why)}</small></div>`; }).join('')}
      </div>
      ${r.appeal && r.tech != null ? `<p class="note">총점 = 기술 ${r.tech}점 × 주제 가중치 ${(0.4 + 0.6 * r.appeal.s / 20).toFixed(2)} — 찍을 만한 주인공이 있어야 점수가 올라가요.</p>` : ''}
      <dl class="ai-list">
        <div><dt>구도</dt><dd><b>${esc(p.name)}</b> ${esc(r.pattern_reason)}</dd></div>
        <div><dt>배치</dt><dd>${r.has_subject ? `흰 점으로 표시한 ${esc(obj(r.subject.label))} 노란 원으로 옮겨요.` : '뚜렷한 주인공이 없는 장면이에요.'}</dd></div>
        <div><dt>줌</dt><dd>${zoomText}</dd></div>
        ${r.metrics ? `<div><dt>실측</dt><dd class="measured">밝기 ${r.metrics.avgLuma} · 날아감 ${r.metrics.highlightClipPct}% · 뭉개짐 ${r.metrics.shadowClipPct}% · 색온도 ${r.metrics.estimatedWarmth > 0 ? '+' : ''}${r.metrics.estimatedWarmth}${r.metrics.roll != null ? ` · 기울기 ${r.metrics.roll}°` : ''}</dd></div>` : ''}
        <div><dt>노출</dt><dd><b>${r.exposure.ev > 0 ? '+' : r.exposure.ev < 0 ? '−' : '±'}${Math.abs(r.exposure.ev).toFixed(1)} EV</b> ${esc(r.exposure.say)}</dd></div>
        <div><dt>조언</dt><dd><b>${esc(r.headline)}</b> ${esc(r.tip)}</dd></div>
        ${r.steps?.length ? `<div><dt>올리기</dt><dd>${r.steps.map(st => `${STEP_ICON[st.kind] || '•'} ${esc(st.say)}${st.gain ? ` <b>+${st.gain}</b>` : ''}`).join('<br />')}${r.potential > r.score ? `<br /><small class="note">다 하면 최대 ${r.potential}점</small>` : ''}</dd></div>` : ''}
        <div><dt>보정</dt><dd><b>${esc(r.edit.style)}</b>
          <div class="recipe">${EDIT_KEYS.map(([k, n]) => `<span><small>${n}</small><b>${r.edit[k] > 0 ? '+' : ''}${r.edit[k]}</b></span>`).join('')}</div>
          <small class="note">찍은 사진 미리보기에서 "AI 추천" 색감을 누르면 이 값으로 바로 보정돼요. 사진 앱 편집에서 같은 이름으로 맞춰도 돼요.</small></dd></div>
      </dl>`;
  }

  /**
   * 촬영 순간 성장 기록 — 목표 구도 일치율(흰 점 ↔ 노란 원 거리 + 수평) 과
   * AI 세부 점수에서 배치·수평만 지금 실측으로 바꾼 점수. AI 구도를 안 눌렀으면 null.
   */
  function captureStats() {
    const r = g.last; if (!r?.breakdown) return null;
    const roll = getPose()?.roll, lvKnown = roll != null && Number.isFinite(roll);
    const lv = lvKnown ? Math.max(0, Math.min(20, Math.round(20 - Math.abs(roll) * 3))) : r.breakdown.level.s;
    let place = r.breakdown.placement.s, match = null;
    if (g.aimOn && g.pos && g.dist != null) {
      const pl = 1 - Math.min(1, g.dist / 0.35);
      place = Math.round(20 * pl);
      match = Math.round(100 * (lvKnown ? pl * 0.85 + lv / 20 * 0.15 : pl));
    }
    // 배치·수평만 지금 실측으로 바꾸고, 주제 매력 가중치는 그대로 (주제가 별로면 잘 맞춰도 점수가 크게 안 올라요)
    const tech = BREAKDOWN.reduce((a, [k]) => a + (r.breakdown[k]?.s || 0), 0) - r.breakdown.placement.s - r.breakdown.level.s + place + lv;
    const ap = r.appeal?.s ?? 20;     // 예전 서버 응답(주제 점수 없음)은 가중치 1
    const score = Math.max(0, Math.min(100, Math.round(tech * (0.4 + 0.6 * ap / 20))));
    return { match, score };
  }

  return { lastEdit: () => g.last?.edit || null, captureStats };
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

function anySheetOpen() { return [...document.querySelectorAll('.sheet, .view')].some(s => !s.hidden); }
