// 오프라인 캐시: 앱 파일 + CDN 라이브러리 + AI 모델
const CACHE = 'ai-gudo-cam-v1';
const SHELL = ['./', 'index.html', 'style.css', 'manifest.json', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/filters.js', 'js/color.js', 'js/composition.js', 'js/gallery.js', 'js/claude.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname === 'api.anthropic.com') return;
  const isLib = url.hostname === 'cdn.jsdelivr.net' || url.hostname === 'storage.googleapis.com' || url.hostname === 'tfhub.dev';
  if (isLib) {
    // 라이브러리/모델: 캐시 우선
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    })));
  } else if (url.origin === location.origin) {
    // 앱 파일: 네트워크 우선 (업데이트 즉시 반영), 오프라인이면 캐시
    e.respondWith(fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request)));
  }
});
