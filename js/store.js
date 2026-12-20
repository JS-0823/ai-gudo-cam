// 포트폴리오 저장소 (IndexedDB, 이 폰의 Safari 안에만 저장)
// photos  { id, blob, time, review, guide, edit, original?, look?, match?, score? }  (original = 보정 전 원본, look = 필름 색감 설정)
// recipes { id, name, time, preset, strength, adj{6}, base? }  — 내 레시피 (base = AI 추천을 저장할 때 그 값 스냅숏)
const DB = 'ai-gudo-cam', STORE = 'photos', RECIPES = 'recipes';
let dbp;

// v2: "내 레시피" 저장소 추가 (기존 사진은 그대로 유지)
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains(RECIPES)) d.createObjectStore(RECIPES, { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => { const d = req.result; d.onversionchange = () => { d.close(); dbp = null; }; resolve(d); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('IndexedDB upgrade blocked: close other tabs of this app');
  });
  return dbp;
}

async function run(mode, fn, store = STORE) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const addPhoto = (blob, extra = {}) => run('readwrite', s => s.add({ blob, time: Date.now(), review: null, ...extra }));
export const putPhoto = photo => run('readwrite', s => s.put(photo));
export const getPhoto = id => run('readonly', s => s.get(id));
export const deletePhoto = id => run('readwrite', s => s.delete(id));
export const listPhotos = async () => ((await run('readonly', s => s.getAll())) || []).sort((a, b) => b.time - a.time);

// 오래 쓰면 Safari 가 저장소를 비우지 않도록 요청 (홈 화면 앱에서 효과적)
navigator.storage?.persist?.().catch(() => {});

/** 성장 루프: 이 사진 직전에 찍은 사진의 촬영 점수 (없으면 null) */
export async function prevScore(photo) {
  const p = (await listPhotos()).find(x => x.id !== photo.id && x.time <= photo.time && typeof x.score === 'number');
  return p ? p.score : null;
}

// ----- 내 레시피 (필름 프리셋 + 강도 + 세부 조정 6개) -----
export const addRecipe = r => run('readwrite', s => s.add({ ...r, time: Date.now() }), RECIPES);
export const deleteRecipe = id => run('readwrite', s => s.delete(id), RECIPES);
export const listRecipes = async () => ((await run('readonly', s => s.getAll(), RECIPES)) || []).sort((a, b) => b.time - a.time);
export async function renameRecipe(id, name) {
  const r = await run('readonly', s => s.get(id), RECIPES);
  if (!r) return;
  r.name = name;
  await run('readwrite', s => s.put(r), RECIPES);
}
export const updateRecipe = r => run('readwrite', s => s.put(r), RECIPES);
