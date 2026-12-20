// AI 구도캠 — 2단계: 'AI 분석' → 현재 화면을 Cloudflare Worker 로 보내 Claude 의 조언을 표시
// API 키는 Worker 에만 있고, 이 앱은 '앱 비밀번호'(X-App-Token)로만 Worker 에 접속해요.
const DEFAULT_URL = 'https://ai-gudo-cam-api.sinjisub99.workers.dev';
const $ = id => document.getElementById(id);

const cfg = {
  get url() { return (localStorage.getItem('ai-url') || DEFAULT_URL).replace(/\/+$/, ''); },
  get token() { return localStorage.getItem('ai-token') || ''; },
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function setupAI({ video, toast }) {
  let busy = false;

  // 시트 닫기 (✕ 버튼, 바깥 영역 탭)
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { $(b.dataset.close).hidden = true; }));
  for (const id of ['ai-sheet', 'settings']) $(id).addEventListener('click', e => { if (e.target.id === id) $(id).hidden = true; });

  // ----- 설정 -----
  const openSettings = () => {
    $('set-token').value = cfg.token;
    $('set-url').value = cfg.url;
    $('settings').hidden = false;
  };
  $('settings-btn').addEventListener('click', openSettings);
  $('set-save').addEventListener('click', () => {
    const t = $('set-token').value.trim(), u = $('set-url').value.trim();
    t ? localStorage.setItem('ai-token', t) : localStorage.removeItem('ai-token');
    u && u !== DEFAULT_URL ? localStorage.setItem('ai-url', u) : localStorage.removeItem('ai-url');
    $('settings').hidden = true;
    toast('저장했어요');
  });
  $('set-test').addEventListener('click', async () => {
    const url = $('set-url').value.trim().replace(/\/+$/, '') || DEFAULT_URL;
    const token = $('set-token').value.trim();
    try {
      const h = await fetch(`${url}/health`, { cache: 'no-store' }).then(r => r.json());
      if (!h.apiKey || !h.appToken) { toast(`서버는 켜져 있지만 Secret 이 빠졌어요 (${!h.apiKey ? 'ANTHROPIC_API_KEY ' : ''}${!h.appToken ? 'APP_TOKEN' : ''})`, 4000); return; }
      // 비밀번호만 확인: 이미지 없이 보내면 비밀번호가 맞을 때 400, 틀리면 401
      const r = await fetch(`${url}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: '{}' });
      toast(r.status === 401 ? '서버 연결 OK, 하지만 앱 비밀번호가 틀렸어요' : r.status === 400 ? '연결 성공! 비밀번호도 맞아요 ✅' : `응답 코드 ${r.status}`, 3500);
    } catch (e) {
      console.warn(e);
      toast('AI 서버에 연결할 수 없어요. 주소와 배포 상태를 확인해 주세요.', 3500);
    }
  });

  // ----- AI 분석 -----
  $('ai-btn').addEventListener('click', async () => {
    if (busy) return;
    if (!cfg.token) { toast('먼저 설정에서 앱 비밀번호를 입력해 주세요'); openSettings(); return; }
    if (!video.videoWidth) return;

    const frame = grabFrame(video, 1280);
    const body = $('ai-body');
    body.innerHTML = `<div class="ai-loading"><div class="spinner"></div>AI가 화면을 보고 있어요…</div>`;
    $('ai-sheet').hidden = false;
    busy = true; $('ai-btn').classList.add('busy');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90_000);
    try {
      const res = await fetch(`${cfg.url}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-App-Token': cfg.token },
        body: JSON.stringify({ image: frame.base64 }),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.result) throw new Error(data.error || `서버 오류 (${res.status})`);
      render(body, data.result, frame.dataUrl);
    } catch (e) {
      const msg = e.name === 'AbortError' ? '응답이 너무 오래 걸려요. 다시 시도해 주세요.'
        : e instanceof TypeError ? 'AI 서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.'
        : e.message;
      body.innerHTML = `<div class="ai-error">${esc(msg)}</div>`;
    } finally {
      clearTimeout(timer);
      busy = false; $('ai-btn').classList.remove('busy');
    }
  });
}

// 현재 영상 프레임을 긴 변 maxSide 로 줄여 JPEG 로
function grabFrame(video, maxSide) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const k = Math.min(1, maxSide / Math.max(vw, vh));
  const c = document.createElement('canvas');
  c.width = Math.round(vw * k); c.height = Math.round(vh * k);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL('image/jpeg', 0.82);
  return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(',') + 1) };
}

function render(el, r, thumb) {
  const tips = Array.isArray(r.tips) ? r.tips : [];
  el.innerHTML = `
    <div class="ai-top">
      <img src="${thumb}" alt="분석한 화면" />
      <div>
        <div class="ai-score">${esc(r.score)}<small>점</small></div>
        <div class="ai-scene">${esc(r.scene)}</div>
      </div>
    </div>
    <div class="ai-summary">${esc(r.summary)}</div>
    <section class="ai-sec"><h3>📐 구도</h3><p>${esc(r.composition)}</p></section>
    <section class="ai-sec"><h3>🎨 색감·빛</h3><p>${esc(r.color)}</p></section>
    <section class="ai-sec"><h3>✅ 지금 해보세요</h3><ol>${tips.map(t => `<li>${esc(t)}</li>`).join('')}</ol></section>`;
}
