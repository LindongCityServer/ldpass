const cacheName = 'ldpass-app-shell-v5';
const appShellUrls = [
  '/',
  '/manifest.webmanifest',
  '/brand/ldpass_app_icon.svg',
  '/brand/ldpass_app_icon_192.png',
  '/brand/ldpass_app_icon_512.png',
  '/brand/ldpass_apple_touch_icon.png',
  '/brand/ldpass_icon_color.svg',
  '/brand/ldpass_icon.svg',
  '/brand/ldpass_favicon_32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(appShellUrls))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== cacheName).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }

  if (url.pathname.startsWith('/_next/static/')) {
    return;
  }

  if (isBackofficePath(url.pathname) || isSensitivePath(url.pathname)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/'));
    return;
  }

  if (['style', 'script', 'font', 'image', 'manifest'].includes(request.destination)) {
    event.respondWith(staleWhileRevalidate(request));
  }
});

function isBackofficePath(pathname) {
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/provider' ||
    pathname.startsWith('/provider/')
  );
}

// 绑定 token / 登录 next 参数都可能在 URL 里。页面已经返回 no-store，
// 这里再显式跳过 Service Worker 缓存，避免 token 被写进 Cache Storage。
function isSensitivePath(pathname) {
  return (
    pathname === '/account/link/qq' ||
    pathname.startsWith('/account/link/qq/') ||
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/lindong-client' ||
    pathname.startsWith('/lindong-client/')
  );
}

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(cacheName);

  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch {
    return (
      (await cache.match(request)) ??
      (await cache.match(fallbackUrl)) ??
      new Response('离线状态下暂时无法打开该页面。', {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
        },
        status: 503,
      })
    );
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(cacheName);
  const cachedResponse = await cache.match(request);
  const networkResponsePromise = fetch(request)
    .then((response) => {
      if (response.ok) {
        void cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);

  return cachedResponse ?? (await networkResponsePromise) ?? new Response('', { status: 504 });
}
