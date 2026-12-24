import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./static-asset-recovery.ts', import.meta.url), 'utf8');
const script = source.match(/export const staticAssetRecoveryScript = `([\s\S]*)`;/)[1];

function browser(href = 'https://example.test/admin', storageDisabled = false) {
  const listeners = {};
  const navigations = [];
  const values = new Map();
  const location = {
    href,
    origin: new URL(href).origin,
    replace: (value) => navigations.push(value),
  };
  const window = {
    location,
    sessionStorage: {
      getItem(key) {
        if (storageDisabled) throw Error('blocked');
        return values.get(key);
      },
      setItem(key, value) {
        if (storageDisabled) throw Error('blocked');
        values.set(key, value);
      },
    },
    addEventListener(name, handler) {
      listeners[name] = handler;
    },
  };
  vm.runInNewContext(script, { window, URL, Date, Number });
  return { window, listeners, navigations };
}

const chunkFailure = {
  target: { tagName: 'SCRIPT', src: 'https://example.test/_next/static/chunks/admin.js' },
};

test('recovers before hydration and preserves query parameters and fragment', () => {
  const b = browser(
    'https://example.test/lindong-client?challenge=abc&state=xyz&platform=windows&port=3456#confirm',
  );
  b.listeners.error(chunkFailure);
  const url = new URL(b.navigations[0]);
  assert.equal(url.pathname, '/lindong-client');
  assert.equal(url.searchParams.get('challenge'), 'abc');
  assert.equal(url.searchParams.get('state'), 'xyz');
  assert.equal(url.searchParams.get('port'), '3456');
  assert.equal(url.hash, '#confirm');
  assert.ok(url.searchParams.has('_ldpass_reload'));
  b.listeners.error(chunkFailure);
  assert.equal(b.navigations.length, 1);
});

test('does not loop after cache-bypassing navigation even if storage is blocked', () => {
  const b = browser('https://example.test/admin?_ldpass_reload=1', true);
  b.listeners.error(chunkFailure);
  assert.equal(b.navigations.length, 0);
  const first = browser('https://example.test/admin', true);
  first.listeners.error(chunkFailure);
  assert.equal(first.navigations.length, 1);
});

test('ignores unrelated resources and handles CSS and rejected chunk promises', () => {
  const b = browser();
  b.listeners.error({
    target: { tagName: 'SCRIPT', src: 'https://external.test/_next/static/test.js' },
  });
  b.listeners.error({
    target: { tagName: 'IMG', src: 'https://example.test/_next/static/image.png' },
  });
  assert.equal(b.navigations.length, 0);
  b.listeners.error({
    target: { tagName: 'LINK', rel: 'stylesheet', href: '/_next/static/css/style.css' },
  });
  assert.equal(b.navigations.length, 1);
  const rejected = browser();
  rejected.listeners.unhandledrejection({
    reason: { name: 'ChunkLoadError', message: 'Loading chunk 7581 failed' },
  });
  assert.equal(rejected.navigations.length, 1);
});

test('listener installation is idempotent', () => {
  const b = browser();
  const handler = b.listeners.error;
  vm.runInNewContext(script, { window: b.window, URL, Date, Number });
  assert.equal(b.listeners.error, handler);
});
