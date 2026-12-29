#!/usr/bin/env node
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { verifyDeployment } = require('./verify-deployment');

const cursorScript = '/js/fluid-cursor.js';
const assets = {
  '/js/app.js': '/* fixture */', '/js/history.js': '/* fixture history */', [cursorScript]: '/* fixture fluid cursor */',
  '/css/style.css': 'body{}', '/fonts/baloo2.woff2': 'fixture font',
  '/icon-claude.svg': '<svg><title>Claude</title></svg>',
  '/icon-codex.svg': '<svg><title>Codex</title></svg>', '/icon-agy.svg': '<svg><title>AGY</title></svg>',
};
const manifest = {
  schema_version: 2, id: '20261019T100000Z-123456789abc', commit: 'a'.repeat(40), sha256: 'b'.repeat(64), dirty: false,
  files: {'deploy/refresh-sitemap.sh':'1'.repeat(64), 'seo/topics.js':'2'.repeat(64), 'data/claude-ledger.json': 'f'.repeat(64), 'lib/data-store.js': 'c'.repeat(64), ...Object.fromEntries(Object.entries(assets).map(([url, body]) =>
    ['public' + url, crypto.createHash('sha256').update(body).digest('hex')]))},
};
const contentVersion = tracker => (tracker === 'agy' ? 'd' : 'e').repeat(64);
const startedAt = '2026-12-01T12:00:00.000Z';
const checkedAt = '2026-12-01T12:01:00.000Z';
const pageNonces = new Set(), missingPageNonces = new Set(), sitemapNonces = new Set();
let fault, codexStatusReads = 0;
const guideSlugs = ['codex-reset','codex-5-hour-limit','codex-banked-reset','codex-quota-run-out','codex-reset-alert','codex-usage-limit-today','codex-weekly-limit','codex-http-429','codex-reset-time','codex-reset-announcement','codex-reset-faq','reset-api','codex-reset-probability','agy-gemini-reset','claude-code-reset'];
const topicPaths = ['/timeline', '/time-zones', '/reset-deadlines', '/about', '/status', ...guideSlugs.map(slug => '/guide/' + slug)];
const archivePaths = ['/archive/2026-08', '/archive/2026-09'];
const pages = ['/', '/agy', '/claude', ...topicPaths, ...archivePaths].flatMap(route => [route, '/en' + route]);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  if (pathname === '/__health') {
    const release = { ...manifest };
    if (fault === 'old-commit') release.commit = 'c'.repeat(40);
    if (fault === 'dirty') release.dirty = true;
    if (fault === 'wrong-release') release.id = 'previous-release';
    return res.end(JSON.stringify({ ok: true, release, ingest: {
      claude: {last_success_at: checkedAt}, codex: {last_success_at: checkedAt}, agy: {last_success_at: fault === 'stale-ingest' ? '2026-12-01T11:59:00Z' : checkedAt},
    }}));
  }
  if (fault === 'script-error' && pathname === cursorScript) { res.writeHead(404); return res.end(); }
  if (Object.hasOwn(assets, pathname)) return res.end(fault === 'stale-asset' ? 'outdated' : assets[pathname]);
  if (pathname === '/robots.txt') {
    res.setHeader('content-type', 'text/plain');
    const host = fault === 'wrong-robots-host' && !req.headers['cache-control'] ? 'elsewhere.example' : req.headers.host;
    return res.end(`User-agent: *\nSitemap: http://${host}/sitemap.xml`);
  }
  const topic = [...topicPaths, ...archivePaths].some(path => pathname === path || pathname === '/en' + path);
  if (pathname === '/guide/' || pathname === '/en/guide/') {
    res.writeHead(301, {location: pathname + 'codex-reset'});
    return res.end();
  }
  if (pathname === '/archive' || pathname === '/en/archive' ||
      (/\/guide\/[^/]+$/.test(pathname) && !guideSlugs.some(slug => pathname.endsWith('/guide/' + slug)))) {
    const prefix = pathname.startsWith('/en/') ? '/en' : '';
    res.writeHead(301, {location: prefix + (pathname.includes('archive') ? '/timeline' : '/guide/codex-5-hour-limit')});
    return res.end();
  }
  if (pathname === '/api/timeline') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({events: [
      {id: 'a1', at: '2026-08-15T12:00:00Z'}, {id: 'a2', at: '2026-09-15T12:00:00Z'},
    ]}));
  }
  if (pathname === '/sitemap.xml' || pathname === '/sitemap-main.xml') {
    res.setHeader('content-type', 'application/xml');
    const nonce = url.searchParams.get('_verify_release');
    const fresh = nonce?.startsWith(manifest.id + '-') && !sitemapNonces.has(nonce) && req.headers['cache-control'] === 'no-cache';
    if (fresh) sitemapNonces.add(nonce);
    const cached = !nonce && !req.headers['cache-control'] && !req.headers.pragma;
    const stale = nonce ? !fresh : cached && fault === 'stale-edge' + pathname;
    const visiblePages = stale ? pages.slice(0, 4) : pages;
    const xmlns = fault === 'invalid-sitemap' ? '' : ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
    return res.end('<urlset' + xmlns + '>' + visiblePages.map(route => `<url><loc>http://${req.headers.host}${route}</loc><lastmod>2026-12-09</lastmod></url>`).join('') + '</urlset>');
  }
  if (pathname === '/feed.xml' || pathname === '/agy/feed.xml' || pathname === '/claude/feed.xml') {
    res.setHeader('content-type', 'application/rss+xml');
    const title = pathname.startsWith('/claude/') ? 'Claude Resets' : pathname.startsWith('/agy/') ? 'AGY Resets' : 'Codex Resets';
    return res.end(fault === 'empty-rss' ? '<rss/>' : `<rss><channel><title>${title}</title><item></item></channel></rss>`);
  }
  if (pathname.startsWith('/api/v1/')) {
    const tracker = url.searchParams.get('tracker');
    const total = tracker === 'agy' ? 18 : 63;
    const rows = Array.from({ length: total }, (_, i) => ({ id: tracker + i }));
    const isStatus = pathname === '/api/v1/status';
    const data = isStatus
      ? { tracker: fault === 'wrong-tracker' ? 'codex' : tracker, stats: { total }, latest_reset: fault === 'wrong-latest' ? null : rows[0] }
      : fault === 'empty-' + tracker ? [] : rows;
    let content_version = contentVersion(tracker);
    if (fault === 'changing-ledger' && tracker === 'codex' && isStatus && ++codexStatusReads === 1) content_version = '1'.repeat(64);
    if (fault === 'missing-versions' || fault === 'legacy') content_version = undefined;
    if (fault === 'malformed-versions') content_version = 'G'.repeat(64);
    if (isStatus) data.content_version = fault === 'stale-status-data' ? '0'.repeat(64)
      : fault === 'missing-status-data' ? undefined : content_version;
    return res.end(JSON.stringify({ data, meta: {content_version} }));
  }
  if (['/__verify_missing_page', '/en/__verify_missing_page'].includes(pathname)) {
    const hash = fault === 'stale-404-script' && pathname.startsWith('/en/') ? '1'.repeat(16) : manifest.files['public' + cursorScript].slice(0, 16);
    const css = manifest.files['public/css/style.css'].slice(0, 16);
    const nonce = url.searchParams.get('_verify_release');
    if (nonce?.startsWith(manifest.id + '-') && !missingPageNonces.has(nonce) && req.headers['cache-control'] === 'no-cache') {
      missingPageNonces.add(nonce);
      if (fault !== 'cacheable-404' || !pathname.startsWith('/en/')) {
        res.setHeader('cache-control', 'private, no-store');
        res.setHeader('cloudflare-cdn-cache-control', 'no-store');
      }
    }
    res.writeHead(404);
    return res.end(`<link rel="stylesheet" href="/css/style.css?v=${css}"><script src="${cursorScript}?v=${hash}"></script>`);
  }
  if (pages.includes(pathname)) {
    if (pathname === '/en/agy' && fault === 'http-error') { res.writeHead(502); return res.end(); }
    const tracker = topic ? 'codex' : pathname.split('/').at(-1) || 'codex';
    const nonce = url.searchParams.get('_verify_release');
    const fresh = nonce?.startsWith(manifest.id + '-') && !pageNonces.has(nonce) && req.headers['cache-control'] === 'no-cache';
    if (fresh) pageNonces.add(nonce);
    const release = fresh && fault !== 'stale-release' ? manifest.id : 'previous-release';
    const version = fault === 'stale-page-version' ? '1'.repeat(64) : contentVersion(tracker);
    const scriptPaths = topic ? [] : ['/js/app.js', '/js/history.js'];
    if (fault !== 'legacy' && fault !== 'pre-schema') scriptPaths.push(cursorScript);
    const scripts = scriptPaths.map(asset => {
      const hash = fault === 'stale-script' && asset === cursorScript ? '1'.repeat(16) : manifest.files['public' + asset].slice(0, 16);
      return `<script src="${asset}${fault === 'legacy' ? '' : '?v=' + hash}"></script>`;
    }).join('');
    const css = fault === 'legacy' || fault === 'pre-schema' || fault === 'unversioned-css' ? '' : '?v=' + manifest.files['public/css/style.css'].slice(0, 16);
    const markers = fault === 'legacy' ? '' : `data-release="${release}" data-status="${version}"`;
    return res.end(`<!doctype html><html data-tracker="${tracker}" lang="${pathname.startsWith('/en/') ? 'en' : 'zh-CN'}" ${markers}><head><title>Reset Tracker</title><link rel="canonical" href="http://${req.headers.host}${pathname}"><link rel="stylesheet" href="/css/style.css${css}">${scripts}${topic ? '<script type="application/ld+json">[{"@type":"BreadcrumbList"},{"@type":"Dataset"},{"@type":"FAQPage"},{"@type":"Article"},{"@type":"CollectionPage"}]</script>' : ''}</head><body><h1>Reset Tracker</h1></body></html>`);
  }
  res.writeHead(404);
  res.end();
});

server.listen(0, '127.0.0.1', async () => {
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await verifyDeployment(manifest, base, {ingestSince:startedAt})).id, manifest.id);
    assert.equal(pageNonces.size, pages.length, 'all localized pages bypass the simulated edge cache');
    assert.equal(missingPageNonces.size, 2, 'both missing-page probes bypass the simulated edge cache');
    assert.equal(sitemapNonces.size, 2, 'both sitemaps bypass the simulated edge cache');
    fault = 'stale-ingest';
    await assert.rejects(verifyDeployment(manifest, base, {ingestSince:startedAt}), /agy: no successful collection since/);
    fault = 'changing-ledger';
    assert.equal((await verifyDeployment(manifest, base)).id, manifest.id);
    assert.equal(codexStatusReads, 2, 'a collection between API requests is retried');
    const {schema_version, ...priorManifest} = {...manifest, files:{...manifest.files}};
    delete priorManifest.files['seo/topics.js'];
    delete priorManifest.files['deploy/refresh-sitemap.sh'];
    delete priorManifest.files['data/claude-ledger.json'];
    delete priorManifest.files['public' + cursorScript];
    fault = 'pre-schema';
    assert.equal((await verifyDeployment(priorManifest, base)).id, manifest.id);
    const legacy = {...priorManifest, files:{...priorManifest.files}};
    delete legacy.files['lib/data-store.js'];
    fault = 'legacy';
    assert.equal((await verifyDeployment(legacy, base)).id, manifest.id);
    fault = null;
    for (const tracker of ['codex', 'agy', 'claude']) {
      const files = {...manifest.files};
      delete files['public/icon-' + tracker + '.svg'];
      await assert.rejects(verifyDeployment({...manifest, files}, base), /Missing release asset/);
    }
    for (const [scenario, message] of [
      ['invalid-sitemap', /missing sitemap namespace/],
      ['wrong-robots-host', /robots\.txt: missing primary sitemap/],
      ['stale-edge/sitemap.xml', /\/sitemap\.xml: wrong URL count/],
      ['stale-edge/sitemap-main.xml', /\/sitemap-main\.xml: wrong URL count/],
      ['old-commit', /commit mismatch/], ['dirty', /dirty mismatch/], ['wrong-release', /id mismatch/],
      ['stale-asset', /content mismatch/], ['empty-claude', /claude: missing reset history/], ['empty-agy', /agy: missing reset history/],
      ['stale-release', /stale HTML release/], ['stale-page-version', /HTML content version does not match/],
      ['stale-script', /versioned local scripts/], ['script-error', /fluid-cursor\.js.*HTTP 404/], ['unversioned-css', /stylesheet reference/],
      ['stale-404-script', /\/en\/__verify_missing_page: versioned local scripts/],
      ['cacheable-404', /\/en\/__verify_missing_page: missing no-store cache directive/],
      ['missing-versions', /both endpoints at the same content version/], ['malformed-versions', /both endpoints at the same content version/],
      ['stale-status-data', /both endpoints at the same content version/], ['missing-status-data', /both endpoints at the same content version/],
      ['empty-codex', /codex: missing reset history/], ['empty-rss', /empty RSS/],
      ['wrong-tracker', /wrong status tracker/], ['wrong-latest', /latest reset mismatch/], ['http-error', /HTTP 502/],
    ]) {
      fault = scenario;
      await assert.rejects(verifyDeployment(manifest, base), message, scenario);
    }
    console.log('PASS: release verifier handles cache bypass, concurrent data updates and older manifests, and rejects stale or invalid release content');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});
