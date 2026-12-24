#!/usr/bin/env node

/**
 * Read-only production proxy-cache diagnostic.
 * It performs GET requests only. It never sends purge, ban, or cache-clear requests.
 */

import { fileURLToPath } from 'node:url';
import { URL } from 'node:url';

const DEFAULT_ROUTE = '/admin';

export async function fetchSnapshot(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    const body = await response.text();
    const headers = Object.fromEntries(response.headers.entries());
    return {
      url,
      status: response.status,
      ok: response.ok,
      headers,
      body,
      assets: extractAssetUrls(body, url),
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function extractAssetUrls(html, pageUrl) {
  const found = new Set();
  const pattern = /(?:src|href)=["']([^"']+)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const value = match[1];
    try {
      const resolved = new URL(value, pageUrl);
      if (!resolved.pathname.startsWith('/_next/static/')) continue;
      found.add(resolved.toString());
    } catch {
      // Ignore malformed references and let the HTML response itself be inspected.
    }
  }
  return [...found].sort();
}

function header(snapshot, name) {
  return snapshot.headers[String(name).toLowerCase()] ?? '';
}

function hasPositiveCacheLifetime(value) {
  return (
    /(?:^|,|\s)(?:s-maxage|max-age)\s*=\s*(\d+)/i.test(value) &&
    Number(/(?:s-maxage|max-age)\s*=\s*(\d+)/i.exec(value)?.[1] ?? 0) > 0
  );
}

export function inspectSnapshot(snapshot, label) {
  const findings = [];
  const cacheControl = header(snapshot, 'cache-control');
  const contentType = header(snapshot, 'content-type');
  const cacheHit = [header(snapshot, 'x-cache'), header(snapshot, 'x-nextjs-cache')].some((value) =>
    /\bhit\b/i.test(value),
  );
  if (snapshot.status < 200 || snapshot.status >= 300) {
    findings.push(`${label} HTTP ${snapshot.status}`);
  }
  if (!/^text\/html(?:\s*;|$)/i.test(contentType)) {
    findings.push(`${label} Content-Type 不是 HTML: ${contentType || '(缺失)'}`);
  }
  if (!snapshot.assets.length) {
    findings.push(`${label} 未发现 /_next/static/ 资源引用`);
  }
  if (hasPositiveCacheLifetime(cacheControl)) {
    findings.push(`${label} Cache-Control 含 max-age/s-maxage>0: ${cacheControl}`);
  }
  if (cacheHit) {
    findings.push(
      `${label} 命中共享缓存: X-Cache=${header(snapshot, 'x-cache') || '-'} X-Nextjs-Cache=${header(snapshot, 'x-nextjs-cache') || '-'}`,
    );
  }
  return findings;
}

export async function diagnoseProxyCache({
  baseUrl,
  route = DEFAULT_ROUTE,
  diagnosticQuery,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  if (!baseUrl) throw new Error('需要 --base-url 或 LDPASS_BASE_URL');
  const origin = new URL(baseUrl);
  origin.hash = '';
  const normal = new URL(route, origin);
  normal.search = '';
  const fresh = new URL(route, origin);
  const query =
    diagnosticQuery ?? `ldpass_diagnostic=${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  fresh.search = `?${query.replace(/^\?/, '')}`;

  const normalSnapshot = await fetchSnapshot(normal.toString(), { fetchImpl, timeoutMs });
  const freshSnapshot = await fetchSnapshot(fresh.toString(), { fetchImpl, timeoutMs });
  const snapshots = { normal: normalSnapshot, fresh: freshSnapshot };
  const findings = [
    ...inspectSnapshot(normalSnapshot, '普通路由'),
    ...inspectSnapshot(freshSnapshot, '新 query 路由'),
  ];

  const assetResults = {};
  const allAssets = [...new Set([...normalSnapshot.assets, ...freshSnapshot.assets])].sort();
  for (const assetUrl of allAssets) {
    const asset = await fetchSnapshot(assetUrl, { fetchImpl, timeoutMs });
    assetResults[assetUrl] = { status: asset.status, ok: asset.ok };
    if (!asset.ok) findings.push(`静态资源 HTTP ${asset.status}: ${assetUrl}`);
  }

  const normalSet = new Set(normalSnapshot.assets);
  const freshSet = new Set(freshSnapshot.assets);
  const onlyNormal = [...normalSet].filter((asset) => !freshSet.has(asset));
  const onlyFresh = [...freshSet].filter((asset) => !normalSet.has(asset));
  if (onlyNormal.length || onlyFresh.length) {
    findings.push(
      `普通/新 query 资源集合不同: normal-only=${onlyNormal.length}, fresh-only=${onlyFresh.length}`,
    );
  }
  return {
    ok: findings.length === 0,
    baseUrl: origin.origin,
    route,
    diagnosticQuery,
    snapshots,
    assets: assetResults,
    comparison: { onlyNormal, onlyFresh },
    findings,
  };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--base-url') options.baseUrl = argv[++index];
    else if (argument === '--route') options.route = argv[++index];
    else if (argument === '--diagnostic-query') options.diagnosticQuery = argv[++index];
    else if (argument === '--timeout-ms') options.timeoutMs = Number(argv[++index]);
    else if (argument === '--help' || argument === '-h') options.help = true;
    else throw new Error(`未知参数: ${argument}`);
  }
  return options;
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  try {
    const options = parseArgs(argv);
    if (options.help) {
      stdout.write(
        '用法: node scripts/proxy-cache-diagnostic.mjs --base-url https://example.com [--route /admin] [--diagnostic-query ldpass_diagnostic=041]\n',
      );
      return 0;
    }
    const result = await diagnoseProxyCache({
      baseUrl: options.baseUrl ?? process.env.LDPASS_BASE_URL,
      route: options.route,
      diagnosticQuery: options.diagnosticQuery,
      timeoutMs: options.timeoutMs,
    });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  } catch (error) {
    stderr.write(`proxy-cache-diagnostic 失败: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await runCli();
}
