/**
 * Service Worker（sw.js）—— PWA 应用壳离线缓存
 * 策略：
 *   - 绝不缓存 config/cloudbase.config.js（敏感本地配置）或非同源 API 请求
 *   - HTML 导航走网络优先、离线回退缓存 index.html
 *   - 静态 JS / CSS / 图标走网络优先、离线回退缓存
 */

const CACHE_NAME = 'store-daily-report-demo-v2';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './src/data/default-sheetmap.js',
  './src/data/default-stores.js',
  './src/data/demo-seed.js',
  './src/core/constants.js',
  './src/core/date.js',
  './src/core/normalize.js',
  './src/core/labels.js',
  './src/core/split.js',
  './src/core/scrub.js',
  './src/core/numbers.js',
  './src/core/values.js',
  './src/core/match.js',
  './src/core/sender-mapping.js',
  './src/core/parser.js',
  './src/core/ai.js',
  './src/core/ledger.js',
  './src/core/fill.js',
  './src/core/xlsx.js',
  './src/core/sheetmap.js',
  './src/core/flow.js',
  './src/core/sync.js',
  './src/core/analysis.js',
  './src/core/dashboard.js',
  './src/store/repo.js',
  './src/store/idb-repo.js',
  './src/store/cloud-adapter.js',
  './src/ui/app.js',
  './src/ui/helpers.js',
  './src/ui/workbench.js',
  './src/ui/dashboard-view.js',
  './src/ui/ledger-view.js',
  './src/ui/trends-view.js',
  './src/ui/settings-view.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 跳过跨域请求与本地敏感配置文件
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('cloudbase.config.js')) return;

  if (req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html')) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
          return resp;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((networkResp) => {
        if (networkResp && networkResp.ok) {
          const copy = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkResp;
      })
      .catch(() => caches.match(req))
  );
});
