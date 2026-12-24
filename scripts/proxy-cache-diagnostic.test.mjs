import assert from 'node:assert/strict';
import { test } from 'node:test';

import { diagnoseProxyCache, runCli } from './proxy-cache-diagnostic.mjs';

function response(status, body = '', headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Map(Object.entries({ 'content-type': 'text/html', ...headers })),
    async text() {
      return body;
    },
  };
}

function mockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const route = routes.get(url);
    if (!route) return response(404, 'missing');
    return route;
  };
  return { fetchImpl, calls };
}

test('普通 /admin 与诊断 query 会分别取 HTML 并检查全部静态资源', async () => {
  const base = 'https://example.test';
  const oldCss = `${base}/_next/static/css/eeaa14cf90b0e9db.css`;
  const freshCss = `${base}/_next/static/css/9b19882818540acb.css`;
  const routes = new Map([
    [
      `${base}/admin`,
      response(200, `<link href="${oldCss}">`, {
        'x-cache': 'HIT',
        'x-nextjs-cache': 'HIT',
        'cache-control': 'no-cache,max-age=43200',
      }),
    ],
    [
      `${base}/admin?ldpass_diagnostic=041`,
      response(200, `<link href="${freshCss}">`, {
        'x-cache': 'MISS',
        'x-nextjs-cache': 'MISS',
        'cache-control': 'no-store',
      }),
    ],
    [oldCss, response(404)],
    [freshCss, response(200, 'body')],
  ]);
  const { fetchImpl, calls } = mockFetch(routes);
  const result = await diagnoseProxyCache({
    baseUrl: base,
    fetchImpl,
    diagnosticQuery: 'ldpass_diagnostic=041',
  });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 4);
  assert.match(result.findings.join('\n'), /普通路由.*max-age\/s-maxage>0/);
  assert.match(result.findings.join('\n'), /普通路由.*命中共享缓存/);
  assert.match(result.findings.join('\n'), /静态资源 HTTP 404/);
  assert.equal(result.comparison.onlyNormal.length, 1);
});

test('两份 HTML 与资源均可用时通过，且只使用 GET', async () => {
  const base = 'https://example.test';
  const css = `${base}/_next/static/css/new.css`;
  const html = `<script src="${css}"></script>`;
  const routes = new Map([
    [`${base}/admin`, response(200, html, { 'cache-control': 'no-store' })],
    [`${base}/admin?ldpass_diagnostic=041`, response(200, html, { 'cache-control': 'no-store' })],
    [css, response(200, 'ok')],
  ]);
  const { fetchImpl, calls } = mockFetch(routes);
  const result = await diagnoseProxyCache({
    baseUrl: base,
    fetchImpl,
    diagnosticQuery: 'ldpass_diagnostic=041',
  });
  assert.equal(result.ok, true, result.findings.join('\n'));
  assert.deepEqual(
    calls.map((call) => call.options.method),
    ['GET', 'GET', 'GET'],
  );
});

test('CLI 故障返回非零', async () => {
  const stderr = {
    value: '',
    write(chunk) {
      this.value += chunk;
    },
  };
  const code = await runCli([], { stderr, stdout: { write() {} } });
  assert.equal(code, 2);
  assert.match(stderr.value, /需要 --base-url/);
});
