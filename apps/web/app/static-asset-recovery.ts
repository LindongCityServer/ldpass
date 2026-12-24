// Inline before hydration so recovery also works when route chunks cannot load.
export const staticAssetRecoveryScript = `
(function () {
  if (window.__ldpassAssetRecoveryInstalled) return;
  window.__ldpassAssetRecoveryInstalled = true;
  var key = 'ldpass.static-asset-reload.last-attempt';
  var cooldown = 30000;
  function isStaticUrl(value) {
    try {
      var url = new URL(value, window.location.href);
      return url.origin === window.location.origin && url.pathname.indexOf('/_next/static/') === 0;
    } catch (error) { return false; }
  }
  function recover() {
    var url = new URL(window.location.href);
    if (url.searchParams.has('_ldpass_reload')) return;
    var now = Date.now();
    try {
      var last = Number(window.sessionStorage.getItem(key) || '0');
      if (Number.isFinite(last) && now - last < cooldown) return;
      window.sessionStorage.setItem(key, String(now));
    } catch (error) {
      // The URL marker also bounds recovery when browser storage is unavailable.
    }
    url.searchParams.set('_ldpass_reload', String(now));
    window.location.replace(url.toString());
  }
  function isChunkError(reason) {
    var message = typeof reason === 'string' ? reason :
      reason && typeof reason.message === 'string' ? String(reason.name || '') + ' ' + reason.message : '';
    return /ChunkLoadError|Loading chunk|CSS_CHUNK_LOAD_FAILED|Failed to fetch dynamically imported module/.test(message);
  }
  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && ((target.tagName === 'SCRIPT' && isStaticUrl(target.src)) ||
      (target.tagName === 'LINK' && target.rel === 'stylesheet' && isStaticUrl(target.href)))) {
      recover();
    } else if (isChunkError(event.error || event.message)) {
      recover();
    }
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    if (isChunkError(event.reason)) recover();
  });
})();
`;
