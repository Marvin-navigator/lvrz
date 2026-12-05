const CACHE = 'lvrz-v62';
const ASSETS = ['./', './index.html', './manifest.json'];
self.addEventListener('install', e => {
  self.skipWaiting();
  // v48：预缓存应用图标，装成 PWA / 离线时也能显示新图标
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.concat([
    './favicon-32.png', './icon-192.png', './icon-512.png', './apple-touch-icon-180.png',
    './site.js', './qr.js', './invite.js', './viewer.js'
  ]))).catch(() => {}));
});
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // 跨域请求（CDN / GeoJSON / 地图瓦片）：完全不拦截，交给浏览器
  if (url.origin !== location.origin) return;
  // 下载页与安装包（/dl/）：完全不拦截，一律走网络。
  // 否则会有两个坑：APK 被缓存后用户永远下到第一次那份；
  // /dl/ 的 HTML 会被当成主页面存进 ./index.html，断网时打开主站变成下载页。
  if (url.pathname.indexOf('/dl/') === 0) return;
  // 音频：不拦截。媒体元素发的是 Range 请求，缓存 206 会弄坏后续播放
  if (url.pathname.endsWith('bgm.mp3')) return;
  // 页面导航：网络优先，离线才回退缓存 —— 保证发新版后用户一次刷新就能看到
  if (e.request.mode === 'navigate' || (e.request.headers.get('accept') || '').includes('text/html')) {
    e.respondWith(
      fetch(e.request).then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put('./index.html', clone));
        }
        return res;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(r => {
      if (r) return r;
      return fetch(e.request).then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
