#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {withServer} = require('./check-server');
const {buildMeta} = require('./ingest');

const root = path.resolve(__dirname, '..');
const day = 86_400_000;
const announcedAt = '2025-12-05T09:00:00.000Z';
const observedAt = '2025-12-06T09:00:00.000Z';
const effectiveAt = '2025-12-06T10:00:00.000Z';
const correctedAt = '2025-12-06T07:00:00.000Z';
const olderAt = '2025-12-01T08:30:00.000Z';
const codexPost = {type: 'reset', source: 'live', confirmed: false, announced_at: announcedAt, effective_at: effectiveAt,
  url: 'https://x.com/thsottiaux/status/700', text: 'Quota reset notice.'};
const row = (id, at, attrs = {}) => ({id, at, date: at.slice(0, 10), announced_at: at, state: 'confirmed', kind: 'reset',
  quote: 'Reset notice ' + id, source_url: 'https://x.com/thsottiaux/status/' + Number(id.slice(1)), ...attrs});

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-ingest-'));
  const file = name => path.join(tmp, name + '.json');
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  const write = (name, ledger) => fs.writeFileSync(file(name), JSON.stringify(ledger));
  const saveCodex = events => write('ledger', {schema: 1, timezone: 'UTC', updated_at: announcedAt, events});
  const agyHistory = Array.from({length: 19}, (_, i) => ({id: String(1000 + i), text: 'AGY reset ' + i, sources: [],
    announced_at: new Date(Date.parse(announcedAt) - i * day).toISOString(),
    source: {author: '_mohansolo', url: 'https://x.com/_mohansolo/status/' + (1000 + i)}}));
  const resetRoutes = ['/api/v1/status', '/api/v1/resets'];
  let codexPosts = [codexPost], agyResets = agyHistory, modelBatches = [], answerModel;
  const fixture = http.createServer(async (req, res) => {
    const json = value => res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(value));
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/claude') return json({providers:{claude:{account:'ClaudeDevs', events:[
      {id:'123', kind:'reset', verification:'curated', date:'2026-01-01T00:00:00Z', note:'Reset.', scope:'all', url:'https://x.com/ClaudeDevs/status/123'},
    ]}}});
    if (pathname === '/codex') return json({events: [...codexPosts, ...Array(19).fill({source: 'observed'})]});
    if (pathname === resetRoutes[0]) return json({data: {scheduled_reset: null, active_watch: null, stats: {total: agyResets.length}}});
    if (pathname === resetRoutes[1]) return json({data: agyResets, pagination: {has_more: false}});
    if (pathname === '/model') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const {items} = JSON.parse(JSON.parse(body).messages.find(m => m.role === 'user').content);
      modelBatches.push(items.map(item => item.id));
      if (modelBatches.length === 1) {
        answerModel({ok: () => {
          const result = items.map(({id, text}) => ({id, text_zh: '译文 ' + text, text_en: null, mentioned_times: []}));
          json({choices: [{message: {content: JSON.stringify({items: result})}}]});
        }});
      } else {
        answerModel({fail: () => res.writeHead(400).end()});
      }
      return;
    }
    res.writeHead(404).end();
  });

  const running = new Set();
  try {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const upstream = 'http://127.0.0.1:' + fixture.address().port;
    const mock = path.join(tmp, 'openrouter.cjs');
    fs.writeFileSync(mock, `const fetchLocal = global.fetch, timeout = AbortSignal.timeout;
const budget = new AbortController();
let requests = 0;
AbortSignal.timeout = ms => process.env.FIXTURE_BUDGET && ms === 600_000 ? budget.signal : timeout(ms);
global.fetch = (url, options) => {
  if (url !== 'https://openrouter.ai/api/v1/chat/completions') return fetchLocal(url, options);
  if (++requests === 2 && process.env.FIXTURE_BUDGET) setTimeout(() => budget.abort(), 250).unref();
  return fetchLocal(${JSON.stringify(upstream + '/model')}, options);
};`);
    function ingest(args, env = {}) {
      return new Promise(resolve => {
        const child = execFile(process.execPath, ['--require', mock, 'tools/ingest.js',
          '--timeline-url', upstream + '/codex', '--agy-base-url', upstream, ...args], {
          cwd: root, timeout: 8_000, env: {...process.env, DATA_DIR: tmp, INGEST_CLAUDE_URL: upstream + '/claude', OPENROUTER_API_KEY: 'fixture-only',
            OPENROUTER_FALLBACK_MODELS: '', ...env},
        }, (error, stdout, stderr) => {
          running.delete(child);
          resolve({status: error ? error.code || error.signal : 0, output: stdout + stderr});
        });
        running.add(child);
      });
    }
    async function collect(tracker, ...flags) {
      const result = await ingest(['--apply', '--no-ai', '--only', tracker, ...flags]);
      assert.equal(result.status, 0, result.output);
    }

    write('claude-ledger', {resets:[]});
    saveCodex([row('r001', olderAt)]);
    write('agy-ledger', {schema: 1, updated_at: null, resets: [], scheduled_reset: null, active_watch: null});
    await collect('agy');
    await withServer(async base => {
      const get = async route => {
        const res = await fetch(base + route);
        assert.equal(res.status, 200, route);
        return res;
      };
      const json = async route => (await get(route)).json();
      const agyStatus = () => json('/api/v1/status?tracker=agy');
      const compareAgy = (await agyStatus()).data;
      assert.equal(compareAgy.latest_reset.announced_at, agyHistory[0].announced_at);

      const original = read('ledger');
      const preview = await ingest(['--only', 'codex', '--no-ai']);
      assert.equal(preview.status, 0, preview.output);
      assert.deepEqual(read('ledger'), original);
      await collect('codex');
      const pending = read('ledger');
      assert.deepEqual(pending.events[0], original.events[0]);
      assert.equal(pending.events.at(-1).state, 'announced');
      assert.equal(pending.events.at(-1).first_collected_at, pending.updated_at);
      assert.equal(pending.events.at(-1).first_confirmed_at, undefined);
      assert.equal(new Date(pending.updated_at).toISOString(), pending.updated_at);
      codexPost.confirmed = true;
      codexPost.observed_at = observedAt;
      delete codexPost.effective_at;
      await collect('codex');

      async function assertCodex(at, calendarDate, gap) {
        const {data: status} = await json('/api/v1/status');
        const {data: resets} = await json('/api/v1/resets');
        const timeline = await json('/api/timeline');
        const reset = timeline.events.find(event => event.id === status.latest_reset.id);
        assert.equal(reset.at, at);
        assert.equal(reset.date, calendarDate);
        assert.equal(timeline.last_reset_at, at);
        assert.equal(status.stats.last_reset_at, at);
        assert.equal(status.latest_reset.reset_at, at);
        assert.equal(resets[0].reset_at, at);
        assert.equal(status.stats.avg_interval_days, gap);
        const html = await (await get('/en/')).text();
        assert.ok(html.includes(`<p class="hero-sub"><time datetime="${at}"`));
        assert.ok(html.includes(`data-reset-at="${at}"`));
        assert.ok(html.includes(`<dt>Avg interval</dt><dd>${gap === null ? '—' : gap + ' days'}</dd>`));
        const date = new Intl.DateTimeFormat('en', {timeZone: 'UTC', dateStyle: 'long'}).format(Date.parse(calendarDate));
        assert.ok(html.includes(`<span class="d r" title="${date} · 1 reset"`));
      }

      const legacy = read('ledger');
      assert.equal(legacy.events.at(-1).first_collected_at, pending.updated_at);
      assert.equal(legacy.events.at(-1).first_confirmed_at, legacy.updated_at);
      assert.deepEqual(legacy.events[0], original.events[0]);
      await collect('codex', '--force-touch');
      assert.deepEqual(read('ledger').events, legacy.events, 'heartbeats leave first collection times intact');
      const publicRow = (await json('/api/timeline')).events.at(-1);
      assert.equal(publicRow.first_collected_at, pending.updated_at);
      assert.equal(publicRow.first_confirmed_at, legacy.updated_at);
      assert.equal(legacy.events.at(-1).effective_at, null);
      assert.equal(legacy.events.at(-1).at, observedAt);
      assert.equal(legacy.events.at(-1).date, '2025-12-06');
      await assertCodex(observedAt, '2025-12-06', 5);
      const confirmationUrl = 'https://x.com/thsottiaux/status/701';
      Object.assign(legacy.events.at(-1), {effective_at: effectiveAt, source_url: confirmationUrl, quote_source_url: codexPost.url});
      write('ledger', legacy);
      await assertCodex(effectiveAt, '2025-12-06', 5.1);

      Object.assign(codexPost, {confirmed: false, effective_at: '2025-12-06T05:00:00.000Z', text: 'Updated reset notice.'});
      await collect('codex');
      assert.deepEqual(read('ledger').events.at(-1), {...legacy.events.at(-1), quote: codexPost.text});
      assert.equal(read('meta').coverage.last_event, effectiveAt);
      assert.equal((await json('/api/v1/status')).data.latest_reset.text, codexPost.text);
      await assertCodex(effectiveAt, '2025-12-06', 5.1);

      codexPost.confirmed = true;
      codexPost.effective_at = correctedAt;
      delete codexPost.observed_at;
      await collect('codex');
      const corrected = read('ledger').events.at(-1);
      assert.equal(corrected.observed_at, observedAt);
      assert.equal(corrected.at, correctedAt);
      assert.equal(corrected.date, '2025-12-05');
      assert.equal(corrected.source_url, confirmationUrl, 'correction through the quote preserves the confirmation source');
      assert.equal(read('meta').coverage.last_event, correctedAt);
      await assertCodex(correctedAt, '2025-12-05', 4.9);

      codexPost.effective_at = '2025-12-01T09:00:00.000Z';
      await collect('codex');
      await assertCodex(olderAt, '2025-12-01', null);
      const nearDuplicate = await json('/api/timeline');
      assert.equal(nearDuplicate.events.find(event => event.id === corrected.id).at, codexPost.effective_at);
      assert.equal(nearDuplicate.stats.reset, 2, 'legacy timeline preserves individual events');
      assert.deepEqual((await agyStatus()).data, compareAgy);

      const agyBefore = read('agy-ledger');
      Object.assign(agyBefore.resets[0], {text_zh: '原有译文', text_en: null, mentioned_times: []});
      write('agy-ledger', agyBefore);
      const healthy = (await json('/__health')).ingest.agy;
      agyResets = agyHistory.slice(1);
      const rejected = await ingest(['--apply', '--no-ai', '--only', 'agy']);
      assert.equal(rejected.status, 1, rejected.output);
      assert.match(rejected.output, /AGY history regression.*19 local, 18 upstream/);
      assert.deepEqual(read('agy-ledger'), agyBefore, 'the complete ledger and translations survive a regressed upstream');
      const unhealthy = (await json('/__health')).ingest.agy;
      assert.equal(unhealthy.last_success_at, healthy.last_success_at);
      assert.equal(unhealthy.consecutive_failures, 1);
      assert.match(unhealthy.last_error, /retained local history and translations/);
      await collect('agy', '--allow-agy-shrink');
      assert.equal(read('agy-ledger').resets.length, 18);
      assert.deepEqual(read('agy-ledger').withdrawn_reset_ids, [agyHistory[0].id]);
      assert.equal((await json('/__health')).ingest.agy.consecutive_failures, 0);
      await collect('agy');
      assert.deepEqual(read('agy-ledger').withdrawn_reset_ids, [agyHistory[0].id]);
      agyResets = agyHistory;
      await collect('agy');
      assert.deepEqual(read('agy-ledger').withdrawn_reset_ids, []);

      async function assertInvalidCollection(tracker, other, ledgerFiles) {
        const healthFile = 'ingest-' + tracker;
        const previousHealth = read(healthFile);
        const otherHealth = read('ingest-' + other);
        const bytes = names => names.map(name => fs.readFileSync(file(name)));
        const original = bytes(ledgerFiles);
        const preflight = await ingest(['--no-ai', '--force-touch']);
        assert.equal(preflight.status, 1, preflight.output);
        assert.match(preflight.output, new RegExp(`${tracker}: invalid ledger schema`));
        assert.match(preflight.output, new RegExp(`"tracker": "${other}"`));
        assert.deepEqual(bytes(ledgerFiles), original);
        assert.deepEqual(read(healthFile), previousHealth);
        assert.deepEqual(read('ingest-' + other), otherHealth);

        const applied = await ingest(['--apply', '--no-ai', '--force-touch']);
        assert.equal(applied.status, 1, applied.output);
        assert.match(applied.output, new RegExp(`${tracker}: invalid ledger schema`));
        assert.deepEqual(bytes(ledgerFiles), original);
        const health = (await json('/__health')).ingest;
        assert.equal(health[tracker].last_success_at, previousHealth.last_success_at);
        assert.equal(health[tracker].consecutive_failures, previousHealth.consecutive_failures + 1);
        assert.match(health[tracker].last_error, /invalid ledger schema/);
        assert.equal(health[other].last_error, null);
        assert.ok(health[other].last_success_at > otherHealth.last_success_at);
      }

      agyResets = [...agyHistory, {...agyHistory[0], id: '2000', trigger: 'invalid-trigger',
        source: {...agyHistory[0].source, url: 'https://x.com/_mohansolo/status/2000'}}];
      await assertInvalidCollection('agy', 'codex', ['agy-ledger']);
      assert.equal((await agyStatus()).data.stats.total, agyHistory.length);
      agyResets = agyHistory;

      const validCodex = read('ledger');
      // Codex normalizes upstream type/confirmed into kind/state; test corrupt canonical ledger rows.
      for (const field of ['state', 'kind']) {
        write('ledger', {...validCodex, events: validCodex.events.map((event, i) =>
          i === 0 ? {...event, [field]: 'invalid'} : event)});
        await assertInvalidCollection('codex', 'agy', ['ledger', 'meta']);
        write('ledger', validCodex);
        await collect('codex');
      }

      for (const forecast of ['2025-12-06T14:00:00.000Z', correctedAt]) {
        const landed = {...codexPost, url: 'https://x.com/thsottiaux/status/702', text: 'Reset is live.',
          confirmed: true, effective_at: forecast === correctedAt ? null : effectiveAt,
          observed_at: forecast === correctedAt ? effectiveAt : observedAt};
        const notice = {...codexPost, url: 'https://x.com/thsottiaux/status/703', confirmed: false,
          text: 'We expect the global quota reset to arrive later today.', effective_at: forecast};
        for (const batch of [[landed, notice], [notice, landed]]) {
          saveCodex([row('r001', olderAt)]);
          codexPosts = batch;
          await collect('codex');
          const ledger = read('ledger');
          assert.equal(ledger.events.length, 2);
          const reset = ledger.events.at(-1);
          assert.equal(reset.state, 'confirmed');
          assert.equal(reset.first_collected_at, ledger.updated_at);
          assert.equal(reset.first_confirmed_at, ledger.updated_at);
          assert.equal(reset.effective_at, landed.effective_at);
          assert.equal(reset.observed_at, landed.observed_at);
          assert.equal(reset.at, effectiveAt);
          assert.equal(reset.date, '2025-12-06');
          assert.equal(reset.source_url, landed.url);
          assert.equal(buildMeta({}, ledger).coverage.last_event, effectiveAt);
          assert.equal(read('meta').coverage.last_event, effectiveAt);
          await assertCodex(effectiveAt, '2025-12-06', 5.1);
          assert.equal((await json('/api/timeline')).events.at(-1).source_url, landed.url);
          assert.equal((await json('/api/v1/status')).data.latest_reset.url, landed.url);
          assert.equal((await json('/api/v1/resets')).data[0].url, landed.url);
        }
      }

      const previewAt = '2026-12-06T01:00:00.000Z';
      const confirmedAt = '2026-12-06T09:00:00.000Z';
      const notice = {...codexPost, url: 'https://x.com/thsottiaux/status/704', confirmed: false,
        announced_at: '2026-12-05T23:00:00.000Z', effective_at: previewAt, text: 'Reset later today.'};
      const landed = {type: 'reset', source: 'live', url: 'https://x.com/thsottiaux/status/705',
        confirmed: true, observed_at: confirmedAt, text: 'Reset is live.'};
      for (const state of ['announced', 'preview']) {
        for (const batch of [[notice, landed], [landed, notice]]) {
          saveCodex([row('r002', previewAt, {state, effective_at: previewAt, date: '2026-12-05',
            announced_at: notice.announced_at, source_url: notice.url, quote: notice.text})]);
          codexPosts = batch;
          await collect('codex');
          const ledger = read('ledger');
          assert.equal(ledger.events.length, 1);
          const [reset] = ledger.events;
          assert.equal(reset.id, 'r002');
          assert.equal(reset.state, 'confirmed');
          assert.equal(reset.first_collected_at, undefined, 'old announcements have no known collection time');
          assert.equal(reset.first_confirmed_at, ledger.updated_at);
          assert.equal(reset.effective_at, null);
          assert.equal(reset.observed_at, confirmedAt);
          assert.equal(reset.at, confirmedAt);
          assert.equal(reset.date, '2026-12-06');
          assert.equal(reset.source_url, landed.url);
          assert.equal(buildMeta({}, ledger).coverage.last_event, confirmedAt);
          assert.equal(read('meta').coverage.last_event, confirmedAt);
          await assertCodex(confirmedAt, '2026-12-06', null);
          assert.ok((await (await get('/')).text()).includes(`<p class="hero-sub"><time datetime="${confirmedAt}"`));
          assert.equal((await json('/api/timeline')).events[0].source_url, landed.url);
          assert.equal((await json('/api/v1/status')).data.latest_reset.url, landed.url);
        }
      }

      for (const budget of [false, true]) {
        const backlog = Array.from({length: 11}, (_, i) => row('r' + String(i + 1).padStart(3, '0'),
          new Date(Date.parse(olderAt) + i * day).toISOString()));
        Object.assign(backlog[0], {first_collected_at: announcedAt, first_confirmed_at: observedAt});
        saveCodex(backlog);
        modelBatches = [];
        const waitModel = () => new Promise(resolve => { answerModel = resolve; });
        let response = waitModel();
        const args = ['--apply', '--ai-only', '--only', 'codex'];
        const translating = ingest(args, budget ? {FIXTURE_BUDGET: '1'} : {});
        const nextModel = () => Promise.race([response, translating.then(result => assert.fail(result.output))]);
        const first = await nextModel();
        assert.equal(modelBatches[0].length, 10);
        codexPosts = [{...codexPost, url: 'https://x.com/thsottiaux/status/701', text: 'New concurrent announcement.',
          announced_at: '2025-12-15T09:00:00.000Z', observed_at: null, effective_at: null}];
        await collect('codex');
        response = waitModel();
        first.ok();
        const second = await nextModel();
        assert.deepEqual(modelBatches[1], ['r011']);
        const during = read('ledger').events;
        assert.equal(during.filter(event => event.quote_zh).length, 10, 'batch one is on disk before batch two returns');
        assert.equal(during[0].first_collected_at, announcedAt);
        assert.equal(during[0].first_confirmed_at, observedAt);
        assert.ok(during.at(-1).first_collected_at);
        assert.equal(during.at(-1).quote, 'New concurrent announcement.');
        if (!budget) second.fail();
        const unfinished = await translating;
        assert.equal(unfinished.status, 1, unfinished.output);
        assert.match(unfinished.output, budget ? /translation time budget exhausted/ : /HTTP 400/);
        assert.deepEqual(read('ledger').events, during);
      }
    }, {DATA_DIR: tmp});
    console.log('PASS: Codex confirmed time and source, shared ledger validation and collection health, durable translation batches and bounded retries');
  } finally {
    for (const child of running) child.kill();
    fixture.close();
    fixture.closeAllConnections();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
