// 포트폴리오 저장소 (IndexedDB, 이 폰의 Safari 안에만 저장)
// { id, blob, time, review, guide, edit, original?, look?, match?, score? }  (original = 보정 전 원본, look = 필름 색감 설정)
const DB = 'ai-gudo-cam', STORE = 'photos';
let dbp;

function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function run(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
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
