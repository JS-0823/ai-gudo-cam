// AI 코치 / 사진 평가 — Cloudflare Worker 를 통해 Claude 호출 (API 키는 Worker 에만 있음)
import { byId } from './patterns.js';
import { Tracker, judgeAlign } from './track.js';

const DEFAULT_URL = 'https://ai-gudo-cam.sinjisub99.workers.dev';
const COACH_SIDE = 640;      // AI 에 보내는 사진 긴 변 (작을수록 빨라요)
const AIM_OK = 0.07;         // 목표까지 이만큼(화면 너비 비율) 가까우면 OK
const PHONE = {
  left: ['←', '폰을 왼쪽으로'], right: ['→', '폰을 오른쪽으로'], up: ['↑', '폰을 위로'], down: ['↓', '폰을 아래로'],
};
// 받침에 따라 을/를
const obj = w => { const c = (w || '주인공').charCodeAt((w || '주인공').length - 1); return (w || '주인공') + (c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를'); };
const BREAKDOWN = [['level', '수평'], ['headroom', '여백'], ['placement', '배치'], ['lighting', '빛'], ['distraction', '깔끔함']];
export const EDIT_KEYS = [['exposure', '노출'], ['highlights', '하이라이트'], ['shadows', '그림자'], ['contrast', '대비'], ['saturation', '채도'], ['warmth', '따뜻함']];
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
 *  구도선 · 피사체 배치(흰 점 → 민트 원, 폰 안에서 실시간 추적) · 줌 영역 · 노출 · 보정 · 한 줄 조언을 보여줘요.
 */
export function setupAI({ video, toast, onPattern, zoomTo, suggestWide, setExposure, getPose, haptic }) {
  const vf = $('viewfinder'), advice = $('advice'), aim = $('aim'), zf = $('zoomframe'), aiBtn = $('ai-btn'), expo = $('expo');
  const tracker = new Tracker();
  const g = { busy: false, last: null, aimRaf: 0, lostSince: 0, pos: null, ctrl: null, perfect: false };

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
    if (g.last) setAdvice('', `${b.textContent} 모드`, 'AI 구도를 누르면 이 모드 규칙으로 다시 봐요');
  });

  notify = toast;
  checkCredit();
  setupSettings(toast, () => {});

  async function analyze() {
    if (g.busy || !video.videoWidth) return;
    if (!cfg.token) { toast('먼저 ⚙︎ 설정에서 앱 비밀번호를 넣어 주세요'); $('settings-btn').click(); return; }
    g.busy = true;
    vf.classList.add('reading'); aiBtn.classList.add('busy');
    setAdvice('', '장면을 읽고 있어요', '잠깐만 폰을 멈춰 주세요', true);
    g.ctrl = new AbortController();
    const timeout = setTimeout(() => g.ctrl.abort(), 30_000);
    try {
      const frame = toFrame(video, video.videoWidth, video.videoHeight, COACH_SIDE);
      // 픽셀 실측 + 폰 자세를 같이 보내기 (추가 호출 없음, 같은 요청에 숫자 몇 개만 더해요)
      const pose = getPose();
      const metrics = { ...measure(frame.canvas), pitch: pose?.pitch ?? null, roll: pose?.roll ?? null };
      const r = await callWorker('coach', frame, g.ctrl.signal, { metrics });
      r.metrics = metrics;
      g.last = { ...r, thumb: frame.dataUrl };
      show(r, frame);
    } catch (e) {
      if (e.name === 'AbortError') setAdvice('!', '응답이 늦어요', 'AI 구도를 다시 눌러 주세요', false, true);
      else {
        setAdvice('!', e.message.length > 22 ? 'AI 연결에 문제가 있어요' : e.message, e.message.length > 22 ? e.message : '', false, true);
        if (e.code === 'no_token' || e.code === 'bad_token') $('settings-btn').click();
      }
    } finally {
      clearTimeout(timeout);
      g.busy = false;
      vf.classList.remove('reading'); aiBtn.classList.remove('busy');
    }
  }
  aiBtn.addEventListener('click', analyze);

  // ----- 결과 그리기 -----
  function show(r, frame) {
    onPattern(r.pattern);
    $('adv-score-n').textContent = r.score;
    $('adv-ring').style.setProperty('--p', Math.max(0, Math.min(100, r.score)));
    drawZoom(r.zoom, 0, 0);
    suggestWide(r.zoom.action === 'out');
    // 노출: 0 이 아니면 해 아이콘 칩 (누르면 카메라에 바로 적용, 안 되면 보정 안내)
    if (Math.abs(r.exposure.ev) >= 0.3) {
      $('expo-val').textContent = `${r.exposure.ev > 0 ? '+' : '−'}${Math.abs(r.exposure.ev).toFixed(1)}`;
      expo.classList.remove('applied'); expo.hidden = false;
    } else expo.hidden = true;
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
    if (zoomTo(z.factor)) { zf.hidden = true; }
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
  function stopAim() { cancelAnimationFrame(g.aimRaf); g.aimRaf = 0; g.pos = null; g.perfect = false; aim.hidden = true; aim.classList.remove('ok', 'perfect'); }

  function updateAim(r, pos) {
    const dot = $('aim-dot'), line = $('aim-line');
    g.pos = pos;
    if (!pos) {
      g.lostSince ||= Date.now();
      if (Date.now() - g.lostSince > 800) {
        dot.hidden = true; line.style.display = 'none';
        setAdvice('…', `${obj(r.subject.label)} 놓쳤어요`, 'AI 구도를 다시 눌러 주세요');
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
    const roll = getPose()?.roll;
    const j = judgeAlign(dist, roll, AIM_OK);
    aim.classList.toggle('ok', j.placed && !j.perfect);
    aim.classList.toggle('perfect', j.perfect);
    if (j.perfect && !g.perfect) haptic(25);           // 완벽해지는 순간 한 번만
    g.perfect = j.perfect;
    if (j.placed) {
      // 배치 완료 → 수평 → (남은 몸 움직임·줌 조언은 아래 줄로) → 셔터
      const extra = r.move !== 'ok' && !['left', 'right', 'up', 'down'].includes(r.move) ? `더 좋게: ${r.headline}`
        : r.zoom.action === 'in' ? `더 좋게: ${r.zoom.factor}배 확대` : r.tip;
      if (j.perfect) setAdvice('✓', '완벽해요! 지금 셔터!', extra, false, false, true);
      else if (j.levelKnown) setAdvice(roll > 0 ? '↺' : '↻', `수평만 맞추면 돼요 (${Math.abs(roll).toFixed(1)}°)`, '가운데 수평선이 초록이 될 때까지 살짝 돌려요');
      else setAdvice('✓', '지금 찍으세요', extra, false, false, true);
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
    if (!g.last) { analyze(); return; }
    renderDetail(g.last);
    $('ai-sheet').hidden = false;
  });
  $('ai-again').addEventListener('click', () => { $('ai-sheet').hidden = true; analyze(); });
  $('ai-clear').addEventListener('click', () => { $('ai-sheet').hidden = true; clearGuides(); });
  function clearGuides() {
    g.ctrl?.abort(); stopAim(); zf.hidden = true; expo.hidden = true; advice.hidden = true; suggestWide(false);
  }

  expo.addEventListener('click', () => {
    const r = g.last; if (!r) return;
    if (setExposure(r.exposure.ev)) { expo.classList.add('applied'); toast(`노출 ${$('expo-val').textContent} 적용했어요`); }
    else toast(`${r.exposure.say} 찍은 뒤 미리보기에서 "AI 보정"을 누르면 맞춰드려요`, 3500);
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
      <div class="bars">${BREAKDOWN.map(([k, n]) => { const it = r.breakdown?.[k] || { s: 0, why: '' }; return `
        <div class="bar"><span class="bar-name">${n}</span><span class="bar-track"><i style="width:${it.s * 5}%"></i></span><b>${it.s}</b><small>${esc(it.why)}</small></div>`; }).join('')}
      </div>
      <dl class="ai-list">
        <div><dt>구도</dt><dd><b>${esc(p.name)}</b> ${esc(r.pattern_reason)}</dd></div>
        <div><dt>배치</dt><dd>${r.has_subject ? `흰 점으로 표시한 ${esc(obj(r.subject.label))} 민트 원으로 옮겨요.` : '뚜렷한 주인공이 없는 장면이에요.'}</dd></div>
        <div><dt>줌</dt><dd>${zoomText}</dd></div>
        ${r.metrics ? `<div><dt>실측</dt><dd class="measured">밝기 ${r.metrics.avgLuma} · 날아감 ${r.metrics.highlightClipPct}% · 뭉개짐 ${r.metrics.shadowClipPct}% · 색온도 ${r.metrics.estimatedWarmth > 0 ? '+' : ''}${r.metrics.estimatedWarmth}${r.metrics.roll != null ? ` · 기울기 ${r.metrics.roll}°` : ''}</dd></div>` : ''}
        <div><dt>노출</dt><dd><b>${r.exposure.ev > 0 ? '+' : r.exposure.ev < 0 ? '−' : '±'}${Math.abs(r.exposure.ev).toFixed(1)} EV</b> ${esc(r.exposure.say)}</dd></div>
        <div><dt>조언</dt><dd><b>${esc(r.headline)}</b> ${esc(r.tip)}</dd></div>
        <div><dt>보정</dt><dd><b>${esc(r.edit.style)}</b>
          <div class="recipe">${EDIT_KEYS.map(([k, n]) => `<span><small>${n}</small><b>${r.edit[k] > 0 ? '+' : ''}${r.edit[k]}</b></span>`).join('')}</div>
          <small class="note">찍은 사진 미리보기에서 "AI 보정"을 누르면 이 값으로 바로 보정돼요. 사진 앱 편집에서 같은 이름으로 맞춰도 돼요.</small></dd></div>
      </dl>`;
  }

  return { lastEdit: () => g.last?.edit || null };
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
