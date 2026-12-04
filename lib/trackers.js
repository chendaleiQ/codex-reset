'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {heatmapFor, dateKey:ptDateKey} = require('../public/js/history');

const TRACKER_IDS = ['codex', 'agy'];
const DAY = 86_400_000;

function normalizeTrackerId(raw) {
  return raw == null ? 'codex' : TRACKER_IDS.includes(raw) ? raw : null;
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', name), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback) return fallback;
    throw err;
  }
}

const byTime = (a, b) => Date.parse(a.announced_at) - Date.parse(b.announced_at);
const translation = value => typeof value === 'string' && value.trim() ? value : null;

function codexAnnouncement(e) {
  return {
    id: e.id, announced_at: e.announced_at || e.at, author: 'thsottiaux',
    author_url: 'https://x.com/thsottiaux', avatar: '/avatars/thsottiaux.jpg',
    url: e.quote_source_url || e.source_url, text: e.quote, tags: ['codex', 'global'], models: ['codex'],
    text_zh: translation(e.quote_zh), text_en: translation(e.quote_en),
    mentioned_times: Array.isArray(e.mentioned_times) ? e.mentioned_times : [],
    plans: ['paid'], trigger: null, note: null, sources: [],
  };
}

function agyAnnouncement(r) {
  const {author, url} = r.source;
  return {
    id: r.id, announced_at: r.announced_at, kind: r.kind, author, author_url: 'https://x.com/' + author,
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
  let resets, eventCount, banked = [], scheduled_reset, active_watch = null, updated_at;
  if (id === 'codex') {
    const ledger = readJson('ledger.json');
    const meta = readJson('meta.json');
    eventCount = ledger.events.length;
    updated_at = ledger.updated_at || meta.updated_at;
    const confirmed = ledger.events.filter(e => e.kind === 'reset' && e.state === 'confirmed')
      .map(codexAnnouncement).sort(byTime);
    resets = [];
    for (const row of confirmed) {
      if (!resets.length || byTime(row, resets.at(-1)) >= 6 * 3_600_000) resets.push(row);
    }
    const latest = resets.at(-1);
    scheduled_reset = ledger.events.filter(e => e.kind === 'reset' && e.state === 'announced')
      .map(codexAnnouncement).filter(r => !latest || byTime(r, latest) > 0).sort(byTime).at(-1) || null;
    banked = ledger.events.filter(e => e.kind === 'banked')
      .map(e => ({...codexAnnouncement(e), kind: 'banked', state: e.state}));
  } else if (id === 'agy') {
    const ledger = readJson('agy-ledger.json', {
      schema: 1, updated_at: null, source_url: 'https://agyresets.com/',
      scheduled_reset: null, active_watch: null, resets: [],
    });
    ({scheduled_reset, active_watch, updated_at} = ledger);
    eventCount = ledger.resets.length;
    resets = ledger.resets.map(agyAnnouncement).sort(byTime);
  } else {
    throw new RangeError('invalid_tracker');
  }

  const latest_reset = resets.at(-1) || null;
  const last_reset_at = latest_reset?.announced_at || null;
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
  return {
    id, updated_at, latest_reset, stats, scheduled_reset, active_watch, resets: resets.reverse(), banked, eventCount,
    epochId: latest_reset?.id || 'none', pleaMode: wait !== null && wait < 1 ? 'thanks' : 'beg',
  };
}

function apiMeta(t, now) {
  return {api_version: 'v1', tracker: t.id, updated_at: t.updated_at, generated_at: new Date(now).toISOString()};
}

function statusPayload(id, options = {}) {
  const {now = Date.now()} = options;
  const t = getTracker(id, {...options, now});
  return {meta: apiMeta(t, now), data: {tracker: id, updated_at: t.updated_at, latest_reset: t.latest_reset, stats: t.stats,
    scheduled_reset: t.scheduled_reset, active_watch: t.active_watch}};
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
      reset: t.stats.total, banked: t.banked.length, updated_at: t.updated_at}];
  }));
}

function codexTimelinePayload({now = Date.now()} = {}) {
  const {events, updated_at} = readJson('ledger.json');
  const ordered = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const resets = ordered.filter(e => e.kind === 'reset' && e.state === 'confirmed');
  return {events: ordered, updated_at, generated_at: new Date(now).toISOString(),
    stats: {total: events.length, reset: resets.length, banked: events.filter(e => e.kind === 'banked').length},
    first_at: ordered[0]?.at || null, last_reset_at: resets.at(-1)?.at || null};
}

module.exports = {TRACKER_IDS, normalizeTrackerId, getTracker, statusPayload, resetsPayload,
  datasetsSummary, codexTimelinePayload, heatmapFor, ptDateKey};
