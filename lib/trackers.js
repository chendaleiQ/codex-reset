'use strict';

const {createHash} = require('node:crypto');
const {heatmapFor, dateKey:ptDateKey} = require('../public/js/history');
const {healthFile, readRuntime} = require('./data-store');
const {codexEventAt, codexPending, confirmedReset, pacificDate, xPostTime} = require('./post-time');

const TRACKER_IDS = ['codex', 'agy', 'claude'];
const DAY = 86_400_000;

function normalizeTrackerId(raw) {
  return raw == null ? 'codex' : TRACKER_IDS.includes(raw) ? raw : null;
}

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const optionalTime = value => value == null || validTime(value);
const optionalArray = (value, predicate) => value == null || (Array.isArray(value) && value.every(predicate));
const codexKinds = ['reset', 'banked'];
const agyKinds = ['unspecified', 'rate_limit', 'weekly'];
const sharedTriggers = ['none', 'model_launch', 'product_release', 'load', 'incident', 'backlash'];
const agyTriggers = [...sharedTriggers, 'celebration'];
const agyRoles = ['primary', 'echo', 'promise', 'follow_up'];
const optionalEnum = (value, allowed) => value == null || allowed.includes(value);
function validCodexLedger(d) {
  return optionalTime(d?.updated_at) && Array.isArray(d?.events) && d.events.every(e =>
    validTime(e?.at) && optionalTime(e.announced_at) && optionalTime(e.effective_at) && optionalTime(e.observed_at) &&
    typeof e.id === 'string' && typeof e.quote === 'string' && codexKinds.includes(e.kind) &&
    (e.state === 'confirmed' || codexPending(e)));
}

function validFeedLedger(d, kinds, triggers) {
  const enums = row => optionalEnum(row.kind, kinds) && optionalEnum(row.trigger, triggers);
  const source = value => object(value) && optionalEnum(value.role, agyRoles);
  const notice = value => value == null || (object(value) && optionalTime(value.announced_at) && optionalTime(value.observed_at) &&
    enums(value) && (value.source == null || source(value.source)) && optionalArray(value.sources, source));
  return optionalTime(d?.updated_at) && notice(d?.scheduled_reset) && notice(d?.active_watch) &&
    optionalArray(d?.withdrawn_reset_ids, id => typeof id === 'string' && /^\d+$/.test(id)) &&
    Array.isArray(d?.resets) && d.resets.every(r => validTime(r?.announced_at) && typeof r.source?.author === 'string' &&
      typeof r.text === 'string' && enums(r) && source(r.source) && optionalArray(r.sources, source) &&
      optionalArray(r.models, k => typeof k === 'string') &&
      optionalArray(r.plans, k => typeof k === 'string'));
}

const validAgyLedger = d => validFeedLedger(d, agyKinds, agyTriggers);
const validClaudeLedger = d => validFeedLedger(d, ['reset', 'banked'], sharedTriggers) &&
  d.resets.every(r => typeof r.id === 'string' && ['reset', 'banked'].includes(r.kind) && optionalTime(r.usable_until));

// These legacy rows copied observation time into the announcement field.
// Match the original post too, since merged records may cite a later update.
const legacyPosts = new Map([
  ['r058', 'https://x.com/thsottiaux/status/2113492502355562875'],
  ['r059', 'https://x.com/thsottiaux/status/2114200291319124163'],
  ['r060', 'https://x.com/thsottiaux/status/2114588174249071102'],
]);
function restoreAnnouncement(row) {
  if (!confirmedReset(row) || !row.observed_at || row.announced_at !== row.observed_at ||
      !row.source_url || row.source_url !== legacyPosts.get(row.id) ||
      (row.quote_source_url && row.quote_source_url !== row.source_url)) return row;
  const postedAt = xPostTime(row.source_url);
  return Date.parse(postedAt) < Date.parse(row.observed_at) ? {...row, announced_at: postedAt} : row;
}

function codexLedger() {
  const ledger = readRuntime('ledger.json', validCodexLedger, {events: [], updated_at: null});
  return {...ledger, events: ledger.events.map(restoreAnnouncement)};
}

const feedLedger = id => readRuntime(id + '-ledger.json', id === 'agy' ? validAgyLedger : validClaudeLedger,
  {updated_at: null, scheduled_reset: null, active_watch: null, resets: []});
const confirmedMs = row => Date.parse(codexEventAt(row));
const trackerTime = row => row.reset_at || row.announced_at;
const byTime = (a, b) => Date.parse(trackerTime(a)) - Date.parse(trackerTime(b));
const translation = value => typeof value === 'string' && value.trim() ? value : null;

function codexResets(events) {
  const confirmed = events.filter(confirmedReset).sort((a, b) => confirmedMs(a) - confirmedMs(b));
  const resets = [];
  for (const row of confirmed) {
    if (!resets.length || confirmedMs(row) - confirmedMs(resets.at(-1)) >= 6 * 3_600_000) resets.push(row);
  }
  return resets;
}

function codexAnnouncement(e) {
  const url = e.quote_source_url || e.source_url;
  const announced_at = e.announced_at || e.at;
  const reset_at = confirmedReset(e) ? codexEventAt(e) : null;
  return {
    id: e.id, announced_at, posted_at: xPostTime(url) || announced_at, ...(reset_at ? {reset_at} : {}), author: 'thsottiaux',
    author_url: 'https://x.com/thsottiaux', avatar: '/avatars/thsottiaux.jpg',
    url, text: e.quote, tags: ['codex', 'global'], models: ['codex'],
    text_zh: translation(e.quote_zh), text_en: translation(e.quote_en),
    mentioned_times: Array.isArray(e.mentioned_times) ? e.mentioned_times : [],
    plans: ['paid'], trigger: null, note: null, sources: [],
  };
}

function feedAnnouncement(r) {
  const {author, url} = r.source;
  return {
    id: r.id, ...(r.usable_until ? {usable_until: r.usable_until} : {}), announced_at: r.announced_at, kind: r.kind, author, author_url: 'https://x.com/' + author,
    avatar: author === '_mohansolo' ? '/avatars/_mohansolo.jpg' : null,
    url, text: r.text, models: r.models || [], plans: r.plans || [],
    text_zh: translation(r.text_zh), text_en: translation(r.text_en),
    mentioned_times: Array.isArray(r.mentioned_times) ? r.mentioned_times : [],
    trigger: r.trigger || 'none', note: r.note || r.limit_change || null,
    note_zh: translation(r.note_zh), note_en: translation(r.note_en),
    sources: (r.sources || []).filter(s => s.role !== 'primary'),
  };
}

function getTracker(id, {now = Date.now()} = {}) {
  let resets, eventCount, banked = [], scheduled_reset, active_watch = null, updated_at, latestCodexEvent;
  if (id === 'codex') {
    const ledger = codexLedger();
    eventCount = ledger.events.length;
    updated_at = ledger.updated_at || readRuntime('meta.json', d => object(d) && optionalTime(d.updated_at), {}).updated_at || null;
    const grouped = codexResets(ledger.events);
    // Retain the time basis for rendering without changing the public API projection.
    latestCodexEvent = grouped.at(-1);
    resets = grouped.map(codexAnnouncement);
    const latest = resets.at(-1);
    scheduled_reset = ledger.events.filter(e => e.kind === 'reset' && codexPending(e))
      .map(codexAnnouncement).filter(r => !latest || byTime(r, latest) > 0).sort(byTime).at(-1) || null;
    banked = ledger.events.filter(e => e.kind === 'banked')
      .map(e => ({...codexAnnouncement(e), kind: 'banked', state: e.state}));
  } else if (id === 'agy' || id === 'claude') {
    const ledger = feedLedger(id);
    ({scheduled_reset, active_watch, updated_at} = ledger);
    eventCount = ledger.resets.length;
    resets = ledger.resets.map(feedAnnouncement).sort(byTime);
  } else {
    throw new RangeError('invalid_tracker');
  }

  const latest_reset = resets.at(-1) || null;
  const last_reset_at = latest_reset ? trackerTime(latest_reset) : null;
  const wait = last_reset_at ? (new Date(now) - Date.parse(last_reset_at)) / DAY : null;
  const gaps = resets.slice(1).map((r, i) => byTime(r, resets[i]) / DAY).sort((a, b) => a - b);
  const n = gaps.length;
  const round1 = value => Math.round(value * 10) / 10;
  const stats = {
    total: resets.length, last_reset_at, days_since_last: wait === null ? null : Math.max(0, Math.floor(wait)),
    avg_interval_days: n ? round1(gaps.reduce((sum, value) => sum + value, 0) / n) : null,
    median_interval_days: n ? round1((gaps[(n - 1) >> 1] + gaps[n >> 1]) / 2) : null,
    longest_gap_days: n ? Math.round(Math.max(gaps[n - 1], wait)) : null,
  };
  const content_version = createHash('sha256').update(JSON.stringify([resets, banked, scheduled_reset, active_watch])).digest('hex');
  return {
    id, updated_at, latest_reset, latestCodexEvent, stats, scheduled_reset, active_watch, resets: resets.reverse(), banked, eventCount,
    content_version, epochId: latest_reset?.id || 'none', pleaMode: wait !== null && wait < 1 ? 'thanks' : 'beg',
  };
}

function apiMeta(t, now) {
  return {api_version: 'v1', tracker: t.id, updated_at: t.updated_at, content_version: t.content_version,
    generated_at: new Date(now).toISOString()};
}

function statusPayload(id, options = {}) {
  const {now = Date.now()} = options;
  const t = getTracker(id, {...options, now});
  return {meta: apiMeta(t, now), data: {tracker: id, updated_at: t.updated_at, latest_reset: t.latest_reset, stats: t.stats,
    scheduled_reset: t.scheduled_reset, active_watch: t.active_watch, content_version: t.content_version}};
}

function resetsPayload(id, {includeBanked = false, now = Date.now()} = {}) {
  const t = getTracker(id, {now});
  const data = includeBanked ? [...t.resets, ...t.banked].sort((a, b) => byTime(b, a)) : t.resets;
  return {meta: apiMeta(t, now), stats: t.stats, data};
}

function datasetsSummary(options) {
  return Object.fromEntries(TRACKER_IDS.map(id => {
    const t = getTracker(id, options);
    return [id, {events: t.eventCount,
      reset: t.stats.total, banked: id === 'claude' ? t.resets.filter(r => r.kind === 'banked').length : t.banked.length, updated_at: t.updated_at}];
  }));
}

function codexTimelinePayload({now = Date.now()} = {}) {
  const {events, updated_at} = codexLedger();
  const ordered = events.map(row => {
    const at = codexEventAt(row);
    return at === row.at ? row : {...row, at, date: pacificDate(at)};
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const resets = ordered.filter(confirmedReset);
  return {events: ordered, updated_at, generated_at: new Date(now).toISOString(),
    stats: {total: events.length, reset: resets.length, banked: events.filter(e => e.kind === 'banked').length},
    first_at: ordered[0]?.at || null, last_reset_at: codexResets(resets).at(-1)?.at || null};
}

function ingestSummary() {
  return Object.fromEntries(TRACKER_IDS.map(id => [id, readRuntime(healthFile(id), object, {
    last_checked_at: null, last_success_at: null, last_error: null, consecutive_failures: 0,
  })]));
}

module.exports = {TRACKER_IDS, normalizeTrackerId, getTracker, statusPayload, resetsPayload,
  datasetsSummary, ingestSummary, codexTimelinePayload, heatmapFor, ptDateKey, validCodexLedger, validAgyLedger, validClaudeLedger};
