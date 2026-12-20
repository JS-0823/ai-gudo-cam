// 사진 보관함 — 아이폰 사진 앱처럼 화면 하나씩: gallery(그리드) → viewer(전체화면) → editor(보정)
// 원본은 IndexedDB 의 photo.original 에 그대로 보존. 여기서 하는 일은 모두 폰 안에서 끝나요 (AI 평가 버튼만 서버 호출)
import { listPhotos, putPhoto, deletePhoto, prevScore, listRecipes, addRecipe, updateRecipe, deleteRecipe } from './store.js';
import { setupLookEditor, applyLook, recipeLook, recipeSub, makeRecipe, suggestName, isIdentity, previewRenderer, PRESETS, ADJ_KEYS, ZERO } from './edit.js';
import { byId, miniSvg, weeklyChallenge } from './patterns.js';
import { reviewPhoto, esc } from './ai.js';
import { ask } from './ui.js';

const $ = id => document.getElementById(id);

export function setupLibrary({ toast, onClose, onChange, setPattern, openSettings }) {
  const lib = $('library'), img = $('v-img'), stage = $('v-stage');
  const L = { photos: [], idx: 0, from: 'gallery', select: false, sel: new Set(), urls: [], vUrl: null, busy: false };

  const editor = setupLookEditor({
    toast,
    onCommit: () => onChange(),
  });

  // ---------- 화면 전환 ----------
  const setView = v => {
    lib.dataset.view = v;
    lib.classList.remove('bare');
    closePanel();
  };
  async function open({ id = null, from = 'gallery', growth = false } = {}) {
    L.from = from;
    lib.hidden = false;
    if (id == null) { setView('gallery'); renderSkeleton(); }
    L.photos = await listPhotos();
    if (id != null) {
      const i = L.photos.findIndex(p => p.id === id);
      showViewer(i < 0 ? 0 : i);
      if (growth) showGrowth(L.photos[L.idx]);
    } else renderGallery();
  }
  function close() {
    lib.hidden = true;
    setSelect(false);
    L.urls.forEach(u => URL.revokeObjectURL(u)); L.urls = [];
    if (L.vUrl) { URL.revokeObjectURL(L.vUrl); L.vUrl = null; }
    img.removeAttribute('src');
    $('portfolio-grid').innerHTML = '';
    onClose();
  }
  function showGallery() { setView('gallery'); renderGallery(); }

  // ---------- 1) 그리드 ----------
  function renderSkeleton() {
    $('challenge').innerHTML = ''; $('stats').innerHTML = '';
    $('portfolio-grid').innerHTML = Array.from({ length: 9 }, () => '<div class="pf-skel"></div>').join('');
  }
  function renderGallery() {
    const photos = L.photos;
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

    L.urls.forEach(u => URL.revokeObjectURL(u));
    L.urls = photos.map(p => URL.createObjectURL(p.blob));
    $('portfolio-grid').innerHTML = photos.length ? photos.map((p, i) => `
      <button class="pf-item${L.sel.has(p.id) ? ' sel' : ''}" data-i="${i}" aria-label="사진 ${i + 1}">
        <img src="${L.urls[i]}" alt="" loading="lazy" decoding="async" />
        ${p.review ? `<span class="pf-score">${p.review.score}</span>` : ''}
        ${p.look ? '<span class="pf-edited" title="보정됨"></span>' : ''}
        <span class="pf-check" aria-hidden="true"></span>
      </button>`).join('')
      : `<div class="empty">아직 사진이 없어요<br /><small>찍은 사진이 여기에 모여요</small><button id="empty-shoot" class="btn-accent">촬영하러 가기</button></div>`;
    $('sel-toggle').disabled = !photos.length;
    renderMyRecipes();
    if (!photos.length && L.select) setSelect(false);
    updateSelBar();
  }

  function setSelect(on) {
    L.select = on; L.sel.clear();
    lib.classList.toggle('selecting', on);
    $('sel-toggle').textContent = on ? '취소' : '선택';
    $('sel-bar').hidden = !on;
    document.querySelectorAll('.pf-item.sel').forEach(b => b.classList.remove('sel'));
    updateSelBar();
  }
  function updateSelBar() {
    const n = L.sel.size;
    $('sel-count').textContent = n ? `${n}장 선택됨` : '사진을 골라 주세요';
    $('sel-recipe').disabled = $('sel-delete').disabled = !n || L.busy;
  }
  $('sel-toggle').addEventListener('click', () => setSelect(!L.select));
  $('lib-close').addEventListener('click', close);
  $('portfolio-grid').addEventListener('click', e => {
    if (e.target.closest('#empty-shoot')) { close(); return; }
    const b = e.target.closest('.pf-item'); if (!b) return;
    const i = Number(b.dataset.i), p = L.photos[i]; if (!p) return;
    if (L.select) {
      L.sel.has(p.id) ? L.sel.delete(p.id) : L.sel.add(p.id);
      b.classList.toggle('sel', L.sel.has(p.id));
      updateSelBar();
      return;
    }
    L.from = 'gallery';
    showViewer(i);
  });
  $('challenge').addEventListener('click', e => {
    const t = e.target.closest('.ch-try'); if (!t) return;
    setPattern(t.dataset.id); close();
  });
  $('sel-delete').addEventListener('click', async () => {
    const ids = [...L.sel]; if (!ids.length) return;
    if (!await ask({ title: `사진 ${ids.length}장을 삭제할까요?`, msg: '포트폴리오에서만 지워져요. 사진 앱에 저장한 사진은 그대로예요.', ok: `${ids.length}장 삭제`, danger: true })) return;
    L.busy = true; updateSelBar();
    try { for (const id of ids) await deletePhoto(id); }
    catch (e) { console.error(e); toast('일부 사진을 지우지 못했어요'); }
    L.busy = false;
    L.photos = await listPhotos();
    setSelect(false); renderGallery(); onChange();
    toast(`${ids.length}장을 삭제했어요`);
  });
  $('sel-recipe').addEventListener('click', () => {
    const targets = L.photos.filter(p => L.sel.has(p.id));
    if (targets.length) openRecipePanel(targets);
  });

  // ---------- 내 레시피: 사진 없이도 여기서 바로 만들기 · 고치기 · 지우기 ----------
  async function renderMyRecipes() {
    const list = await listRecipes().catch(() => []);
    L.recipes = list;
    $('my-recipes').innerHTML = `
      <div class="mr-head"><span class="label">내 레시피${list.length ? ` · ${list.length}` : ''}</span><button class="mr-new" data-new>＋ 새 레시피</button></div>
      ${list.length ? `<div class="mr-list">${list.map(r => `
        <button class="mr-chip" data-rid="${r.id}"><b>${esc(r.name)}</b><small>${esc(recipeSub(r))}</small></button>`).join('')}</div>`
      : `<button class="mr-empty" data-new>필름 · 강도 · 세부 조정을 골라<br />나만의 색감을 레시피로 저장해 두세요</button>`}`;
  }
  $('my-recipes').addEventListener('click', e => {
    if (e.target.closest('[data-new]')) { openBuilder(null); return; }
    const c = e.target.closest('.mr-chip'); if (!c) return;
    const r = L.recipes.find(x => x.id === Number(c.dataset.rid)); if (r) openBuilder(r);
  });

  // 미리보기용 장면: 가장 최근 사진, 없으면 하늘·바다·피부·초록이 있는 샘플
  function sampleScene() {
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const g = c.getContext('2d');
    let gr = g.createLinearGradient(0, 0, 0, 260); gr.addColorStop(0, '#5b9bd5'); gr.addColorStop(1, '#cfe3f2'); g.fillStyle = gr; g.fillRect(0, 0, 640, 260);
    gr = g.createLinearGradient(0, 260, 0, 340); gr.addColorStop(0, '#2f7fa8'); gr.addColorStop(1, '#5fb0c9'); g.fillStyle = gr; g.fillRect(0, 260, 640, 80);
    gr = g.createLinearGradient(0, 340, 0, 480); gr.addColorStop(0, '#e2c9a0'); gr.addColorStop(1, '#b8956a'); g.fillStyle = gr; g.fillRect(0, 340, 640, 140);
    g.fillStyle = '#fff6d8'; g.beginPath(); g.arc(520, 80, 34, 0, 7); g.fill();
    g.fillStyle = '#3f7d3a'; g.beginPath(); g.ellipse(90, 330, 110, 60, 0, 0, 7); g.fill();
    g.fillStyle = '#5c9a43'; g.beginPath(); g.ellipse(150, 320, 70, 40, 0, 0, 7); g.fill();
    g.fillStyle = '#c94f3d'; g.fillRect(300, 300, 70, 110);                          // 빨간 옷
    g.fillStyle = '#e9b48e'; g.beginPath(); g.arc(335, 270, 32, 0, 7); g.fill();        // 피부
    g.fillStyle = '#2b2118'; g.beginPath(); g.arc(335, 255, 32, Math.PI, 0); g.fill(); // 머리
    g.fillStyle = '#f2d23c'; g.fillRect(430, 380, 90, 60);                          // 노란 소품
    return c;
  }
  const bState = { r: null, look: null, pr: null, raf: 0 };
  async function openBuilder(r) {
    bState.r = r;
    bState.look = r ? { preset: r.preset, strength: r.strength, adj: { ...ZERO(), ...r.adj }, ...(r.base ? { base: r.base } : {}) }
      : { preset: 'portra400', strength: 80, adj: ZERO() };
    const chips = [['clean', '원본', '필름 없음'], ...(bState.look.preset === 'ai' ? [['ai', 'AI 추천', '저장된 값']] : []),
      ...PRESETS.map(p => { const [a, b] = p.label.split(' · '); return [p.id, a, b]; })];
    openPanel(r ? '레시피 고치기' : '새 레시피', `
      <div class="rb-prev"><canvas id="rb-canvas"></canvas><span class="rb-tag" id="rb-tag"></span></div>
      <div id="rb-looks" class="rb-looks">${chips.map(([id, a, b]) => `<button data-id="${id}"><b>${esc(a)}</b><small>${esc(b)}</small></button>`).join('')}</div>
      <label class="rb-row" id="rb-strength-row"><span>강도</span><input id="rb-strength" type="range" min="0" max="100" step="1" /><b id="rb-strength-val"></b></label>
      ${ADJ_KEYS.map(([k, n]) => `<label class="rb-row"><span>${n}</span><input type="range" min="-100" max="100" step="1" data-k="${k}" /><b data-v="${k}"></b></label>`).join('')}
      <form id="rb-form" class="pn-form rb-form">
        <input id="rb-name" maxlength="14" placeholder="이름 (예: 카페 감성)" autocomplete="off" enterkeyhint="done" value="${r ? esc(r.name) : ''}" />
        <button type="submit" class="btn-accent">${r ? '저장' : '레시피 저장'}</button>
      </form>
      ${r ? '<button id="rb-del" class="link-danger rb-del">이 레시피 삭제</button>' : ''}`);
    panel._ctx = null;
    const cv = $('rb-canvas');
    bState.pr = previewRenderer(cv);
    let scene = sampleScene(), tag = '샘플 장면';
    const latest = L.photos[0];
    if (latest) {
      try {
        const bmp = await createImageBitmap(latest.original || latest.blob);
        const c = document.createElement('canvas'); const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
        c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close?.();
        scene = c; tag = '최근 사진으로 미리보기';
      } catch (e) { console.warn(e); }
    }
    if (!$('rb-canvas')) return;          // 그 사이 패널이 닫혔으면
    $('rb-tag').textContent = tag;
    bState.pr.set(scene);
    scene.width = scene.height = 0;
    syncBuilder();
  }
  function syncBuilder() {
    const l = bState.look;
    document.querySelectorAll('#rb-looks button').forEach(b => b.classList.toggle('on', b.dataset.id === l.preset));
    $('rb-strength').value = l.strength; $('rb-strength-val').textContent = `${l.strength}%`;
    $('rb-strength-row').classList.toggle('off', l.preset === 'clean');
    document.querySelectorAll('.rb-row input[data-k]').forEach(i => { i.value = l.adj[i.dataset.k] || 0; $("panel-body").querySelector(`[data-v="${i.dataset.k}"]`).textContent = i.value; });
    drawBuilder();
  }
  function drawBuilder() {
    cancelAnimationFrame(bState.raf);
    bState.raf = requestAnimationFrame(() => bState.pr?.draw(bState.look));
  }
  $('panel-body').addEventListener('click', async e => {
    const chip = e.target.closest('#rb-looks button');
    if (chip) {
      bState.look.preset = chip.dataset.id;
      if (chip.dataset.id !== 'ai') delete bState.look.base;
      if (chip.dataset.id !== 'clean' && !bState.look.strength) bState.look.strength = 80;
      if (!$('rb-name').value.trim() && !bState.r && chip.dataset.id !== 'clean') $('rb-name').placeholder = `이름 (예: ${chip.querySelector('b').textContent})`;
      syncBuilder(); return;
    }
    if (e.target.closest('#rb-del')) {
      const r = bState.r; if (!r) return;
      if (!await ask({ title: `'${r.name}' 레시피를 지울까요?`, msg: '이미 보정한 사진은 그대로예요', ok: '삭제', danger: true })) return;
      try { await deleteRecipe(r.id); } catch (err) { console.error(err); toast('레시피를 지우지 못했어요'); return; }
      closePanel(); await editor.reloadRecipes(); renderMyRecipes();
      toast(`'${r.name}' 레시피를 지웠어요`);
    }
  });
  $('panel-body').addEventListener('input', e => {
    const i = e.target; if (!$('rb-canvas')) return;
    if (i.id === 'rb-strength') { bState.look.strength = Number(i.value); $('rb-strength-val').textContent = `${i.value}%`; drawBuilder(); return; }
    if (i.dataset?.k) { bState.look.adj[i.dataset.k] = Number(i.value); $("panel-body").querySelector(`[data-v="${i.dataset.k}"]`).textContent = i.value; drawBuilder(); }
  });
  $('panel-body').addEventListener('submit', async e => {
    if (e.target.id !== 'rb-form') return;
    e.preventDefault();
    const name = $('rb-name').value.trim().slice(0, 14);
    const l = bState.look, r = bState.r;
    if (!name) { toast('레시피 이름을 넣어 주세요'); $('rb-name').focus(); return; }
    if (isIdentity(l)) { toast('필름을 고르거나 슬라이더를 움직여 주세요'); return; }
    const all = await listRecipes().catch(() => []);
    if (all.some(x => x.name === name && x.id !== r?.id)) { toast('같은 이름의 레시피가 있어요. 다른 이름으로 해 주세요'); return; }
    const data = makeRecipe(name, l, {});
    try {
      if (r) await updateRecipe({ ...data, id: r.id, time: r.time });
      else await addRecipe(data);
    } catch (err) { console.error(err); toast('레시피를 저장하지 못했어요'); return; }
    $('rb-name').blur();
    closePanel(); await editor.reloadRecipes(); renderMyRecipes();
    toast(r ? `'${name}' 레시피를 고쳤어요` : `'${name}' 레시피를 저장했어요`);
  });

  // ---------- 2) 전체화면 뷰어 ----------
  const cur = () => L.photos[L.idx];
  function showViewer(i) {
    if (!L.photos.length) { showGallery(); return; }
    L.idx = Math.max(0, Math.min(L.photos.length - 1, i));
    if (lib.dataset.view !== 'viewer') setView('viewer');
    $('growth').hidden = true;
    paintViewer();
  }
  function paintViewer() {
    const p = cur(); if (!p) return;
    if (L.vUrl) URL.revokeObjectURL(L.vUrl);
    L.vUrl = URL.createObjectURL(p.blob);
    img.src = L.vUrl;
    img.style.transition = 'none'; img.style.transform = '';
    $('v-date').textContent = new Date(p.time).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const score = p.review ? `구도 점수 ${p.review.score}점` : p.score != null ? `촬영 점수 ${p.score}점` : '아직 평가 전';
    $('v-sub').textContent = `${score} · ${L.idx + 1}/${L.photos.length}${p.look ? ' · 보정됨' : ''}`;
    $('v-back-label').textContent = L.from === 'camera' ? '카메라' : '보관함';
    $('v-review').textContent = p.review ? `${p.review.score}점 평가` : 'AI 평가';
  }
  $('v-back').addEventListener('click', () => { if (L.from === 'camera') close(); else showGallery(); });

  // 좌우로 밀어서 이전/다음 사진, 한 번 탭하면 위아래 막대 숨기기
  let sw = null;
  stage.addEventListener('pointerdown', e => { if (!lib.hidden && lib.dataset.view === 'viewer') sw = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, on: false, t: Date.now() }; });
  stage.addEventListener('pointermove', e => {
    if (!sw || e.pointerId !== sw.id) return;
    const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
    if (!sw.on) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
      sw.on = true; stage.setPointerCapture?.(e.pointerId); img.style.transition = 'none';
    }
    const edge = (dx > 0 && L.idx === 0) || (dx < 0 && L.idx === L.photos.length - 1);
    sw.dx = edge ? dx / 3 : dx;
    img.style.transform = `translateX(${sw.dx}px)`;
  });
  const endSwipe = e => {
    if (!sw) return;
    const s = sw; sw = null;
    if (!s.on) {
      if (e.type === 'pointerup' && Date.now() - s.t < 350) lib.classList.toggle('bare');
      return;
    }
    const dir = s.dx < -60 ? 1 : s.dx > 60 ? -1 : 0;
    const next = L.idx + dir;
    if (!dir || next < 0 || next >= L.photos.length) {
      img.style.transition = 'transform .2s var(--ease)'; img.style.transform = '';
      return;
    }
    slideTo(next, dir);
  };
  stage.addEventListener('pointerup', endSwipe);
  stage.addEventListener('pointercancel', endSwipe);
  function slideTo(next, dir) {
    const w = stage.clientWidth;
    img.style.transition = 'transform .16s var(--ease)';
    img.style.transform = `translateX(${-dir * w}px)`;
    setTimeout(() => {
      L.idx = next; paintViewer();
      img.style.transform = `translateX(${dir * w * 0.35}px)`; img.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => {
        img.style.transition = 'transform .2s var(--ease), opacity .2s';
        img.style.transform = ''; img.style.opacity = '';
      }));
    }, 160);
  }

  // 하단 툴바: 편집 · 레시피 · 저장 · 삭제
  $('v-tools').addEventListener('click', e => {
    const b = e.target.closest('button[data-act]'); if (!b || !cur()) return;
    ({ edit: openEditor, recipe: () => openRecipePanel([cur()]), save: savePhoto, delete: deleteCurrent })[b.dataset.act]();
  });

  // iPhone: 공유 시트 → "이미지 저장". 공유는 탭 직후에만 열려서 파일을 바로 만들어서 호출
  async function savePhoto() {
    const p = cur();
    const file = new File([p.blob], `AIgudo_${stamp(p.time)}.jpg`, { type: 'image/jpeg' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (e) { if (e.name === 'AbortError') return; console.warn(e); }
    }
    const a = document.createElement('a');
    a.href = L.vUrl; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function deleteCurrent() {
    const p = cur();
    if (!await ask({ title: '이 사진을 삭제할까요?', msg: '포트폴리오에서만 지워져요. 사진 앱에 저장한 사진은 그대로예요.', ok: '삭제', danger: true })) return;
    try { await deletePhoto(p.id); } catch (e) { console.error(e); toast('사진을 지우지 못했어요'); return; }
    L.photos.splice(L.idx, 1);
    onChange();
    toast('삭제했어요');
    if (!L.photos.length) { L.from === 'camera' ? close() : showGallery(); return; }
    // 다음(더 예전) 사진으로, 마지막이었으면 그 앞 사진으로 자연스럽게
    img.style.transition = 'opacity .15s, transform .15s'; img.style.opacity = '0'; img.style.transform = 'scale(.96)';
    setTimeout(() => {
      L.idx = Math.min(L.idx, L.photos.length - 1); paintViewer();
      img.style.transform = 'scale(.98)'; img.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => { img.style.transition = 'opacity .2s, transform .2s'; img.style.opacity = ''; img.style.transform = ''; }));
    }, 150);
  }

  // 성장 루프: 찍은 직후 뷰어 위에 잠깐 — "목표 구도 일치율 92%" + "78점 (+14점)"
  async function showGrowth(photo) {
    const el = $('growth');
    if (!photo || photo.score == null) { el.hidden = true; return; }
    const prev = await prevScore(photo);
    const d = prev == null ? null : photo.score - prev;
    el.innerHTML = `${photo.match != null ? `<b>목표 구도 일치율 ${photo.match}%</b>` : ''}
      <small>촬영 점수 ${photo.score}점${d == null ? '' : ` <span class="${d >= 0 ? 'up' : 'down'}">(${d >= 0 ? '+' : ''}${d}점)</span>`}</small>`;
    el.classList.remove('out'); el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.classList.add('out'); el._t = setTimeout(() => { el.hidden = true; }, 500); }, 3500);
  }

  // ---------- 3) 보정 화면 (완료/취소 → 뷰어로) ----------
  function openEditor() {
    setView('editor');
    $('e-done').disabled = false; $('e-done').textContent = '완료';
    editor.open(cur()).catch(e => { console.error(e); toast('사진을 열지 못했어요'); });
  }
  $('e-cancel').addEventListener('click', async () => {
    if (editor.hasChanges() && !await ask({ title: '편집을 취소할까요?', msg: '이번에 바꾼 보정은 사라지고 편집 전으로 돌아가요.', ok: '변경 사항 버리기', cancel: '계속 편집', danger: true })) return;
    await editor.cancel();
    showViewer(L.idx);
  });
  $('e-done').addEventListener('click', async () => {
    const b = $('e-done'), changed = editor.hasChanges();
    b.disabled = true; b.textContent = '저장 중…';
    try { await editor.done(); } finally { b.disabled = false; b.textContent = '완료'; }
    showViewer(L.idx);
    if (changed) toast('보정을 저장했어요 · 원본은 그대로 보관돼요');
  });

  // ---------- 아래 패널 ----------
  const panel = $('panel');
  function openPanel(title, html) {
    $('panel-title').textContent = title;
    $('panel-body').innerHTML = html;
    panel.hidden = false;
    requestAnimationFrame(() => panel.classList.add('in'));
  }
  function closePanel() {
    if (bState.pr) { cancelAnimationFrame(bState.raf); bState.pr.release(); bState.pr = null; }
    if (panel.hidden) return;
    panel.classList.remove('in');
    panel.hidden = true;
    $('panel-body').innerHTML = '';
    panel._ctx = null;
  }
  $('panel-close').addEventListener('click', closePanel);
  panel.addEventListener('click', e => { if (e.target === panel) closePanel(); });

  // 레시피 패널: 한 장 → 지금 보정을 레시피로 저장 + 원탭 적용 / 여러 장 → 일괄 적용
  async function openRecipePanel(targets) {
    const recipes = await listRecipes().catch(() => []);
    const one = targets.length === 1 ? targets[0] : null;
    const curRecipe = one?.look?.recipe;
    const canSave = one && !isIdentity(one.look);
    const rows = recipes.map(r => `
      <button class="pn-row${r.id === curRecipe ? ' on' : ''}" data-rid="${r.id}">
        <span><b>${esc(r.name)}</b><small>${esc(recipeSub(r))}</small></span><i>${r.id === curRecipe ? '적용됨' : '적용'}</i>
      </button>`).join('');
    const anyEdited = targets.some(p => p.look);
    openPanel(one ? '레시피' : `레시피 적용 · ${targets.length}장`, `
      ${one ? (canSave ? `
        <button id="pn-save" class="pn-save">＋ 이 사진의 보정을 내 레시피로 저장<small>${esc(recipeSub(one.look))}</small></button>
        <form id="pn-form" class="pn-form" hidden>
          <input id="pn-name" maxlength="14" placeholder="이름 (예: 카페 감성)" autocomplete="off" enterkeyhint="done" />
          <button type="submit" class="btn-accent">저장</button>
        </form>`
        : `<p class="pn-note">편집에서 필름이나 슬라이더를 바꾸면, 그 보정을 레시피로 저장할 수 있어요.</p>`) : ''}
      <span class="label pn-label">내 레시피 — 탭하면 바로 적용</span>
      <div class="pn-list">
        ${rows || `<p class="pn-note">아직 저장한 레시피가 없어요.${one ? '' : '<br />사진 한 장을 편집한 뒤 레시피로 저장해 보세요.'}</p>`}
        ${anyEdited ? `<button class="pn-row ghost" data-rid="clean"><span><b>원본으로 되돌리기</b><small>보정 전 원본 사진</small></span><i>되돌리기</i></button>` : ''}
      </div>
      <p id="pn-progress" class="pn-note" hidden></p>`);
    panel._ctx = { targets, recipes };
  }
  $('panel-body').addEventListener('click', async e => {
    const ctx = panel._ctx; if (!ctx) return;
    if (e.target.closest('#pn-save')) {
      const p = ctx.targets[0];
      $('pn-save').hidden = true; $('pn-form').hidden = false;
      const inp = $('pn-name'); inp.value = suggestName(p.look, p); inp.focus(); inp.select();
      return;
    }
    const row = e.target.closest('.pn-row'); if (!row || L.busy) return;
    const rid = row.dataset.rid;
    const r = rid === 'clean' ? null : ctx.recipes.find(x => x.id === Number(rid));
    const look = r ? recipeLook(r) : null;
    const name = r ? r.name : '원본';
    L.busy = true; updateSelBar();
    panel.classList.add('working');
    const prog = $('pn-progress'); prog.hidden = false;
    let ok = 0;
    for (const [i, p] of ctx.targets.entries()) {
      prog.textContent = ctx.targets.length > 1 ? `적용 중… ${i + 1} / ${ctx.targets.length}` : '적용 중…';
      try { await applyLook(p, look && { ...look, adj: { ...look.adj } }); ok++; } catch (err) { console.error(err); }
    }
    L.busy = false;
    panel.classList.remove('working');
    closePanel();
    onChange();
    if (lib.dataset.view === 'viewer') paintViewer();
    else { setSelect(false); renderGallery(); }
    toast(ok === ctx.targets.length ? (r ? `'${name}' 적용했어요${ok > 1 ? ` · ${ok}장` : ''}` : `원본으로 되돌렸어요${ok > 1 ? ` · ${ok}장` : ''}`) : `${ctx.targets.length}장 중 ${ok}장만 적용했어요`);
  });
  $('panel-body').addEventListener('submit', async e => {
    if (e.target.id !== 'pn-form') return;
    e.preventDefault();
    const ctx = panel._ctx, p = ctx?.targets[0]; if (!p?.look) return;
    const name = $('pn-name').value.trim().slice(0, 14);
    if (!name) { toast('레시피 이름을 넣어 주세요'); return; }
    if (ctx.recipes.some(r => r.name === name)) { toast('같은 이름의 레시피가 있어요. 다른 이름으로 해 주세요'); return; }
    try {
      const id = await addRecipe(makeRecipe(name, p.look, p));
      p.look = { ...p.look, recipe: id };
      await putPhoto(p);
      await editor.reloadRecipes();
      toast(`'${name}' 레시피를 저장했어요`);
      openRecipePanel([p]);
      renderMyRecipes();
    } catch (err) { console.error(err); toast('레시피를 저장하지 못했어요'); }
  });

  // AI 평가 패널 (버튼을 눌렀을 때만 서버에 물어봐요)
  function reviewHtml(r) {
    if (!r) return '<p class="pn-note">AI가 이 사진의 구도와 주제를 보고 점수와 다음에 고칠 점을 알려줘요.</p>';
    const p = byId(r.pattern);
    return `
      <div class="ai-top">
        <div class="ai-score">${esc(r.score)}<small>점</small></div>
        <div><span class="chip">${esc(p.name)} 구도</span><div class="ai-summary small">${esc(r.summary)}</div></div>
      </div>
      <section class="ai-sec"><h3>👍 좋은 점</h3><ul>${(r.good || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>
      <section class="ai-sec"><h3>🔧 다음엔 이렇게</h3><ul>${(r.improve || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul></section>`;
  }
  $('v-review').addEventListener('click', () => {
    const p = cur(); if (!p) return;
    openPanel('AI 평가', `<div id="review">${reviewHtml(p.review)}</div>
      <button id="pn-review" class="btn-accent pn-wide">${p.review ? '다시 평가' : 'AI 평가 받기'}</button>`);
    panel._ctx = null;
  });
  panel.addEventListener('click', async e => {
    if (!e.target.closest('#pn-review')) return;
    const p = cur(), btn = $('pn-review'); if (!p) return;
    btn.disabled = true; btn.textContent = '평가 중…';
    $('review').innerHTML = `<div class="ai-loading"><div class="spinner"></div>AI가 사진을 평가하고 있어요…</div>`;
    try {
      p.review = await reviewPhoto(p.blob);
      await putPhoto(p);
      if ($('review')) $('review').innerHTML = reviewHtml(p.review);
      paintViewer();
      btn.textContent = '다시 평가';
    } catch (err) {
      if ($('review')) $('review').innerHTML = `<div class="ai-error">${esc(err.message)}</div>`;
      btn.textContent = 'AI 평가 받기';
      if (err.code === 'no_token' || err.code === 'bad_token') { closePanel(); openSettings(); }
    } finally { btn.disabled = false; }
  });

  return { open, close, isOpen: () => !lib.hidden };
}

function stamp(t) {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
