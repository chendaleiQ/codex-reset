#!/usr/bin/env node
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { verifyDeployment } = require('./verify-deployment');

const assets = {
  '/js/app.js': '/* fixture */', '/css/style.css': 'body{}', '/fonts/baloo2.woff2': 'fixture font',
  '/icon-codex.svg': '<svg><title>Codex</title></svg>', '/icon-agy.svg': '<svg><title>AGY</title></svg>',
};
const manifest = {
  id: '20261019T100000Z-123456789abc', commit: 'a'.repeat(40), sha256: 'b'.repeat(64), dirty: false,
  files: Object.fromEntries(Object.entries(assets).map(([url, body]) =>
    ['public' + url, crypto.createHash('sha256').update(body).digest('hex')])),
};
let fault;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  if (pathname === '/__health') {
    const release = { ...manifest };
    if (fault === 'old-commit') release.commit = 'c'.repeat(40);
    if (fault === 'dirty') release.dirty = true;
    if (fault === 'wrong-release') release.id = 'previous-release';
    return res.end(JSON.stringify({ ok: true, release }));
  }
  if (Object.hasOwn(assets, pathname)) return res.end(fault === 'stale-asset' ? 'outdated' : assets[pathname]);
  if (pathname === '/robots.txt') {
    res.setHeader('content-type', 'text/plain');
    return res.end('User-agent: *\nSitemap: http://localhost/sitemap.xml');
  }
  if (pathname === '/sitemap.xml') {
    res.setHeader('content-type', 'application/xml');
    return res.end('<urlset/>');
  }
  if (pathname === '/feed.xml' || pathname === '/agy/feed.xml') {
    res.setHeader('content-type', 'application/rss+xml');
    const title = pathname.startsWith('/agy/') ? 'AGY Resets' : 'Codex Resets';
    return res.end(fault === 'empty-rss' ? '<rss/>' : `<rss><channel><title>${title}</title><item></item></channel></rss>`);
  }
  if (pathname.startsWith('/api/v1/')) {
    const tracker = url.searchParams.get('tracker');
    const total = tracker === 'agy' ? 18 : 63;
    const rows = Array.from({ length: total }, (_, i) => ({ id: tracker + i }));
    const data = pathname === '/api/v1/status'
      ? { tracker: fault === 'wrong-tracker' ? 'codex' : tracker, stats: { total }, latest_reset: fault === 'wrong-latest' ? null : rows[0] }
      : fault === 'empty-' + tracker ? [] : rows;
    return res.end(JSON.stringify({ data }));
  }
  if (['/', '/agy', '/en/', '/en/agy'].includes(pathname)) {
    if (pathname === '/en/agy' && fault === 'http-error') { res.writeHead(502); return res.end(); }
    const tracker = pathname.endsWith('/agy') ? 'agy' : 'codex';
    return res.end(`<!doctype html><html data-tracker="${tracker}" lang="${pathname.startsWith('/en/') ? 'en' : 'zh-CN'}"><head><title>Reset Tracker</title><link rel="canonical" href="${pathname}"></head><body><h1>Reset Tracker</h1></body></html>`);
  }
  res.writeHead(404);
  res.end();
});

server.listen(0, '127.0.0.1', async () => {
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await verifyDeployment(manifest, base)).id, manifest.id);
    for (const tracker of ['codex', 'agy']) {
      const files = {...manifest.files};
      delete files['public/icon-' + tracker + '.svg'];
      await assert.rejects(verifyDeployment({...manifest, files}, base), /Missing release asset/);
    }
    for (const [scenario, message] of [
      ['old-commit', /commit mismatch/], ['dirty', /dirty mismatch/], ['wrong-release', /id mismatch/],
      ['stale-asset', /content mismatch/], ['empty-agy', /agy: missing reset history/],
      ['empty-codex', /codex: missing reset history/], ['empty-rss', /empty RSS/],
      ['wrong-tracker', /wrong status tracker/], ['wrong-latest', /latest reset mismatch/], ['http-error', /HTTP 502/],
    ]) {
      fault = scenario;
      await assert.rejects(verifyDeployment(manifest, base), message, scenario);
    }
    console.log('PASS: release verifier checks both trackers and rejects missing icons and ten broken releases');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});
