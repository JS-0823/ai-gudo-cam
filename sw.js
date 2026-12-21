// 앱 파일 캐시 (오프라인에서도 열림). 버전을 올리면 아이폰에 새 버전이 반영돼요.
const CACHE = 'ai-gudo-cam-v31';
const SHELL = ['./', 'index.html', 'style.css', 'manifest.json', 'js/app.js', 'js/ai.js', 'js/patterns.js', 'js/store.js', 'js/track.js', 'js/edit.js', 'js/library.js', 'js/ui.js', 'icons/icon.svg', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  // cache: 'reload' → GitHub Pages 의 10분 캐시를 건너뛰고 서버에서 새 파일을 받아요
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 같은 사이트 파일만: 네트워크 우선(최신 버전), 오프라인이면 캐시. AI 서버 요청은 건드리지 않음.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // cache: 'no-cache' → 매번 서버에 "바뀌었어?" 확인 (안 바뀌었으면 304 로 빠르게)
  e.respondWith(fetch(new Request(url.href, { cache: 'no-cache', credentials: 'same-origin' })).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
