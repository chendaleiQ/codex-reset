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
  // Nginx serves this one optional script outside the versioned release. Older releases omit it.
  const visit = scripts.indexOf('/_visit.js');
  if (visit !== -1) scripts.splice(visit, 1);
  const expectedScripts = Object.entries(files).filter(([file]) => /^public\/js\/.+\.js$/.test(file))
    .map(([file, hash]) => assetRoute(file.slice('public'.length), hash)).sort();
  assert.deepEqual(scripts, expectedScripts, `${page.pathname}: versioned local scripts`);
  const styles = localReferences(/<link\b(?=[^>]*\srel="stylesheet")[^>]*\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi);
  const css = '/css/style.css';
  assert.deepEqual(styles, [versionedStyle ? assetRoute(css, files['public' + css]) : css], `${page.pathname}: stylesheet reference`);
  return [...scripts, ...styles];
}

async function verifyDeployment(manifest, base = 'https://codex-reset.opentunnel.asia', {ingestSince} = {}) {
  const providers = [['codex', 'Codex', 50], ['agy', 'AGY', 10]];
  if (manifest.files['data/claude-ledger.json']) providers.push(['claude', 'Claude', 10]);
  const synchronizedMaps = Boolean(manifest.files['deploy/refresh-sitemap.sh']);
  const topicPages = manifest.files['seo/topics.js']
    ? require('../seo/topics').topics.map(id => '/' + id) : [];
  // Monthly archive URLs are data-driven: derive them from the deployed
  // timeline so a new month of resets extends the sitemap automatically.
  let archivePages = [];
  if (topicPages.length) {
    const monthOf = at => {
      const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'})
        .formatToParts(new Date(at));
      const year = parts.find(part => part.type === 'year')?.value, month = parts.find(part => part.type === 'month')?.value;
      return year && month ? `/${year}-${month}` : null;
    };
    const timeline = await (await fetch(new URL('/api/timeline', base), {signal: AbortSignal.timeout(20_000)})).json();
    archivePages = [...new Set((timeline.events || []).map(event => monthOf(event.at)).filter(Boolean))]
      .sort().reverse().map(month => '/archive' + month);
  }
  const pageRoutes = [...providers.map(([id]) => id === 'codex' ? '/' : '/' + id), ...topicPages, ...archivePages]
    .flatMap(route => [route, '/en' + route]);
  const pageRelease = manifest.schema_version >= 2;
  // The first live-ledger packages had content versions and script hashes before manifest versioning.
  const liveLedger = pageRelease || Boolean(manifest.files['lib/data-store.js']);
  async function get(route, headers, status = 200, cache = 'no-store') {
    const response = await fetch(new URL(route, base), { signal: AbortSignal.timeout(20_000), cache, redirect: 'manual', headers });
    assert.equal(response.status, status, `${route}: HTTP ${response.status}`);
    return response;
  }
  const freshHeaders = { 'cache-control': 'no-cache' };
  function releaseUrl(route) {
    const url = new URL(route, base);
    url.searchParams.set('_verify_release', `${manifest.id}-${crypto.randomUUID()}`);
    return url;
  }

  const health = await (await get('/__health')).json();
  assert.equal(health.ok, true);
  for (const key of ['id', 'commit', 'sha256', 'dirty']) {
    assert.equal(health.release?.[key], manifest[key], `Public release ${key} mismatch`);
  }
  if (ingestSince !== undefined) {
    const since = Date.parse(ingestSince);
    assert.ok(Number.isFinite(since), 'Invalid ingest acceptance timestamp');
    for (const [tracker] of providers) {
      assert.ok(Date.parse(health.ingest?.[tracker]?.last_success_at) >= since, `${tracker}: no successful collection since ${ingestSince}`);
    }
  }

  for (const asset of ['public/css/style.css', 'public/js/app.js', 'public/fonts/baloo2.woff2',
    ...providers.map(([id]) => 'public/icon-' + id + '.svg')]) {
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
    const url = releaseUrl(route);
    const html = await (await get(url, freshHeaders)).text();
    const root = html.match(/<html\b[^>]*>/i)?.[0] || '';
    assert.match(html, /^<!doctype html>/i, `${route}: doctype`);
    assert.match(html, /<title>[^<]{8,}<\/title>/, `${route}: title`);
    assert.ok(root.includes(`data-tracker="${tracker}"`), `${route}: tracker`);
    assert.ok(root.includes(`lang="${route.startsWith('/en/') ? 'en' : 'zh-CN'}"`), `${route}: locale`);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${route}: h1`);
    assert.match(html, /rel="canonical"/, `${route}: canonical`);
    if (synchronizedMaps) {
      assert.equal(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1], new URL(route, base).href);
    }
    if (pageRelease) assert.ok(root.includes(`data-release="${manifest.id}"`), `${route}: stale HTML release`);
    const topic = [...topicPages, ...archivePages].some(path => route === path || route === '/en' + path);
    if (topic) {
      const second = route.endsWith('/reset-deadlines') ? 'Dataset' : route.endsWith('/time-zones') ? 'Article' : route.endsWith('/timeline') ? 'Dataset' : /\/archive\/\d{4}-\d{2}$/.test(route) ? 'CollectionPage' : 'FAQPage';
      for (const type of ['BreadcrumbList', second]) {
        assert.ok(html.includes('"@type":"' + type + '"'), route + ': ' + type);
      }
    }
    if (liveLedger) checkPageAssets(html, url, topic ? {
      [FLUID_CURSOR_FILE]:manifest.files[FLUID_CURSOR_FILE], 'public/css/style.css':manifest.files['public/css/style.css'],
    } : manifest.files, pageRelease);
    assert.ok(!html.includes('<!--seo-head-->') && !html.includes('<!--seo-body-->'), `${route}: template placeholders replaced`);
    return root.match(/\sdata-status="([^"]*)"/)?.[1];
  }

  // Default fetch caching avoids sending Cache-Control: no-cache on the public crawler URLs.
  const getPublic = route => get(route, {}, 200, 'default');
  const robots = await getPublic('/robots.txt');
  assert.match(robots.headers.get('content-type') || '', /text\/plain/);
  const declared = [...(await robots.text()).matchAll(/^\s*Sitemap:[ \t]*(\S+)/gim)].map(match => match[1]);
  assert.ok(declared.includes(new URL('/sitemap.xml', base).href), 'robots.txt: missing primary sitemap for this origin');

  async function readSitemap(route, bypass = false) {
    const response = bypass ? await get(releaseUrl(route), freshHeaders) : await getPublic(route);
    assert.match(response.headers.get('content-type') || '', /xml/, route + ': content type');
    const xml = await response.text();
    assert.match(xml, /<urlset\b/, route + ': expected URL set');
    if (synchronizedMaps) {
      assert.ok(xml.includes('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'), route + ': missing sitemap namespace');
      assert.match(xml, /<\/urlset>\s*$/, route + ': incomplete XML');
      const entries = [...xml.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>([\d-]+)<\/lastmod><\/url>/g)];
      assert.equal((xml.match(/<url>/g) || []).length, pageRoutes.length, route + ': wrong URL count');
      assert.deepEqual(entries.map(entry => entry[1]).sort(), pageRoutes.map(page => new URL(page, base).href).sort(),
        route + ': unexpected URLs');
      for (const [, , date] of entries) assert.equal(new Date(date).toISOString().slice(0, 10), date);
    }
    return xml;
  }

  // Crawlers request the bare URLs. A healthy cache-busting probe can hide stale or broken edge responses.
  await readSitemap('/sitemap.xml');
  if (synchronizedMaps) {
    await readSitemap('/sitemap-main.xml');
    const fresh = await readSitemap('/sitemap.xml', true);
    assert.equal(await readSitemap('/sitemap-main.xml', true), fresh, 'sitemap aliases disagree');
  }

  if (topicPages.length) {
    for (const prefix of ['', '/en']) {
      for (const topic of [...topicPages, ...archivePages]) await getPage(prefix + topic, 'codex');
      for (const [old, target] of [['/archive', '/timeline'], ['/guide/', '/guide/codex-reset'], ['/guide/does-not-exist', '/guide/codex-5-hour-limit']]) {
        assert.equal((await get(prefix + old, {}, 301)).headers.get('location'), prefix + target);
      }
    }
  }

  if (manifest.files[FLUID_CURSOR_FILE]) {
    const files = {
      [FLUID_CURSOR_FILE]: manifest.files[FLUID_CURSOR_FILE],
      'public/css/style.css': manifest.files['public/css/style.css'],
    };
    for (const route of NOT_FOUND_ROUTES) {
      const url = releaseUrl(route);
      const response = await get(url, freshHeaders, 404);
      assert.match(response.headers.get('cache-control') || '', /(?:^|,)\s*no-store\s*(?:,|$)/i, `${route}: missing no-store cache directive`);
      checkPageAssets(await response.text(), url, files);
    }
  }

  for (const [tracker, name, minimum] of providers) {
    const prefix = tracker === 'codex' ? '' : '/' + tracker;
    const feed = await get(prefix + '/feed.xml');
    assert.match(feed.headers.get('content-type') || '', /application\/rss\+xml/);
    const xml = await feed.text();
    assert.match(xml, /<item>/, `${tracker}: empty RSS`);
    assert.ok(xml.includes(`<title>${name} Resets</title>`), `${tracker}: wrong RSS channel`);
    const routes = [prefix || '/', '/en' + (prefix || '/')];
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
        console.log(`PASS: public TLS release ${release.id}; commit ${release.commit}; static assets, localized pages, sitemap and tracker feeds/APIs`);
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
