#!/usr/bin/env node
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function withServer(check) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-http-'));
  const server = spawn(process.execPath, ['server.js', '--port', '0'], {
    cwd: path.resolve(__dirname, '..'),
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', STATE_DIR: stateDir },
  });
  const exited = new Promise(resolve => server.once('close', resolve));
  let timeout;
  try {
    const base = await new Promise((resolve, reject) => {
      let output = '';
      timeout = setTimeout(() => reject(Error('Server startup timed out')), 10000);
      server.once('error', reject);
      server.once('exit', code => reject(Error('Server exited with ' + code)));
      server.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/);
        if (match) resolve('http://127.0.0.1:' + match[1]);
      });
    });
    clearTimeout(timeout);
    await check(base, stateDir);
  } finally {
    clearTimeout(timeout);
    server.kill();
    await exited;
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

async function checkHttp(base, stateDir) {
  async function request(route, status, options) {
    const res = await fetch(base + route, { redirect: 'manual', ...options });
    assert.equal(res.status, status, route);
    return res;
  }
  async function json(route, status = 200, options) {
    const res = await request(route, status, options);
    assert.match(res.headers.get('content-type'), /application\/json/);
    return res.json();
  }
  const health = await json('/__health');
  assert.equal(health.ok, true);
  assert.ok(Number.isFinite(Date.parse(health.generated_at)));
  assert.ok(health.uptime_seconds >= 0 && 'release' in health);
  assert.deepEqual(health.dataset, health.datasets.codex);
  assert.deepEqual(Object.keys(health.datasets).sort(), ['agy', 'codex']);
  assert.equal((await json('/api/health')).ok, true);

  for (const tracker of ['codex', 'agy']) {
    const icon = await request('/icon-' + tracker + '.svg', 200);
    assert.match(icon.headers.get('content-type'), /^image\/svg\+xml\b/);
    assert.match(await icon.text(), /<svg\b/);
    const query = '?tracker=' + tracker;
    const { data } = await json('/api/v1/status' + query);
    const resets = (await json('/api/v1/resets' + query)).data;
    assert.ok(Array.isArray(resets));
    assert.equal(data.stats.total, resets.length);
    assert.deepEqual(data.latest_reset?.id ?? null, resets[0]?.id ?? null);
    if (tracker === 'codex') {
      assert.ok(resets.length > 50);
      assert.equal((await json('/api/v1/status')).data.latest_reset.id, data.latest_reset.id);
      assert.ok((await json('/api/v1/resets' + query + '&include_banked=1')).data.length > resets.length);
    }
    for (const route of tracker === 'agy' ? ['/agy', '/en/agy'] : ['/', '/en/']) {
      const html = await (await request(route, 200)).text();
      assert.match(html, /<!doctype html>/i);
      assert.ok(html.includes('data-tracker="' + tracker + '"'));
    }
    const feed = await request((tracker === 'agy' ? '/agy' : '') + '/feed.xml', 200);
    assert.match(feed.headers.get('content-type'), /application\/rss\+xml;\s*charset=utf-8/i);
    assert.match(await feed.text(), /<rss\b/);
  }
  assert.ok(Array.isArray((await json('/api/timeline')).events));
  for (const route of ['/api/v1/status', '/api/v1/resets', '/api/reset-requests']) {
    assert.equal((await json(route + '?tracker=foo', 400)).error, 'invalid_tracker');
  }

  const endpoint = '/api/reset-requests';
  const post = (body, origin = base) => ({
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body,
  });
  assert.equal((await json(endpoint + '?tracker=codex')).count, 0);
  const written = await json(endpoint, 200, post('{"tracker":"codex","n":2}'));
  assert.equal(written.tracker, 'codex');
  assert.equal(written.count, 2);
  assert.equal((await json(endpoint + '?tracker=agy')).count, 0);
  await request(endpoint, 413, post(JSON.stringify({ tracker: 'codex', n: 1, padding: 'x'.repeat(4096) })));
  await request(endpoint, 403, post('{"tracker":"codex","n":1}', 'https://other.example'));
  for (const body of ['{', '[]', 'null', '{"tracker":"oops","n":1}', '{"tracker":"codex","n":0}', '{"tracker":"agy","n":"bad"}']) {
    await request(endpoint, 400, post(body));
  }
  assert.equal((await json(endpoint + '?tracker=codex')).count, 2);
  assert.ok(fs.existsSync(path.join(stateDir, 'pleas.json')));
  await request('/api/v1/status', 405, { method: 'POST' });
  await request('/__health', 405, { method: 'POST' });
  await request(endpoint, 405, { method: 'PUT' });

  for (const [from, to] of [['/rhythm', '/'], ['/en/timeline', '/en/'], ['/codex', '/'], ['/index.html', '/']]) {
    assert.equal((await request(from, 301)).headers.get('location'), to);
  }
  for (const [route, type, caching] of [
    ['/css/style.css', /text\/css/, 'no-cache'], ['/js/app.js', /javascript/, 'no-cache'],
    ['/fonts/baloo2.woff2', /font\/woff2/, 'public, max-age=31536000, immutable'],
  ]) {
    const res = await request(route, 200, { method: 'HEAD' });
    assert.match(res.headers.get('content-type'), type);
    assert.equal(res.headers.get('cache-control'), caching);
    assert.equal(await res.text(), '');
  }
  assert.ok((await (await request('/js/app.js', 200)).arrayBuffer()).byteLength < 5000, 'client fits the 5 KB budget');
  assert.equal(await (await request('/missing.png', 404)).text(), 'Not found');
  await request('/%', 400);
  await request('/%E0%A4%A', 400);
  await request('/__health', 200);
  console.log('PASS: dual-tracker pages, APIs, RSS, write isolation, redirects, assets and invalid requests');
}

module.exports = { withServer };
if (require.main === module) withServer(checkHttp).catch(error => { console.error(error); process.exitCode = 1; });
