#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const ingest = require('./ingest');
const trackers = require('../lib/trackers');
const pleas = require('../lib/pleas');
const root = path.resolve(__dirname, '..');

function filesIn(relative) {
  const absolute = path.join(root, relative);
  if (!fs.statSync(absolute).isDirectory()) return [absolute];
  return fs.readdirSync(absolute).flatMap(name => filesIn(path.join(relative, name)));
}

function noThirdPartyRuntime() {
  const forbidden = /codex-reset\.com|node:https|fetch\s*\(\s*['"`](?:https?:)?\/\/|https?\.(?:get|request)\(/i;
  for (const file of ['server.js', 'lib', 'seo', 'data', 'public/js'].flatMap(filesIn)) {
    if (!/\.(?:js|json)$/.test(file)) continue;
    let source = fs.readFileSync(file, 'utf8');
    // Editorial credit only. Rendering still reads the local ledger, with no external requests.
    if (file === path.join(root, 'seo/topics.js')) {
      assert.doesNotMatch(source, /\b(?:fetch|request)\s*\(|\bhttps?\.(?:get|request)\s*\(/i, file);
      source = source.replace("const observationSite = 'codex-reset.com';", '');
    }
    assert.doesNotMatch(source, forbidden, file);
  }
}

function checkCodexIngest() {
  const normalized = ingest.normalizeTimelineEvents({
    events: [
      { type: 'credits', source: 'observed', url: null, confirmed: true, announced_at: '2026-11-26T06:01:43.000Z', summary: 'Landed on our monitoring accounts.' },
      { type: 'reset', source: 'live', preview: true, url: 'https://x.com/thsottiaux/status/1', confirmed: false, announced_at: '2026-12-01T00:00:00.000Z', summary: 'preview' },
      { type: 'reset', source: 'live', url: 'https://twitter.com/thsottiaux/status/2127647342405054646?s=20', confirmed: false, announced_at: '2026-12-01T06:13:50.000Z', summary: 'Global reset tomorrow around 4pm PST.' },
      { type: 'credits', source: 'live', url: 'https://x.com/thsottiaux/status/2125784147889393806', confirmed: true, banked_grant: true, announced_at: '2026-11-26T02:50:10.000Z', text: 'Billing fix apology: adding one banked reset. https://t.co/abc' },
      { type: 'credits', source: 'live', url: 'https://x.com/thsottiaux/status/2125853628250599730', confirmed: true, banked_grant: true, announced_at: '2026-11-26T07:26:16.000Z', text: 'Banked reset is online' },
    ],
  });
  assert.equal(normalized.length, 3, 'observed and preview rows are filtered out');
  assert.equal(normalized[0].source_url, 'https://x.com/thsottiaux/status/2127647342405054646');
  assert.equal(normalized[0].state, 'announced');
  assert.equal(normalized[1].kind, 'banked');
  assert.ok(!normalized[1].quote.includes('t.co'), 't.co links are stripped from quotes');

  const baseLedger = {
    schema: 1,
    updated_at: '2026-11-20T00:00:00.000Z',
    timezone: 'UTC',
    events: [
      { id: 'r001', kind: 'reset', date: '2026-11-01', at: '2026-11-01T00:00:00.000Z', announced_at: '2026-11-01T00:00:00.000Z', effective_at: null, state: 'confirmed', quote: 'old', source_url: 'https://x.com/thsottiaux/status/100', evidence: 'public' },
    ],
  };
  const step1 = ingest.plan(baseLedger, normalized, { now: Date.parse('2026-12-01T08:00:00.000Z'), heartbeatHours: 48 });
  assert.equal(step1.additions.length, 2, 'two Nov 26 banked posts collapse into one row plus Dec 1 reset');
  const nov26 = step1.additions.find((row) => row.kind === 'banked');
  assert.equal(nov26.announced_at, '2026-11-26T02:50:10.000Z');
  assert.equal(nov26.at, '2026-11-26T07:26:16.000Z');
  assert.equal(nov26.source_url, 'https://x.com/thsottiaux/status/2125853628250599730');
  assert.equal(nov26.quote_source_url, 'https://x.com/thsottiaux/status/2125784147889393806');
  assert.ok(nov26.quote.includes('Billing fix apology'));
  assert.deepEqual(ingest.plan({events:step1.events}, normalized).events, step1.events);
  assert.equal(step1.needsHeartbeat, true);

  const ledgerWithPending = { ...baseLedger, updated_at: '2026-12-01T08:00:00.000Z', events: step1.events };
  const sameIdConfirmed = ingest.plan(
    ledgerWithPending,
    [{ kind: 'reset', at: '2026-12-02T00:00:00.000Z', announced_at: '2026-12-01T06:13:50.000Z', effective_at: '2026-12-02T00:00:00.000Z', state: 'confirmed', quote: 'Global reset tomorrow around 4pm PST.', source_url: 'https://x.com/thsottiaux/status/2127647342405054646', evidence: 'public', date: '2026-12-01' }],
    { now: Date.parse('2026-12-02T01:00:00.000Z'), heartbeatHours: 48 },
  );
  assert.equal(sameIdConfirmed.additions.length, 0);
  assert.equal(sameIdConfirmed.upgraded.length, 1, 'same-status confirmed promotes announced to confirmed');
  assert.equal(sameIdConfirmed.needsHeartbeat, false, 'within 48h heartbeat is not triggered');

  const followUpConfirmed = ingest.plan(
    {...ledgerWithPending, events: ledgerWithPending.events.map(row => row.state === 'announced'
      ? {...row, at: '2026-12-02T00:00:00.000Z', effective_at: '2026-12-02T00:00:00.000Z'} : row)},
    [{ kind: 'reset', at: '2026-12-02T22:13:50.000Z', announced_at: '2026-12-02T22:13:50.000Z', effective_at: null, state: 'confirmed', quote: 'Reset is live.', source_url: 'https://x.com/thsottiaux/status/2128000000000000000', evidence: 'public', date: '2026-12-02' }],
    { now: Date.parse('2026-12-03T10:00:00.000Z'), heartbeatHours: 48 },
  );
  assert.equal(followUpConfirmed.additions.length, 0);
  assert.equal(followUpConfirmed.upgraded.length, 1, 'follow-up tweet 40h later promotes announced reset');
  const promoted = followUpConfirmed.events.find((row) => row.id === 'r002');
  assert.equal(promoted.state, 'confirmed');
  assert.equal(promoted.announced_at, '2026-12-01T06:13:50.000Z');
  assert.equal(promoted.effective_at, null);
  assert.equal(promoted.at, '2026-12-02T22:13:50.000Z');
  assert.equal(followUpConfirmed.needsHeartbeat, true, 'after 48h heartbeat is triggered');

  const syncedMeta = ingest.buildMeta({}, { updated_at: '2026-12-03T10:00:00.000Z', events: followUpConfirmed.events });
  assert.equal(syncedMeta.coverage.resets, 2);
  assert.equal(syncedMeta.coverage.banked, 1);
  assert.ok(!/codex-reset\.com|status\.openai\.com|上游数据/.test(JSON.stringify(syncedMeta)));

  const source = 'https://x.com/thsottiaux/status/303';
  const original = 'https://x.com/thsottiaux/status/302';
  const stored = {...promoted, source_url: source, quote_source_url: original, quote: 'Reset details'};
  const observed_at = '2026-12-02T08:15:00.000Z';
  const effective_at = '2026-12-02T07:45:00.000Z';
  for (const source_url of [source, original]) {
    const correction = {...stored, source_url, observed_at, effective_at, at: effective_at};
    const corrected = ingest.plan({events: [stored]}, [correction]);
    assert.equal(corrected.touched.length, 1, source_url);
    assert.deepEqual(corrected.events, [{...stored, observed_at, effective_at, at: effective_at, date: '2026-12-01'}]);
    assert.equal(ingest.plan({events: corrected.events}, [correction]).touched.length, 0);
  }
  const legacy = [{...stored, at: '2026-12-04T10:00:00.000Z', effective_at},
    {...promoted, at: '2026-12-03T10:00:00.000Z', observed_at: '2026-12-05T10:00:00.000Z'}];
  assert.deepEqual(ingest.buildMeta({}, {events: legacy}).coverage, {
    first_event: effective_at, last_event: legacy[1].observed_at, resets: 2, banked: 0,
  });

  assert.equal(ingest.classifyXPost({text: 'Global reset tomorrow'}).state, 'announced');
  assert.equal(ingest.normalizeXPosts([{text:'We have reset limits', at:'2026-12-01T06:00:00Z',
    url:'https://x.com/thsottiaux/status/99'}])[0].state, 'confirmed');
}

const now = Date.parse('2026-12-04T12:00:00Z');
const day = 86_400_000;
const fixtureRow = (id, at, author = '_mohansolo') => ({
  id, announced_at: at, source: {author, url: `https://x.com/${author}/status/${id}`},
  text: 'Reset!', sources: [], models: ['gemini'], plans: ['all'],
});
const rows = [
  fixtureRow('100', '2026-11-27T18:00:00Z'),
  fixtureRow('101', '2026-11-30T18:00:00Z'),
  {...fixtureRow('102', '2026-12-04T06:00:00Z', 'other'), trigger: 'celebration'},
];
rows[2].sources = [
  {...rows[2].source, role: 'primary'},
  {...rows[1].source, role: 'echo', posted_at: rows[1].announced_at},
];
const schedule = {scheduled_reset: {text: 'Soon', source: rows[0].source}, active_watch: {strength: 'strong'}};

const anchor = '2026-12-02T04:46:02.000Z';
const mention = {raw:'01:34 UTC', label_zh:'协调世界时 01:34', label_en:'01:34 UTC',
  iso:'2026-12-02T01:34:00.000Z', end_iso:null, precision:'minute'};

async function checkAiEnrichment() {
  assert.equal(ingest.formatPtAnchor(anchor), 'Tue, 2026-12-01 20:46 PST');
  assert.match(ingest.formatPtAnchor('2026-07-01T07:00:00Z'), /2026-07-01 00:00 PDT/);
  const json = '{"items":[{"text":"braces } and [ in a string"}]}';
  for (const wrapped of [json, '```json\n' + json + '\n```', '<think>[ignore]</think> Here: ' + json + ' Done.']) {
    assert.deepEqual(ingest.extractJson(wrapped), JSON.parse(json));
  }
  assert.deepEqual(ingest.extractJson('Result: [{"x":1}] end.'), [{x:1}]);
  assert.throws(() => ingest.extractJson('No JSON was returned.'));

  const hour = {raw:'next hour', label_en:'next hour', label_zh:'未来一小时', iso:anchor,
    end_iso:'2026-12-02T05:46:02.000Z', precision:'hour'};
  const date = {raw:'until Jan 1', label_en:'until Jan 1', label_zh:'截至一月一日',
    iso:'2027-01-01T08:00:00.000Z', end_iso:null, precision:'day'};
  const input = {text:'Reset at 01:34 UTC, rollout in the next hour', note:'until Jan 1 (PST)', anchor_iso:anchor};
  const valid = ingest.validateMentionedTimes([mention, hour, date, mention], input);
  const normalized = (m, field) => ({...m, field, span_zh:null, span_en:null});
  assert.deepEqual(valid, [normalized(mention, 'text'), normalized(hour, 'text'), normalized(date, 'note')]);
  const localized = {...input, text_zh:'世界时凌晨一点三十四分重置。', note_zh:'一月一日为止。'};
  const marked = ingest.validateMentionedTimes([{...mention, field:'text', span_zh:'世界时凌晨一点三十四分', span_en:mention.raw},
    {...date, field:'note', span_zh:'一月一日为止', span_en:date.raw}], localized);
  assert.deepEqual(marked.map(m => [m.field,m.span_zh,m.span_en]), [
    ['text','世界时凌晨一点三十四分','01:34 UTC'], ['note','一月一日为止','until Jan 1']]);
  assert.deepEqual(ingest.validateMentionedTimes(marked, localized), marked);
  assert.equal(ingest.validateMentionedTimes([{...mention, field:'note'}], input), null);
  assert.equal(ingest.validateMentionedTimes([{...mention, span_zh:'一月一日为止'}], localized)[0].span_zh, null);
  assert.equal(ingest.validateMentionedTimes([{...mention, span_zh:'一点'}], {...localized, text_zh:'一点到一点'})[0].span_zh, null);
  const spanish = {text:'Reinicio a las 01:34 UTC.', text_en:'Reset at 1:34 AM UTC.', anchor_iso:anchor};
  assert.equal(ingest.validateMentionedTimes([{...mention, span_en:'1:34 AM UTC'}], spanish)[0].span_en, '1:34 AM UTC');
  const sharedClock = {text:mention.raw, note:mention.raw, anchor_iso:anchor};
  const unspecified = ingest.validateMentionedTimes([mention], sharedClock)[0];
  assert.deepEqual([unspecified.field, unspecified.span_zh, unspecified.span_en], [null, null, null]);
  assert.deepEqual(ingest.validateMentionedTimes([{...mention, field:'text'}, {...mention, field:'note'}], sharedClock),
    [normalized(mention, 'text'), normalized(mention, 'note')]);
  const invalid = ['invalid', '2026-12-02T01:34:00', '2026-02-30T00:00:00Z']
    .map(iso => ({...mention, iso}));
  invalid.push({...mention, end_iso:'2026-12-01T00:00Z'}, {...mention, raw:'4pm UTC'}, {...mention, precision:'possibly'});
  for (const bad of invalid) assert.equal(ingest.validateMentionedTimes([mention, bad], input), null);
  assert.equal(ingest.validateMentionedTimes(null, input), null);
  assert.equal(ingest.validateMentionedTimes([], input), null, 'do not cache a missing 01:34 UTC');
  assert.equal(ingest.validateMentionedTimes([mention], {...input, anchor_iso:null}), null);
  assert.deepEqual(ingest.validateMentionedTimes([], {text:'Some time soon'}), []);
  const codexPost = ingest.postTime({source_url:'https://x.com/thsottiaux/status/2127647342405054646',
    announced_at:'2026-12-02T04:46:02Z'});
  assert.equal(codexPost, '2026-12-01T06:13:50.862Z');
  assert.equal(ingest.postTime({source_url:'https://x.com/t/status/1', announced_at:anchor}), anchor);
  function converted(raw, iso, anchor_iso = codexPost) {
    return ingest.validateMentionedTimes([{raw, iso, precision:'hour'}], {text:raw, anchor_iso})?.[0]?.iso || null;
  }
  const phrase = 'tomorrow around 4pm PST';
  assert.equal(converted(phrase, '2026-12-01T16:00:00-0800'), '2026-12-02T00:00:00.000Z');
  assert.equal(converted(phrase, '2026-12-02T00:00Z'), '2026-12-02T00:00:00.000Z');
  assert.equal(converted(phrase, '2026-12-02T16:00:00-08:00'), null);
  assert.equal(converted('4pm PST', '2026-07-01T16:00:00-07:00'), null);
  assert.equal(converted('4pm PST', '2026-07-01T23:00:00Z'), null);
  assert.equal(converted('4pm PST', '2026-07-01T16:00:00-08:00'), '2026-07-02T00:00:00.000Z');
  assert.equal(converted('4pm PT', '2026-07-01T16:00:00-07:00'), '2026-07-01T23:00:00.000Z');
  assert.equal(converted('4pm PT', '2026-07-01T16:00:00-08:00'), null);
  assert.equal(converted('4pm UTC+05:30', '2026-07-01T16:00:00+05:30'), '2026-07-01T10:30:00.000Z');
  assert.equal(converted('by EOD', anchor), null);
  assert.equal(converted('in the next few hours', anchor), null);
  assert.equal(converted('By midnight PST', '2026-10-26T07:59:59Z', '2026-10-25T03:40:04Z'), '2026-10-25T08:00:00.000Z');
  function fromPhrase(text, raw, extra = {}) {
    return ingest.validateMentionedTimes([{raw, iso:'2026-12-03T15:00:00Z', precision:'hour', ...extra}], {text, anchor_iso:anchor});
  }
  for (const [text, raw] of [['Stable for the last couple of hours.', 'the last couple of hours'],
    ['Lasted about 10 mins.', 'about 10 mins'], ['Promised about three hours later.', 'about three hours later'],
    ['Landing within the hour — announced late as old news from days ago.', 'within the hour'],
    ['They had promised to land “within the next 2 hours” before the update.', 'within the next 2 hours']]) {
    assert.deepEqual(fromPhrase(text, raw), []);
  }
  for (const raw of ['within the hour', 'in the next hour', 'over next 30 minutes']) {
    const [window] = fromPhrase('Landing ' + raw, raw);
    assert.equal(window.iso, anchor);
    assert.equal(Date.parse(window.end_iso) - Date.parse(anchor), (/30/.test(raw) ? 30 : 60) * 60_000);
  }
  const absolute = fromPhrase(mention.raw, mention.raw, {...mention, basis:'post_window', window_minutes:1e300});
  assert.deepEqual(absolute, [normalized(mention, 'text')]);
  assert.deepEqual(fromPhrase('在接下来的半小时内生效。', '接下来的半小时', {basis:'post_window', window_minutes:30, iso:null})
    .map(t => Date.parse(t.end_iso) - Date.parse(t.iso)), [30 * 60_000]);
  for (const duration of [0, -1, 1e300]) {
    assert.equal(fromPhrase('en los próximos minutos', 'los próximos minutos', {basis:'post_window', window_minutes:duration, iso:null}), null);
  }
  const approx = ingest.validateMentionedTimes([{raw:'4pm PST', iso:'2026-12-02T00:00:00Z', precision:'hour',
    label_zh:'下午 4 点', label_en:'4pm PST'}], {text:phrase, anchor_iso:codexPost})[0];
  assert.equal(approx.raw, phrase);
  assert.match(approx.label_zh, /约/);
  assert.match(approx.label_en, /approx/);

  const originalFetch = global.fetch;
  const models = [];
  const faithful = '明天下午 4 点左右（PST）重置。';
  const extracted = {raw:phrase, label_zh:'明天下午 4 点左右（PST）', label_en:phrase,
    precision:'hour', iso:'2026-12-01T16:00:00-08:00', end_iso:null, field:'text'};
  try {
    global.fetch = async (_, init) => {
      const {model, provider, messages} = JSON.parse(init.body);
      assert.deepEqual(provider.max_price, {prompt:0, completion:0, request:0});
      assert.doesNotMatch(messages[0].content, /span_zh|span_en|replaced in place/);
      models.push(model);
      if (model === 'primary') return new Response(null, {status:429});
      const items = [{id:'r1', text_zh:faithful, text_en:null, note_zh:' 已生效 ', note_en:null,
        mentioned_times:[{...extracted, span_zh:'明天下午 4 点左右（PST）'}]},
        {id:'other', text_zh:'无关', text_en:null, mentioned_times:[]}];
      return Response.json({model:'concrete-free-fixture', choices:[{message:{content:'```json\n' + JSON.stringify({items}) + '\n```'}}]});
    };
    const {results, stats} = await ingest.enrichWithOpenRouter(
      [{id:'r1', text:'Reset tomorrow around 4pm PST.', note:'Already live', anchor_iso:codexPost}],
      {apiKey:randomUUID(), model:'primary', fallbackModels:['primary', 'fallback'], retries:2, retryDelayMs:0});
    assert.deepEqual(models, ['primary','primary','fallback']);
    assert.deepEqual([...results], [['r1',{text_zh:faithful, text_en:null, note_zh:'已生效', note_en:null,
      mentioned_times:[{...extracted, iso:'2026-12-02T00:00:00.000Z', span_zh:null, span_en:null}]}]]);
    assert.deepEqual(stats, {model:'concrete-free-fixture', modelCounts:{'concrete-free-fixture':1}, attempted:1,
      enriched:1, failed:0, failedBatches:0, rateLimitedModels:['primary']});
    const batches = [];
    global.fetch = async (_, init) => {
      const {messages} = JSON.parse(init.body);
      const items = JSON.parse(messages[1].content).items.map(({id}) => ({id, text_zh:'完成', text_lang:id === 'r1' ? 'en' : 'zh', text_en:'Done', note_zh:null,
        note_en:null, mentioned_times:id === 'r2' && !batches.length ? null : []}));
      batches.push(items.map(i => i.id));
      return Response.json({choices:[{message:{content:JSON.stringify({items})}}]});
    };
    const retry = await ingest.enrichWithOpenRouter(['r1','r2'].map(id => ({id, text:id === 'r1' ? 'Finished' : '完成', anchor_iso:anchor})),
      {apiKey:randomUUID(), model:'test', fallbackModels:[], retryDelayMs:0});
    assert.deepEqual(batches, [['r1','r2'],['r2']]);
    assert.equal(retry.results.get('r2').text_en, 'Done');
    assert.equal(retry.results.get('r1').text_en, null, 'never store an English paraphrase as an English translation');
    assert.equal(retry.stats.enriched, 2);
  } finally {
    global.fetch = originalFetch;
  }

  const pending = {id:'r1', kind:'reset', at:anchor, announced_at:anchor, state:'announced',
    effective_at:null, source_url:'https://x.com/thsottiaux/status/1', quote:'Reset at 01:34 UTC'};
  const cached = {...pending, quote_zh:'预告', quote_en:null, mentioned_times:[mention]};
  const promote = (previous, candidate) => ingest.plan({events:[previous]}, [candidate], {now}).events[0];
  const same = promote(cached, {...pending, state:'confirmed'});
  assert.equal(same.quote_zh, cached.quote_zh);
  assert.deepEqual(same.mentioned_times, [mention]);
  for (const next of [promote(cached, {...pending, state:'confirmed', quote:'Done'}), promote(cached, {...pending, quote:'Updated'}),
    promote({...cached, quote:''}, pending), promote({...cached, quote:'', source_url:null}, pending)]) {
    assert.ok(!('quote_zh' in next) && !('quote_en' in next) && !('mentioned_times' in next));
  }

  const upstream = {...schedule, resets:[{...rows[0], limit_change:'Higher limits'}, rows[1]]};
  const agy = ingest.planAgy(null, upstream, {now}).ledger;
  const translations = {text_zh:'重置', text_en:null, note_zh:'提高额度', note_en:null, mentioned_times:[mention]};
  Object.assign(agy.resets[1], translations);
  agy.scheduled_reset = {...agy.scheduled_reset, ...translations};
  agy.active_watch = {...agy.active_watch, ...translations};
  const fresh = ingest.planAgy(agy, upstream, {now});
  assert.equal(fresh.changed, false);
  assert.deepEqual(fresh.ledger, agy);
  assert.ok(!('text_zh' in fresh.ledger.resets[0]));
  for (const change of [{text:'Updated'}, {limit_change:'Lower limits'}, {announced_at:'2026-12-05T18:00:00Z'}]) {
    const changed = ingest.planAgy(agy, {...upstream, resets:[{...upstream.resets[0], ...change}, upstream.resets[1]],
      scheduled_reset:{...upstream.scheduled_reset, text:'Tomorrow'}, active_watch:{...upstream.active_watch, rule:'Changed'}}, {now});
    for (const next of [changed.ledger.resets.find(row => row.id === rows[0].id), changed.ledger.scheduled_reset, changed.ledger.active_watch]) {
      for (const key of Object.keys(translations)) assert.ok(!(key in next));
    }
  }
}

async function checkAgyIngest() {
  assert.deepEqual(ingest.normalizeAgyStatus({data: schedule}), schedule);
  assert.throws(() => ingest.normalizeAgyStatus({data: {...schedule, active_watch: {source: {url: 'file:///bad'}}}}));
  assert.throws(() => ingest.normalizeAgyStatus({data: {...schedule, active_watch: {observed_at: 'yesterday'}}}));
  assert.throws(() => ingest.normalizeAgyStatus({data: {...schedule, active_watch: {url:'file:///bad'}}}));
  assert.throws(() => ingest.normalizeAgyResets([{...rows[0], models:'gemini'}]), /tags/);
  assert.deepEqual(ingest.normalizeAgyResets([{...rows[0], announced_at:'2026-02-30T12:00:00Z'}]), []);
  const normalized = ingest.normalizeAgyResets({data: [...rows, rows[0], {...rows[0], announced_at:'23'},
    {...rows[1], source:{url:'https://example.org/status/101'}}]});
  assert.deepEqual(normalized.map(r => r.id), ['102', '101', '100']);
  const result = ingest.planAgy(null, {...schedule, resets: normalized}, {now});
  assert.equal(result.changed, true);
  assert.equal(result.ledger.updated_at, new Date(now).toISOString());
  assert.equal(result.ledger.source_url, 'https://agyresets.com/');
  const latest = result.ledger.resets[0];
  assert.equal(latest.trigger, 'celebration');
  assert.ok(trackers.validAgyLedger(result.ledger));
  assert.equal(trackers.validAgyLedger({resets: [{...latest, trigger: 'invalid-trigger'}]}), false);
  assert.equal(trackers.validClaudeLedger({resets: [{...latest, kind: 'reset'}]}), false);
  const fresh = ingest.planAgy(result.ledger, result.ledger, {now: now + day});
  assert.equal(fresh.changed, false);
  assert.equal(fresh.needsHeartbeat, false);
  assert.deepEqual(fresh.ledger, result.ledger);
  assert.equal(ingest.planAgy(result.ledger, result.ledger, {now: now + 2 * day}).needsHeartbeat, true);
  assert.equal(ingest.planAgy(result.ledger, result.ledger, {now, forceTouch: true}).needsHeartbeat, true);

  const originalFetch = global.fetch;
  const requests = [];
  try {
    global.fetch = async url => {
      requests.push(url.pathname + url.search);
      const page = url.pathname.endsWith('status') ? {data: {...schedule, stats: {total: 3}}}
        : url.searchParams.has('cursor') ? {data: [rows[1],rows[0]], pagination:{has_more: false}}
        : {data: [rows[2],rows[1]], pagination:{has_more: true, next_cursor: 'page 2'}};
      return {ok: true, json: async () => page};
    };
    assert.deepEqual((await ingest.fetchAgy('http://fixture.test')).resets, normalized);
    assert.deepEqual(requests, ['/api/v1/status','/api/v1/resets?limit=100','/api/v1/resets?limit=100&cursor=page+2']);
    global.fetch = async url => ({ok: true, json: async () => url.pathname.endsWith('status') ? {data:schedule}
      : {data:[], pagination:{has_more:true, next_cursor:'repeat'}}});
    await assert.rejects(ingest.fetchAgy('http://fixture.test'), /repeated/);
  } finally {
    global.fetch = originalFetch;
  }
}

function checkIngestCli(tmp) {
  const dir = path.join(tmp, 'cli');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(path.join(dir, 'tools'), {recursive:true});
  fs.mkdirSync(dataDir);
  const cli = path.join(dir, 'tools', 'ingest.js');
  fs.copyFileSync(path.join(root, 'tools/ingest.js'), cli);
  fs.cpSync(path.join(root, 'lib'), path.join(dir, 'lib'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'public/js'), {recursive: true});
  fs.copyFileSync(path.join(root, 'public/js/history.js'), path.join(dir, 'public/js/history.js'));
  const timeline = Array.from({length:20}, (_, i) => ({
    type:'reset', source:'live', confirmed:true, text:'Reset confirmed',
    url:`https://x.com/thsottiaux/status/${i + 1}`, announced_at:new Date(now - i * day).toISOString(),
  }));
  const endpoints = {
    'https://claude-resets.com/api/resets': {providers:{claude:{account:'ClaudeDevs', events:[
      {kind:'policy'}, {kind:'reset', verification:'curated', id:'101', url:'https://x.com/ClaudeDevs/status/101',
        scope:'all', note:'Banked reset', date:anchor, resetType:'banked'},
    ]}}},
    'https://codex.fixture/api/timeline': {events:timeline},
    'https://agy.fixture/api/v1/status': {data:{scheduled_reset:{text:'Soon', announced_at:anchor},
      active_watch:{rule:'Watch next hour', observed_at:anchor}, stats:{total:3}}},
    'https://agy.fixture/api/v1/resets?limit=100': {data:[{...rows[0], note:'Note'}, ...rows.slice(1)],pagination:{has_more:false}},
  };
  const mock = path.join(dir, 'offline.cjs');
  fs.writeFileSync(mock, `const endpoints = ${JSON.stringify(endpoints)};
global.fetch = async (url, init) => {
  if (init?.method === 'POST') {
    const {model, messages} = JSON.parse(init.body);
    const input = JSON.parse(messages.find(m => m.role === 'user').content).items;
    console.error('mock AI', model, input.length);
    if (new Headers(init.headers).get('authorization') !== 'Bearer ' + process.env.FIXTURE_TOKEN) return new Response(null, {status:401});
    if (process.env.FIXTURE_THROTTLE) return new Response(null, {status:429, headers:{'Retry-After':'3600'}});
    if (input.some(i => i.text === process.env.FIXTURE_DENY_TEXT)) return new Response(null, {status:403});
    const items = input.map(i => ({id:i.id, text_zh:'译文 ' + i.text, text_en:null, note_zh:i.note ? '译注' : null, note_en:null, mentioned_times:[]}));
    return Response.json({choices:[{message:{content:JSON.stringify({items})}}]});
  }
  if (process.argv.includes('--ai-only') || !(url in endpoints)) throw new Error('unexpected upstream request');
  return Response.json(endpoints[url]);
};`);
  const env = {...process.env, DATA_DIR:dataDir, OPENROUTER_API_KEY:'', OPENROUTER_MODEL:'', OPENROUTER_FALLBACK_MODELS:'fallback',
    FIXTURE_TOKEN:randomUUID(), FIXTURE_DENY_TEXT:''};
  const invoke = (...args) => spawnSync(process.execPath, ['--require', mock, cli, '--timeline-url',
    'https://codex.fixture/api/timeline', '--agy-base-url','https://agy.fixture', ...args], {encoding:'utf8', env});
  function run(...args) {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stderr;
  }
  run();
  assert.deepEqual(fs.readdirSync(dataDir), []);
  run('--apply','--only','codex');
  assert.deepEqual(fs.readdirSync(dataDir).sort(), ['.write.lock','ingest-codex.json','ledger.json','meta.json']);
  run('--apply','--only','agy');
  const agyFile = path.join(dataDir, 'agy-ledger.json');
  const before = fs.readFileSync(agyFile, 'utf8');
  assert.equal(JSON.parse(before).resets.length, 3);
  run('--apply');
  assert.equal(fs.readFileSync(agyFile, 'utf8'), before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'claude-ledger.json'))).resets[0].kind, 'banked');
  run('--apply','--force-touch');
  assert.notEqual(JSON.parse(fs.readFileSync(agyFile)).updated_at, JSON.parse(before).updated_at);

  const readRuntimeFiles = () => Object.fromEntries(fs.readdirSync(dataDir).map(name => [name, fs.readFileSync(path.join(dataDir, name))]));
  const beforeSkipped = readRuntimeFiles();
  const missing = invoke('--ai-only','--apply');
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /未配置翻译凭据，跳过补译/);
  assert.deepEqual(readRuntimeFiles(), beforeSkipped, 'missing translation credentials leave ledgers and health untouched');
  fs.writeFileSync(path.join(dir, '.env.local'), `# offline fixtures\n\nexport OPENROUTER_API_KEY="${env.FIXTURE_TOKEN}"\nOPENROUTER_MODEL='local-model'\n`);
  fs.writeFileSync(path.join(dir, '.env'), `OPENROUTER_API_KEY=${randomUUID()}\nOPENROUTER_MODEL=dotenv-model\nOPENROUTER_FALLBACK_MODELS=dotenv-fallback\n`);
  assert.doesNotMatch(run('--no-ai','--apply'), /mock AI/);
  const agyBeforeAi = fs.readFileSync(agyFile, 'utf8');
  assert.match(run('--ai-only','--only','agy'), /mock AI local-model 5/);
  assert.equal(fs.readFileSync(agyFile, 'utf8'), agyBeforeAi);

  env.OPENROUTER_API_KEY = 'invalid-fixture-token';
  const unauthorized = invoke('--ai-only','--apply');
  assert.equal(unauthorized.status, 1);
  assert.equal(unauthorized.stderr.match(/mock AI/g).length, 1, 'stop all trackers on HTTP 401');
  assert.match(unauthorized.stderr, /26 item\(s\) still pending \(HTTP 401\)/);
  env.OPENROUTER_API_KEY = '';
  env.FIXTURE_THROTTLE = '1';
  env.OPENROUTER_FALLBACK_MODELS = '';
  const throttled = invoke('--ai-only','--apply');
  assert.equal(throttled.status, 1);
  assert.equal(throttled.stderr.match(/mock AI/g).length, 1, 'respect long Retry-After, including next tracker');
  assert.match(throttled.stderr, /26 item\(s\) still pending \(HTTP 429\)/);
  env.FIXTURE_THROTTLE = '';
  env.OPENROUTER_FALLBACK_MODELS = 'fallback';
  env.FIXTURE_DENY_TEXT = 'Reset confirmed';
  assert.equal(invoke('--ai-only','--only','codex').status, 1);
  run('--only','codex'); // Normal sync tolerates model failures.
  assert.equal(invoke('--ai-only','--apply').status, 1); // Explicit backfill reports partial failure and still saves AGY.
  const read = file => JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
  const agy = read('agy-ledger.json');
  assert.equal(agy.scheduled_reset.text_zh, '译文 Soon');
  assert.equal(agy.active_watch.text_zh, '译文 Watch next hour');
  const withNote = agy.resets.find(r => r.note);
  assert.equal(withNote.note_zh, '译注');
  assert.ok(agy.resets.every(r => r.text_zh && Array.isArray(r.mentioned_times)));
  assert.doesNotMatch(run('--ai-only','--only','agy'), /mock AI/);
  delete withNote.note_zh;
  fs.writeFileSync(agyFile, JSON.stringify(agy));
  assert.match(run('--apply','--only','agy'), /mock AI local-model 1/);
  assert.equal(read('agy-ledger.json').resets.find(r => r.note).note_zh, '译注');
  const legacy = read('agy-ledger.json');
  delete legacy.resets[0].mentioned_times;
  fs.writeFileSync(agyFile, JSON.stringify(legacy));
  assert.match(run('--ai-only','--apply','--only','agy'), /mock AI local-model 1/);
  const wrongWindow = read('agy-ledger.json');
  wrongWindow.active_watch.mentioned_times = [{raw:'next hour', iso:'2099-01-01T12:00:00Z', end_iso:null, precision:'hour'}];
  fs.writeFileSync(agyFile, JSON.stringify(wrongWindow));
  assert.doesNotMatch(run('--ai-only','--apply','--only','agy'), /mock AI/);
  const [corrected] = read('agy-ledger.json').active_watch.mentioned_times;
  assert.equal(corrected.iso, anchor);
  assert.equal(Date.parse(corrected.end_iso) - Date.parse(corrected.iso), 3_600_000);

  env.FIXTURE_DENY_TEXT = '';
  env.OPENROUTER_MODEL = 'shell-model';
  assert.match(run('--ai-only','--retranslate','--only','agy'), /mock AI shell-model 5/);
  const beforeCodex = fs.readFileSync(agyFile, 'utf8');
  run('--ai-only','--apply','--only','codex');
  const ledger = read('ledger.json');
  assert.ok(ledger.events.every(e => e.quote_zh && Array.isArray(e.mentioned_times)));
  assert.equal(read('meta.json').updated_at, ledger.updated_at);
  assert.equal(fs.readFileSync(agyFile, 'utf8'), beforeCodex);
  assert.doesNotMatch(run('--ai-only','--apply'), /mock AI/);

  ledger.events[0].quote = env.FIXTURE_DENY_TEXT = 'Unavailable batch';
  for (const event of ledger.events) delete event.quote_zh;
  fs.writeFileSync(path.join(dataDir, 'ledger.json'), JSON.stringify(ledger));
  assert.equal(invoke('--ai-only','--apply','--only','codex').status, 1);
  const recovered = read('ledger.json').events.filter(e => e.quote_zh);
  assert.deepEqual(recovered.map(e => e.id), ledger.events.slice(10).map(e => e.id));
  env.FIXTURE_DENY_TEXT = '';
  assert.match(run('--ai-only','--apply','--only','codex'), /mock AI shell-model 10/);
}

function checkTrackers(tmp) {
  // Keep fixture changes outside the real release, even with a populated AGY ledger.
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.cpSync(path.join(root, 'lib'), path.join(tmp, 'lib'), {recursive: true});
  fs.cpSync(path.join(root, 'public/js/history.js'), path.join(tmp, 'public/js/history.js'));
  const fixture = require(path.join(tmp, 'lib/trackers.js'));
  const write = (file, data) => fs.writeFileSync(path.join(tmp, 'data', file), JSON.stringify(data));
  assert.deepEqual(fixture.TRACKER_IDS, ['codex', 'agy', 'claude']);
  assert.equal(fixture.normalizeTrackerId(''), null);
  assert.equal(fixture.normalizeTrackerId(null), 'codex');
  const empty = fixture.getTracker('agy', {now});
  assert.deepEqual(empty.stats, {total: 0, last_reset_at: null, days_since_last: null, avg_interval_days: null,
    median_interval_days: null, longest_gap_days: null});
  assert.equal(empty.epochId, 'none');
  assert.equal(empty.pleaMode, 'beg');
  const heat = fixture.heatmapFor([], {now});
  assert.equal(heat.weeks, 30);
  assert.equal(heat.cells.length, 30 * 7);
  assert.equal(heat.months.length, 30);
  assert.deepEqual(heat.cells.slice(-2), [{date:'2026-12-04',count:0,future:false},{date:'2026-12-05',count:0,future:true}]);

  const translated = {text_zh:'重置', note_zh:'备注', mentioned_times:[mention]};
  write('agy-ledger.json', {...schedule, updated_at: rows[2].announced_at,
    resets:[...rows.slice(0,2), {...rows[2], ...translated}]});
  const agy = fixture.getTracker('agy', {now});
  assert.deepEqual(agy.stats, {total: 3, last_reset_at: rows[2].announced_at, days_since_last: 0,
    avg_interval_days: 3.3, median_interval_days: 3.3, longest_gap_days: 4});
  assert.equal(agy.epochId, '102');
  assert.equal(agy.pleaMode, 'thanks');
  assert.deepEqual(agy.scheduled_reset, schedule.scheduled_reset);
  assert.deepEqual(agy.active_watch, schedule.active_watch);
  assert.equal(agy.latest_reset.trigger, 'celebration');
  assert.equal(agy.latest_reset.avatar, null);
  assert.equal(agy.latest_reset.text_zh, translated.text_zh);
  assert.equal(agy.latest_reset.note_zh, translated.note_zh);
  assert.deepEqual(agy.latest_reset.mentioned_times, [mention]);
  assert.equal(agy.resets[1].note_zh, null);
  assert.equal(agy.resets[1].avatar, '/avatars/_mohansolo.jpg');
  assert.deepEqual(agy.latest_reset.sources.map(s => s.role), ['echo']);
  const later = fixture.statusPayload('agy', {now: now + 10 * day}).data;
  assert.equal(later.stats.days_since_last, 10);
  assert.equal(later.stats.longest_gap_days, 10);
  assert.equal(fixture.heatmapFor(agy.resets, {now}).cells.find(c => c.date === '2026-12-03').count, 1);
  assert.equal(fixture.ptDateKey('2026-03-08T07:59:59Z'), '2026-03-07');
  assert.equal(fixture.ptDateKey('2026-03-08T08:00:00Z'), '2026-03-08');
  const cutoff = Date.parse('2027-01-01T03:00:00Z');
  const boundary = ['2026-12-31T11:00:00Z','2026-12-31T23:30:00Z'].map(announced_at => ({announced_at}));
  const west = fixture.heatmapFor(boundary, {now:cutoff, locale:'en', timeZone:'America/Los_Angeles'});
  const east = fixture.heatmapFor(boundary, {now:cutoff, locale:'en', timeZone:'Asia/Tokyo'});
  assert.equal(west.today, '2026-12-31');
  assert.equal(east.today, '2027-01-01');
  assert.deepEqual(west.cells.filter(c => c.count).map(c => [c.date,c.count]), [['2026-12-31',2]]);
  assert.deepEqual(east.cells.filter(c => c.count).map(c => [c.date,c.count]), [['2026-12-31',1],['2027-01-01',1]]);
  assert.equal(west.cells.find(c => c.date === east.today).future, true);
  assert.equal(east.cells.find(c => c.date === east.today).future, false);
  assert.ok(!west.months.some(label => label.startsWith('Jan')) && east.months.includes("Jan '27"));

  const event = (id, at, state = 'confirmed', kind = 'reset') => ({
    id, at, announced_at: at, state, kind, quote:'Reset', source_url:'https://x.com/thsottiaux/status/1',
  });
  const events = [event('r1', '2025-09-17T10:00:00Z'), event('wave', '2025-09-17T15:59:59Z'),
    event('r2', '2025-09-17T16:00:00Z'), event('r3', '2026-12-02T05:00:00Z'),
    event('past', '2026-12-01T05:00:00Z', 'announced'), event('next', '2026-12-03T05:00:00Z', 'announced'),
    event('b1', '2026-12-04T05:00:00Z', 'confirmed', 'banked')];
  Object.assign(events.find(e => e.id === 'r3'), {quote_zh:'重置', mentioned_times:[mention]});
  write('ledger.json', {events: [...events].reverse(), updated_at: rows[2].announced_at});
  write('meta.json', {});
  const codex = fixture.getTracker('codex', {now});
  assert.deepEqual(codex.resets.map(r => r.id), ['r3','r2','r1']);
  assert.equal(codex.latest_reset.text_zh, '重置');
  assert.deepEqual(codex.latest_reset.mentioned_times, [mention]);
  assert.equal(codex.resets[1].text_zh, null);
  assert.deepEqual(codex.resets[1].mentioned_times, []);
  assert.equal(codex.scheduled_reset.id, 'next');
  assert.equal(codex.stats.days_since_last, 2);
  assert.equal(fixture.codexTimelinePayload({now}).events[0].id, 'r1');
  assert.equal(fixture.resetsPayload('codex', {includeBanked:true,now}).data[0].id, 'b1');
  const map = fixture.heatmapFor(codex.resets, {now,locale:'en'});
  assert.equal(map.weeks * 7, map.cells.length);
  assert.ok(map.weeks > 60);
  assert.ok(map.months.includes("Jan '26"));
  assert.match(map.months[0], /'25/);
  assert.equal(map.cells.reduce((n,c) => n + c.count, 0), 3);
  assert.deepEqual(Object.keys(fixture.datasetsSummary({now})), ['codex','agy','claude']);
  const legacy = [
    ['r058', '2113492502355562875', '2026-10-23T17:40:51.000Z', '2026-10-23T04:47:34.010Z'],
    ['r059', '2114200291319124163', '2026-10-25T06:10:01.000Z', '2026-10-25T03:40:04.049Z'],
    ['r060', '2114588174249071102', '2026-10-26T06:08:46.000Z', '2026-10-26T05:21:22.546Z'],
  ];
  const originals = legacy.map(([id, post, observed_at]) => ({
    ...event(id, observed_at), observed_at, source_url: 'https://x.com/thsottiaux/status/' + post,
  }));
  write('ledger.json', {events:originals});
  const timeline = fixture.codexTimelinePayload({now});
  assert.deepEqual(timeline.events, originals.map((row, i) => ({...row, announced_at:legacy[i][3]})));
  const csv = require('../lib/timeline-csv').timelineCsv(timeline).trim().split('\r\n').slice(1);
  assert.deepEqual(csv.map(line => line.split(',')[9]), ['1','0','0']);
  const restored = fixture.resetsPayload('codex', {now}).data;
  assert.deepEqual(restored.map(r => [r.id, r.reset_at, r.announced_at]),
    legacy.map(([id, , observed, posted]) => [id, observed, posted]).reverse());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'data/ledger.json'), 'utf8')).events, originals);

  const earlier = '2026-10-22T00:00:00.000Z';
  for (const change of [{kind:'banked'}, {state:'announced'}, {id:'other'}, {observed_at:null},
    {announced_at:earlier}, {at:earlier, announced_at:earlier, observed_at:earlier},
    {quote_source_url:originals[1].source_url}, {source_url:originals[1].source_url},
    {source_url:originals[0].source_url.replace('x.com', 'example.com')}]) {
    const row = {...originals[0], ...change};
    write('ledger.json', {events:[row]});
    assert.deepEqual(fixture.codexTimelinePayload({now}).events, [row]);
  }
  assert.ok(trackers.statusPayload('codex').data.stats.total > 50);
  assert.equal(trackers.resetsPayload('agy').data.length, trackers.statusPayload('agy').data.stats.total);
}

function checkDisplayTime() {
  const {trackerTimeFormat, trackerMentionOptions} = require('../public/js/time-format');
  const at = '2026-12-02T00:00:00Z', now = Date.parse(at) + 15_000;
  const approx = trackerMentionOptions({iso:at, raw:'tomorrow around 4pm PST'});
  const local = (lang, zone) => trackerTimeFormat(lang, 'local', now, zone);
  assert.equal(local('zh-CN','Asia/Shanghai')(at, approx), '本地时间 12月2日上午8点左右');
  assert.equal(local('zh-CN','America/New_York')(at, approx), '本地时间 12月1日晚上7点左右');
  assert.equal(local('en','Asia/Kathmandu')(at, approx), 'Around 5:45 AM local time on Dec 2');
  assert.equal(trackerTimeFormat('en','pt',now)(at, approx), 'Around 4:00 PM PST on Dec 1');
  assert.equal(local('zh-CN','Europe/London')(at, {rel:''}), '刚刚');
  assert.equal(local('en','Pacific/Auckland')('2026-11-29T18:00:00Z', {rel:''}), '2 days ago');
  const interval = {end:'2026-12-02T00:15:00Z'};
  assert.equal(local('zh-CN','UTC')('2026-12-01T23:55:00Z', interval),
    '本地时间 12月1日晚上11点55分至12月2日凌晨0点15分');
}

function checkPleas(tmp) {
  process.env.STATE_DIR = path.join(tmp, 'state');
  assert.deepEqual(pleas.get('codex', 'r1', 'beg'), {tracker:'codex',epoch:'r1',mode:'beg',count:0,writable:true});
  assert.equal(pleas.increment('codex','r1',100,'beg').count, 20);
  assert.equal(pleas.increment('codex','r1',2,'beg').count, 22);
  assert.equal(pleas.get('agy','r1','beg').count, 0);
  assert.equal(pleas.get('codex','r2','thanks').count, 0);
  assert.deepEqual(fs.readdirSync(process.env.STATE_DIR), ['pleas.json']);
  const file = path.join(process.env.STATE_DIR, 'pleas.json');
  const persisted = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(persisted.counts, {'codex:r1':22});
  assert.equal(persisted.version, 1);
  assert.ok(Date.parse(persisted.updated_at));
  for (const n of [-1,0,null,NaN,2.5,'1']) {
    assert.throws(() => pleas.increment('codex','r1',n,'beg'), {status:400, code:'invalid_count'});
  }
  assert.throws(() => pleas.increment('foo','r1',1,'beg'), {status:400, code:'invalid_tracker'});
  fs.writeFileSync(file, 'invalid');
  assert.equal(pleas.get('codex','r1','beg').writable, false);
  assert.throws(() => pleas.increment('codex','r1',1,'beg'), {status:503, code:'storage_unavailable'});
  assert.equal(fs.readFileSync(file, 'utf8'), 'invalid');
  process.env.STATE_DIR = file;
  assert.equal(pleas.get('codex','r1','beg').writable, false);
  assert.throws(() => pleas.increment('agy','r1',1,'beg'), {status:503, code:'storage_unavailable'});
}

async function main() {
  delete process.env.DATA_DIR;
  for (const file of ['server.js', 'lib', 'seo', 'tools', 'public/js'].flatMap(filesIn).filter(f => f.endsWith('.js'))) {
    const result = spawnSync(process.execPath, ['--check', file], {encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
  }
  noThirdPartyRuntime();
  assert.ok(fs.statSync(path.join(root, 'public/js/app.js')).size < 5000, 'Keep the enhancement script under 5 KB');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-check-'));
  try {
    checkCodexIngest();
    const event = {id:'123', kind:'reset', date:'2026-11-01T12:00:00Z', verification:'curated',
      scope:'all', note:'Banked reset', resetType:'banked', usableUntil:'2026-12-01T12:00:00Z',
      url:'https://x.com/ClaudeDevs/status/123'};
    const catalog = events => ingest.normalizeClaude({providers:{claude:{account:'ClaudeDevs', events}}});
    const claude = catalog([event, {kind:'policy'}, {...event, id:'124', url:'https://x.com/example/status/124',
      account:'example', verification:'provisional'}]);
    assert.equal(claude.resets.length, 1);
    assert.equal(claude.resets[0].usable_until, event.usableUntil);
    assert.equal(claude.active_watch.source.author, 'example');
    for (const bad of [{date:'bad'}, {url:'https://example.com/'}, {id:'wrong'}, {verification:'unknown'}]) {
      assert.throws(() => catalog([{...event, ...bad}]), /invalid Claude reset/);
    }
    assert.throws(() => catalog([event, event]), /invalid Claude reset/);
    await checkAgyIngest();
    await checkAiEnrichment();
    checkIngestCli(tmp);
    checkTrackers(tmp);
    checkDisplayTime();
    checkPleas(tmp);
    console.log('Syntax, runtime isolation, tracker math, ingest, AI enrichment and plea persistence passed.');
  } finally {
    fs.rmSync(tmp, {recursive:true,force:true});
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
