// IndexedDB 에 촬영 사진 저장
const DB = 'ai-gudo-cam', STORE = 'photos';
let dbp = null;

function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  }));
}

export const savePhoto = (blob, meta) => tx('readwrite', s => s.add({ blob, meta, time: Date.now() }));
export const listPhotos = () => tx('readonly', s => s.getAll()).then(a => (a || []).reverse());
export const deletePhoto = id => tx('readwrite', s => s.delete(id));

/** 기기에 저장: 모바일은 공유창(사진에 저장), 그 외엔 다운로드 */
export async function exportPhoto(blob, time = Date.now()) {
  const name = `AIgudo_${new Date(time).toISOString().replace(/[:.]/g, '-').slice(0, 19)}.jpg`;
  const file = new File([blob], name, { type: 'image/jpeg' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
