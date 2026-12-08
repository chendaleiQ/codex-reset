#!/usr/bin/env node
// Verify the exact release through the public TLS entry after the server switches slots.
//
// Static assets must be byte-identical to the release. Page URLs are rendered
// server-side, so they are checked for the markers that matter — status, a real
// title and one h1 — instead of a byte comparison with the shell template.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const PAGE_ROUTES = ['/', '/agy', '/en/', '/en/agy'];
const FLUID_CURSOR_FILE = 'public/js/fluid-cursor.js';
const NOT_FOUND_ROUTES = ['/__verify_missing_page', '/en/__verify_missing_page'];
const assetRoute = (route, hash) => `${route}?v=${hash.slice(0, 16)}`;
const validVersion = version => typeof version === 'string' && /^[0-9a-f]{64}$/.test(version);

function checkPageAssets(html, pageUrl, files, versionedStyle = true) {
  const page = new URL(pageUrl);
  function localReferences(pattern) {
    return Array.from(html.matchAll(pattern), ([, double, single, bare]) => new URL(double ?? single ?? bare, page))
      .filter(url => url.origin === page.origin).map(url => url.pathname + url.search).sort();
  }
  const scripts = localReferences(/<script\b[^>]*\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi);
  const expectedScripts = Object.entries(files).filter(([file]) => /^public\/js\/.+\.js$/.test(file))
    .map(([file, hash]) => assetRoute(file.slice('public'.length), hash)).sort();
  assert.deepEqual(scripts, expectedScripts, `${page.pathname}: versioned local scripts`);
  const styles = localReferences(/<link\b(?=[^>]*\srel="stylesheet")[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi);
  const css = '/css/style.css';
  assert.deepEqual(styles, [versionedStyle ? assetRoute(css, files['public' + css]) : css], `${page.pathname}: stylesheet reference`);
  return [...scripts, ...styles];
}

async function verifyDeployment(manifest, base = 'https://codex-reset.opentunnel.asia', {ingestSince} = {}) {
  const pageRelease = manifest.schema_version >= 2;
  // The first live-ledger packages had content versions and script hashes before manifest versioning.
  const liveLedger = pageRelease || Boolean(manifest.files['lib/data-store.js']);
  async function get(route, headers, status = 200) {
    const response = await fetch(new URL(route, base), { signal: AbortSignal.timeout(20_000), cache: 'no-store', redirect: 'manual', headers });
    assert.equal(response.status, status, `${route}: HTTP ${response.status}`);
    return response;
  }

  const health = await (await get('/__health')).json();
  assert.equal(health.ok, true);
  for (const key of ['id', 'commit', 'sha256', 'dirty']) {
    assert.equal(health.release?.[key], manifest[key], `Public release ${key} mismatch`);
  }
  if (ingestSince !== undefined) {
    const since = Date.parse(ingestSince);
    assert.ok(Number.isFinite(since), 'Invalid ingest acceptance timestamp');
    for (const tracker of ['codex', 'agy']) {
      assert.ok(Date.parse(health.ingest?.[tracker]?.last_success_at) >= since, `${tracker}: no successful collection since ${ingestSince}`);
    }
  }

  for (const asset of ['public/css/style.css', 'public/js/app.js', 'public/fonts/baloo2.woff2',
    'public/icon-codex.svg', 'public/icon-agy.svg']) {
    assert.ok(manifest.files[asset], `Missing release asset: ${asset}`);
  }
  for (const [file, expected] of Object.entries(manifest.files)) {
    if (!file.startsWith('public/')) continue;
    const asset = file.slice('public'.length);
    const versioned = (liveLedger && asset.startsWith('/js/')) || (pageRelease && asset === '/css/style.css');
    const route = versioned ? assetRoute(asset, expected) : asset;
    const body = Buffer.from(await (await get(route)).arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(body).digest('hex'), expected, `${route}: content mismatch`);
  }

  async function getPage(route, tracker) {
    const url = new URL(route, base);
    url.searchParams.set('_verify_release', `${manifest.id}-${crypto.randomUUID()}`);
    const html = await (await get(url, { 'cache-control': 'no-cache' })).text();
    const root = html.match(/<html\b[^>]*>/i)?.[0] || '';
    assert.match(html, /^<!doctype html>/i, `${route}: doctype`);
    assert.match(html, /<title>[^<]{8,}<\/title>/, `${route}: title`);
    assert.ok(root.includes(`data-tracker="${tracker}"`), `${route}: tracker`);
    assert.ok(root.includes(`lang="${route.startsWith('/en/') ? 'en' : 'zh-CN'}"`), `${route}: locale`);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${route}: h1`);
    assert.match(html, /rel="canonical"/, `${route}: canonical`);
    if (pageRelease) assert.ok(root.includes(`data-release="${manifest.id}"`), `${route}: stale HTML release`);
    if (liveLedger) checkPageAssets(html, url, manifest.files, pageRelease);
    assert.ok(!html.includes('<!--seo-head-->') && !html.includes('<!--seo-body-->'), `${route}: template placeholders replaced`);
    return root.match(/\sdata-status="([^"]*)"/)?.[1];
  }

  const robots = await get('/robots.txt');
  assert.match(robots.headers.get('content-type') || '', /text\/plain/);
  assert.match(await robots.text(), /Sitemap: https?:\/\/[^/\s]+\/sitemap\.xml/);
  const sitemap = await get('/sitemap.xml');
  assert.match(sitemap.headers.get('content-type') || '', /xml/);
  assert.match(await sitemap.text(), /<urlset/);

  if (manifest.files[FLUID_CURSOR_FILE]) {
    const files = {
      [FLUID_CURSOR_FILE]: manifest.files[FLUID_CURSOR_FILE],
      'public/css/style.css': manifest.files['public/css/style.css'],
    };
    for (const route of NOT_FOUND_ROUTES) {
      const url = new URL(route, base);
      url.searchParams.set('_verify_release', `${manifest.id}-${crypto.randomUUID()}`);
      const response = await get(url, { 'cache-control': 'no-cache' }, 404);
      assert.match(response.headers.get('cache-control') || '', /(?:^|,)\s*no-store\s*(?:,|$)/i, `${route}: missing no-store cache directive`);
      checkPageAssets(await response.text(), url, files);
    }
  }

  for (const [tracker, minimum] of [['codex', 50], ['agy', 10]]) {
    const feed = await get(tracker === 'agy' ? '/agy/feed.xml' : '/feed.xml');
    assert.match(feed.headers.get('content-type') || '', /application\/rss\+xml/);
    const xml = await feed.text();
    assert.match(xml, /<item>/, `${tracker}: empty RSS`);
    assert.ok(xml.includes(`<title>${tracker === 'agy' ? 'AGY' : 'Codex'} Resets</title>`), `${tracker}: wrong RSS channel`);
    const routes = PAGE_ROUTES.filter(route => route.endsWith('/agy') === (tracker === 'agy'));
    let resets, status, versionsMatch, pagesMatch;
    for (let attempt = 0; attempt < 3; attempt++) {
      const [resetPayload, statusPayload, ...pageVersions] = await Promise.all([
        ...['resets', 'status'].map(async endpoint => (await get(`/api/v1/${endpoint}?tracker=${tracker}`)).json()),
        ...routes.map(route => getPage(route, tracker)),
      ]);
      resets = resetPayload.data;
      status = statusPayload.data;
      const version = resetPayload.meta?.content_version;
      const statusVersion = statusPayload.meta?.content_version;
      versionsMatch = !liveLedger || [statusVersion, status?.content_version].every(value => validVersion(value) && value === version);
      pagesMatch = !liveLedger || pageVersions.every(value => validVersion(value) && value === version);
      if (versionsMatch && pagesMatch) break;
    }
    assert.ok(versionsMatch, `${tracker}: could not read both endpoints at the same content version`);
    assert.ok(pagesMatch, `${tracker}: HTML content version does not match the API`);
    assert.ok(Array.isArray(resets) && resets.length > minimum, `${tracker}: missing reset history`);
    assert.equal(status?.tracker, tracker, `${tracker}: wrong status tracker`);
    assert.equal(status?.stats?.total, resets.length, `${tracker}: total mismatch`);
    assert.ok(status.latest_reset?.id && status.latest_reset.id === resets[0].id, `${tracker}: latest reset mismatch`);
  }
  return health.release;
}

if (require.main === module) {
  (async () => {
    const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    if (process.env.GITHUB_ACTIONS === 'true') {
      assert.equal(manifest.commit, process.env.GITHUB_SHA, 'Release must match the triggering commit');
      assert.equal(manifest.dirty, false, 'Actions must deploy a clean checkout');
    }
    // Nginx reload is graceful; a short retry covers requests reaching the old worker.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const release = await verifyDeployment(manifest, process.env.PUBLIC_URL, {ingestSince: process.env.INGEST_SINCE});
        console.log(`PASS: public TLS release ${release.id}; commit ${release.commit}; static assets, four pages, sitemap and both tracker feeds/APIs`);
        return;
      } catch (error) {
        if (attempt === 3) throw error;
        console.error(`Public verification attempt ${attempt} failed: ${error.message}`);
        await delay(3000);
      }
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { checkPageAssets, verifyDeployment };
