#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {withServer} = require('./check-server');
const {initializeDataDir, writeJson} = require('../lib/data-store');
const {heatmapFor} = require('../lib/trackers');

const root = path.resolve(__dirname, '..');
const fixed = require('./fixtures/runtime-ledgers.json');
const codexSeed = fixed['ledger.json'];
const agySeed = fixed['agy-ledger.json'];
const post = {type: 'reset', source: 'operator-observed', confirmed: false,
  url: 'https://x.com/thsottiaux/status/701', announced_at: '2026-12-05T04:44:12.000Z', text: 'A new reset is planned.'};
const confirmedAt = '2026-12-06T07:27:55.000Z';
const r063At = '2026-12-03T07:27:55.000Z';
const r063Posted = '2026-12-02T04:44:12.784Z';

async function until(check) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(20);
  }
  throw new Error('Expected fixture did not become observable');
}

async function checkActionMetrics() {
  const events = [], beg = {dataset: {mode: 'beg', label: '{count}'}}, push = {};
  const roles = {'[data-role=beg]': beg, '[data-role=beg-count]': {dataset: {count: '0'}}, '[data-role=push]': push};
  const notification = {permission: 'denied', async requestPermission() { return this.permission; }};
  let flush, poll, failed = false;
  const storage = new Proxy({}, {set(obj, key, value) { obj[key] = String(value); return true; }});
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8'), {
    document: {documentElement: {lang: 'en', dataset: {tracker: 'codex'}},
      querySelector: selector => roles[selector], querySelectorAll: () => []},
    window: {Notification: notification, dispatchEvent(event) { events.push([event.type, event.detail]); }},
    CustomEvent: class { constructor(type, {detail}) { this.type = type; this.detail = detail; } },
    matchMedia: () => ({}), trackerTimeFormat() {}, ResetHistory: {refresh() {}}, localStorage: storage,
    setTimeout(fn) { flush = fn; }, clearTimeout() {},
    setInterval(fn, ms) { if (ms === 30000) poll = fn; },
    fetch: async () => failed ? new Response('', {status: 503}) : Response.json({mode: 'beg', count: 2, writable: true}),
  });
  await poll();
  beg.onclick(); beg.onclick();
  await flush();
  failed = true;
  await poll();
  beg.onclick();
  await flush();
  await push.onclick();
  notification.permission = 'granted';
  await push.onclick();
  await push.onclick();
  assert.deepEqual(events, ['plea_request', 'plea_success', 'plea_request', 'plea_error',
    'alert_request', 'alert_error', 'alert_request', 'alert_enabled', 'alert_request', 'alert_disabled']
    .map(name => ['site:metric', name]), 'one outcome per batch or toggle, no metrics from polling');
}

async function checkPolling(before, after, base, script, counter = false) {
  const code = await (await fetch(base + script)).text();
  const helper = await (await fetch(base + '/js/page-refresh.js')).text();
  let status, clock, navigations, cleaned;
  function openPage(href, loaded, sessionStorage) {
    const roles = counter ? {
      '[data-role=beg]': {dataset: {mode: loaded.mode, label: '{count}'}},
      '[data-role=beg-count]': {dataset: {count: '0'}},
    } : {};
    const document = {documentElement: {lang: 'zh-CN', dataset: {
      tracker: 'codex', status: loaded.content_version, latestId: loaded.epoch,
    }}, querySelector: selector => roles[selector] ?? null, querySelectorAll: () => []};
    let poll;
    const location = {href, replace(url) { navigations.push(url); }};
    const history = {state: null, replaceState(_state, _title, url) { cleaned.push(url); }};
    const context = vm.createContext({
      document, window: {}, URL, location, history, sessionStorage, matchMedia: () => ({}),
      Date: class extends Date { static now() { return clock; } },
      trackerTimeFormat: () => {}, ResetHistory: {refresh() {}},
      fetch: async url => {
        assert.equal(url, counter ? '/api/reset-requests?tracker=codex' : '/api/v1/status?tracker=codex');
        return Response.json(counter ? status : {data: status});
      },
      setInterval(fn, interval) { if (interval === (counter ? 30_000 : 60_000)) poll = fn; },
    });
    vm.runInContext(helper, context);
    vm.runInContext(code, context);
    return poll;
  }
  const storage = new Map();
  const session = {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)};
  const target = counter ? `mode-${after.epoch}-${after.mode}` : after.content_version;
  for (const freshArrives of [true, false]) {
    const sessionStorage = freshArrives ? session : undefined;
    status = before;
    clock = Date.now();
    navigations = [];
    cleaned = [];
    const url = base + '/?from=test#log';
    let poll = openPage(url, before, sessionStorage);
    await poll();
    assert.equal(navigations.length, 0);
    status = after;
    await poll();
    const max = freshArrives ? 2 : 3;
    for (let attempt = 1; attempt <= max; attempt++) {
      assert.equal(navigations.length, attempt);
      const refreshed = new URL(navigations.at(-1));
      assert.equal(refreshed.searchParams.get('_cv'), `${target}.${attempt}`);
      assert.equal(refreshed.searchParams.get('from'), 'test');
      assert.equal(refreshed.hash, '#log');
      const fresh = freshArrives && attempt === max;
      poll = openPage(refreshed.href, fresh ? after : before, sessionStorage);
      assert.equal(new URL(cleaned.at(-1), base).href, url);
      if (fresh && sessionStorage) assert.equal(storage.size, 0, 'clear retries for the loaded target');
      clock += 59_999;
      await poll();
      assert.equal(navigations.length, attempt, 'no retry within the edge cache period');
      clock++;
      await poll();
    }
    clock += 60_000;
    await poll();
    assert.equal(navigations.length, max, freshArrives ? 'stop after loading the target' : 'stop after three stale responses');
  }
}

async function main() {
  await checkActionMetrics();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-runtime-'));
  const dataDir = path.join(tmp, 'live');
  const existingAgy = {...agySeed, updated_at: '2026-12-07T01:00:00.000Z'};
  const file = name => path.join(dataDir, name);
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  let codexRequests = 0, codexMode = 'retry', agyMode = 'incomplete', agyStatus, modelReply;
  const newAgy = {id: '951', announced_at: confirmedAt, text: 'AGY quota reset.',
    source: {author: '_mohansolo', url: 'https://x.com/_mohansolo/status/951'}, sources: []};
  const fixture = http.createServer(async (req, res) => {
    const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/claude') return json({providers:{claude:{account:'ClaudeDevs', events:[
      {id:'123', kind:'reset', verification:'curated', date:'2026-01-01T00:00:00Z', note:'Reset.', scope:'all', url:'https://x.com/ClaudeDevs/status/123'},
    ]}}});
    if (url.pathname === '/codex') {
      codexRequests++;
      if (codexMode === 'timeout') return;
      if (codexMode === 'retry' && codexRequests === 1) { res.writeHead(503).end(); return; }
      return json({events: [post, ...Array.from({length: 19}, (_, i) => ({...post, source: 'observed',
        url: 'https://x.com/thsottiaux/status/' + (800 + i)}))]});
    }
    if (url.pathname === '/api/v1/status') {
      const send = () => json({data: {scheduled_reset: null, active_watch: null,
        stats: {total: agySeed.resets.length + (agyMode === 'incomplete' ? 2 : 1)}}});
      if (agyMode === 'incomplete') agyStatus = send;
      else send();
      return;
    }
    if (url.pathname === '/api/v1/resets') return json({data: [newAgy, ...agySeed.resets], pagination: {has_more: false}});
    if (url.pathname === '/model') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const {items} = JSON.parse(JSON.parse(body).messages.find(m => m.role === 'user').content);
      modelReply = () => json({choices: [{message: {content: JSON.stringify({items: items.map(({id, text}) =>
        ({id, text_zh: '已翻译 ' + text, text_en: null, mentioned_times: []}))})}}]});
      return;
    }
    res.writeHead(404).end();
  });
  try {
    process.env.DATA_DIR = path.join(tmp, 'seeded');
    initializeDataDir();
    for (const name of Object.keys(fixed)) {
      assert.deepEqual(fs.readFileSync(path.join(process.env.DATA_DIR, name)), fs.readFileSync(path.join(root, 'data', name)));
    }
    process.env.DATA_DIR = dataDir;
    fs.mkdirSync(dataDir);
    for (const [name, value] of Object.entries(fixed)) writeJson(name, value);
    writeJson('agy-ledger.json', existingAgy);
    writeJson('claude-ledger.json', {resets:[]});
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const upstream = 'http://127.0.0.1:' + fixture.address().port;
    const mock = path.join(tmp, 'model.cjs');
    fs.writeFileSync(mock, `const request = global.fetch, timeout = AbortSignal.timeout;
global.fetch = (url, init) => request(url === 'https://openrouter.ai/api/v1/chat/completions' ? ${JSON.stringify(upstream + '/model')} : url, init);
if (process.env.FIXTURE_FAST_TIMEOUT) AbortSignal.timeout = ms => timeout(ms === 7000 ? 70 : ms);`);
    const running = new Set();
    function ingest(...args) {
      return new Promise(resolve => {
        const child = execFile(process.execPath, ['--require', mock, 'tools/ingest.js', '--apply',
          '--timeline-url', upstream + '/codex', '--agy-base-url', upstream, ...args],
        {cwd: root, timeout: 10_000, env: {...process.env, INGEST_CLAUDE_URL: upstream + '/claude', OPENROUTER_API_KEY: 'fixture-only',
          FIXTURE_FAST_TIMEOUT: codexMode === 'timeout' ? '1' : ''}}, (error, stdout, stderr) => {
          running.delete(child);
          resolve({status: error ? error.code || error.signal || 1 : 0, output: stdout + stderr});
        });
        running.add(child);
      });
    }
    try {
      await withServer(async base => {
        const get = async route => {
          const res = await fetch(base + route);
          assert.equal(res.status, 200, route);
          return res;
        };
        const json = async route => (await get(route)).json();
        const status = async (tracker = 'codex') => (await json('/api/v1/status?tracker=' + tracker)).data;
        const html = async route => (await get(route)).text();
        const health = async () => (await json('/__health')).ingest;

        assert.deepEqual(read('ledger.json'), codexSeed);
        assert.deepEqual(read('agy-ledger.json'), existingAgy);
        initializeDataDir();
        assert.deepEqual(read('agy-ledger.json'), existingAgy);
        const initial = await status();
        assert.equal(initial.latest_reset.id, 'r063');
        assert.equal(initial.stats.last_reset_at, r063At);
        assert.equal(initial.latest_reset.reset_at, r063At);
        assert.equal(initial.latest_reset.posted_at, r063Posted);
        assert.equal(initial.latest_reset.announced_at, '2026-12-02T04:44:12.000Z');
        const timeline = await json('/api/timeline');
        assert.equal(timeline.last_reset_at, r063At);
        assert.deepEqual(timeline.events.find(row => row.id === 'r063'), codexSeed.events.find(row => row.id === 'r063'));
        const resets = (await json('/api/v1/resets')).data;
        const cells = heatmapFor(resets, {timeZone: 'UTC', now: Date.parse('2026-12-07T00:00:00Z')}).cells;
        assert.equal(cells.find(cell => cell.date === '2026-12-03').count, 1);
        assert.equal(cells.find(cell => cell.date === '2026-12-02').count, 1);
        const home = await html('/');
        assert.match(home, new RegExp(`class="hero-sub"><time datetime="${r063At}"`));
        assert.match(home, new RegExp(`data-reset-at="${r063At}"`));
        assert.match(home, new RegExp(`class="when"><time datetime="${r063Posted}"`));
        assert.match(await html('/feed.xml'), /Wed, 02 Dec 2026 04:44:12 GMT/);
        await html('/agy');
        await html('/agy/feed.xml');
        const script = home.match(/src="(\/js\/app\.js\?v=[0-9a-f]{16})"/)[1];
        assert.equal(script.split('=')[1], createHash('sha256').update(fs.readFileSync(path.join(root, 'public/js/app.js'))).digest('hex').slice(0, 16));

        const oldFd = fs.openSync(file('ledger.json'), 'r');
        let collect;
        try {
          collect = ingest('--no-ai');
          await until(async () => (await status()).scheduled_reset?.text === post.text);
          assert.equal(codexRequests, 2, 'HTTP 503 is retried once');
          assert.ok(agyStatus, 'Codex publishes while AGY is still awaiting its response');
          assert.deepEqual(JSON.parse(fs.readFileSync(oldFd, 'utf8')), codexSeed, 'open readers retain the entire previous snapshot');
          assert.notEqual(fs.fstatSync(oldFd).ino, fs.statSync(file('ledger.json')).ino);
        } finally {
          fs.closeSync(oldFd);
          agyStatus?.();
        }
        const agyFailure = await collect;
        assert.equal(agyFailure.status, 1);
        assert.match(agyFailure.output, /agy: incomplete AGY history/);
        assert.deepEqual(read('agy-ledger.json'), existingAgy);
        const scheduled = await status();
        assert.notEqual(initial.content_version, scheduled.content_version);
        const checks = await health();
        assert.equal(checks.agy.consecutive_failures, 1);
        assert.equal(checks.agy.last_success_at, null);
        assert.ok(Date.parse(checks.codex.last_success_at));

        codexMode = 'timeout';
        agyMode = 'good';
        const timedOut = await ingest('--no-ai');
        assert.equal(timedOut.status, 1);
        assert.equal(codexRequests, 4, 'timed-out Codex request is retried once');
        assert.match(timedOut.output, /codex: Codex timeline fetch failed: timeout/);
        const recovery = await health();
        assert.equal(recovery.agy.consecutive_failures, 0);
        assert.equal(recovery.agy.last_error, null);
        assert.ok(Date.parse(recovery.agy.last_success_at));
        assert.equal(recovery.codex.last_success_at, checks.codex.last_success_at);
        assert.equal(recovery.codex.consecutive_failures, 1);
        assert.equal((await status('agy')).latest_reset.id, newAgy.id);

        codexMode = 'good';
        post.confirmed = true;
        post.observed_at = confirmedAt;
        assert.equal((await ingest('--no-ai', '--only', 'codex')).status, 0);
        assert.equal((await health()).codex.consecutive_failures, 0);
        const original = await status();
        assert.equal(original.latest_reset.id, scheduled.scheduled_reset.id);
        assert.equal(original.stats.last_reset_at, confirmedAt);
        assert.equal(original.latest_reset.text_zh, null);
        assert.notEqual(original.content_version, scheduled.content_version);
        assert.equal(original.scheduled_reset, null);
        assert.match(await html('/'), /A new reset is planned/);

        const translate = ingest('--ai-only', '--only', 'codex');
        await until(() => modelReply);
        assert.equal((await status()).content_version, original.content_version);
        modelReply();
        modelReply = null;
        assert.equal((await translate).status, 0);
        const translated = await status();
        assert.equal(translated.latest_reset.id, original.latest_reset.id);
        assert.equal(translated.latest_reset.text_zh, '已翻译 ' + post.text);
        assert.notEqual(translated.content_version, original.content_version);
        assert.match(await html('/'), new RegExp(`data-status="${translated.content_version}"`));
        await checkPolling(original, translated, base, script);
        const counter = {content_version: translated.content_version, epoch: translated.latest_reset.id, count: 0, writable: true};
        await checkPolling({...counter, mode: 'thanks'}, {...counter, mode: 'beg'}, base, script, true);

        const pending = read('ledger.json');
        delete pending.events.find(row => row.id === translated.latest_reset.id).quote_zh;
        writeJson('ledger.json', pending);
        const slowAi = ingest('--ai-only', '--only', 'codex');
        await until(() => modelReply);
        const replyToOldText = modelReply;
        post.text = 'The original post was edited.';
        assert.equal((await ingest('--no-ai', '--only', 'codex')).status, 0);
        const edited = await status();
        assert.equal(edited.latest_reset.text, post.text);
        assert.equal(edited.latest_reset.text_zh, null);
        assert.notEqual(edited.content_version, translated.content_version);
        modelReply = null;
        replyToOldText();
        assert.equal((await slowAi).status, 0);
        assert.equal((await status()).latest_reset.text_zh, null, 'stale model reply never overwrites the edited row');

        const stable = await status();
        const modified = read('ledger.json').content_modified_at;
        assert.ok(Number.isFinite(Date.parse(modified)));
        assert.equal((await ingest('--no-ai', '--only', 'codex', '--force-touch')).status, 0);
        assert.equal((await status()).content_version, stable.content_version, 'heartbeat leaves the content signature stable');
        const good = read('ledger.json');
        assert.equal(good.content_modified_at, modified, 'heartbeat preserves last material edit');
        const fixtureDate = '2030-01-12';
        const map = () => html('/sitemap.xml');
        const beforeMap = await map();
        writeJson('ledger.json', {...good, content_modified_at: fixtureDate + 'T01:00:00Z'});
        const afterMap = await map();
        assert.notEqual(beforeMap, afterMap);
        const aggregatePages = ['/status', '/guide/codex-reset-probability'];
        function checkModified(xml, date, trackerPages) {
          const expected = [...trackerPages, ...aggregatePages].flatMap(route => [route, '/en' + route]);
          assert.equal(xml.split('<lastmod>' + date + '</lastmod>').length - 1, expected.length);
          for (const slug of expected) {
            assert.ok(xml.includes('<loc>' + base + slug + '</loc><lastmod>' + date), slug);
          }
        }
        checkModified(afterMap, fixtureDate, ['/', '/timeline', '/time-zones']);
        const beijingMonth = at => {
          const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'})
            .formatToParts(new Date(at));
          const y = parts.find(part => part.type === 'year')?.value, m = parts.find(part => part.type === 'month')?.value;
          return y && m ? `${y}-${m}` : null;
        };
        const fixtureMonths = [...new Set(good.events.map(event => beijingMonth(event.at)).filter(Boolean))];
        const {topics: topicIds} = require('../seo/topics');
        const routes = ['/', '/agy', '/claude',
          ...topicIds.map(id => '/' + id),
          ...fixtureMonths.map(month => '/archive/' + month)]
          .flatMap(route => [route, '/en' + route]);
        const entries = [...afterMap.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod><\/url>/g)];
        assert.deepEqual(entries.map(entry => entry[1]).sort(), routes.map(route => base + route).sort());
        for (const [, , date] of entries) assert.equal(new Date(date).toISOString().slice(0, 10), date);
        fs.unlinkSync(file('ledger.json'));
        for (const broken of [null, '{', '{"content_modified_at":"2030-02-31"}']) {
          if (broken !== null) fs.writeFileSync(file('ledger.json'), broken);
          for (const route of ['/sitemap.xml', '/sitemap-main.xml']) assert.equal(await html(route), afterMap);
        }
        writeJson('ledger.json', {...good, content_modified_at: fixtureDate + 'T01:00:00Z'});
        for (const id of ['agy', 'claude']) {
          const filename = id + '-ledger.json';
          const original = read(filename);
          writeJson(filename, {...original, content_modified_at:'2031-02-13T01:00:00Z'});
          const updatedMap = await map();
          const guide = id === 'agy' ? '/guide/agy-gemini-reset' : '/guide/claude-code-reset';
          checkModified(updatedMap, '2031-02-13', ['/' + id, guide]);
          writeJson(filename, original);
        }
        const output = fs.mkdtempSync(path.join(tmp, 'sitemaps-'));
        const refresh = path.join(root, 'deploy/refresh-sitemap.sh');
        await require('node:util').promisify(execFile)('bash', [refresh, new URL(base).port, output]);
        const staticXml = fs.readFileSync(path.join(output, 'sitemap.xml'), 'utf8');
        assert.equal(staticXml, afterMap.replaceAll(base, 'https://codex-reset.opentunnel.asia'));
        assert.equal(staticXml, fs.readFileSync(path.join(output, 'sitemap-main.xml'), 'utf8'));
        for (const broken of ['{"events":', '{"events":[null]}']) {
          fs.writeFileSync(file('ledger.json'), broken);
          assert.equal((await status()).content_version, stable.content_version);
          await html('/');
        }
        writeJson('ledger.json', good);
        assert.ok(fs.statSync(file('.write.lock')).isFile());
        assert.ok(fs.readdirSync(dataDir).every(name => !name.endsWith('.tmp')));
      }, {DATA_DIR: dataDir});
    } finally {
      for (const child of running) child.kill();
    }
    console.log('PASS: runtime seeding, atomic snapshots, isolated fetches, retries, health, fixed r063 and live translation refresh');
  } finally {
    fixture.close();
    fixture.closeAllConnections();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
