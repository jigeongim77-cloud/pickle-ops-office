/* 합동 비서실 PWA 서비스 워커 — 설치 가능(installable) 요건 충족 및 네트워크 우선 처리 */
self.addEventListener('install', function (event) {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  var url = event.request.url || '';
  if (url.indexOf('firebaseio.com') !== -1) return;
  event.respondWith(
    fetch(event.request).catch(function () {
      return caches.match(event.request);
    })
  );
});
