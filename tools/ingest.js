#!/usr/bin/env node
/**
 * Ingest — the only part of the project that talks to the outside world.
 *
 * The site itself never calls a third party: it serves whatever is inside
 * `data/`. This script keeps `data/ledger.json` and `data/meta.json` current,
 * running outside the request path (on a scheduled GitHub Actions runner or
 * manually on a local machine).
 *
 * Sources:
 *   - `--source timeline` (default): fetches public X-backed events from the
 *     configured timeline JSON endpoint (`--timeline-url`), filtering out any
 *     non-public/observed entries and validating every X status URL.
 *   - `--source x`: local/manual fallback that parses Tibo's public X profile
 *     HTML (`--profile https://x.com/thsottiaux`).
 *
 * Usage:
 *   node tools/ingest.js                   # dry run against timeline
 *   node tools/ingest.js --apply           # write data/ledger.json & data/meta.json
 *   node tools/ingest.js --source x        # fallback dry run against X HTML
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LEDGER_PATH = path.join(ROOT, 'data', 'ledger.json');
const META_PATH = path.join(ROOT, 'data', 'meta.json');
const DEFAULT_TIMELINE_URL = process.env.INGEST_TIMELINE_URL || 'https://codex-reset.com/api/timeline';
const DEFAULT_PROFILE = 'https://x.com/thsottiaux';
const DEFAULT_SOURCES = Object.freeze([
  { label: 'Tibo 的公开帖子（X / @thsottiaux）', url: 'https://x.com/thsottiaux' },
]);
const META_NOTES = '本站台账由定时任务根据公开 X 原帖自动同步并写入仓库，站点运行时不调用任何第三方接口。';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

const DAY_WINDOW_18H_MS = 18 * 3_600_000;
const PROMOTE_WINDOW_72H_MS = 72 * 3_600_000;
const FORBIDDEN_QUOTE = /codex-reset\.com|monitoring accounts?/i;
const VALID_X_STATUS = /^https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+$/;

/* ------------------------------------------------------------------- utils */

function ptDate(iso) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

function parseIso(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeXUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const cleaned = rawUrl
    .trim()
    .replace(/^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\//i, 'https://x.com/')
    .split(/[?#]/)[0];
  return VALID_X_STATUS.test(cleaned) ? cleaned : null;
}

function statusId(url) {
  return /\/status\/(\d+)/.exec(String(url ?? ''))?.[1] ?? null;
}

function sanitizeQuote(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/https?:\/\/t\.co\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned || FORBIDDEN_QUOTE.test(cleaned)) return null;
  return cleaned.slice(0, 400);
}

function nextId(events, kind) {
  const prefix = kind === 'banked' ? 'b' : 'r';
  const numbers = events
    .filter((event) => event.kind === kind)
    .map((event) => Number(String(event.id).replace(/\D/g, '')))
    .filter(Number.isFinite);
  return `${prefix}${String((numbers.length ? Math.max(...numbers) : 0) + 1).padStart(3, '0')}`;
}

/* ---------------------------------------------------------- timeline source */

async function fetchTimeline(url) {
  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      accept: 'application/json',
      'cache-control': 'no-cache',
    },
    signal: AbortSignal.timeout(15_000),
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`timeline fetch failed: HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.events) || payload.events.length < 20) {
    throw new Error(`timeline payload unexpected (events: ${Array.isArray(payload?.events) ? payload.events.length : 'missing'})`);
  }
  return payload;
}

function normalizeTimelineEvents(payload) {
  const rows = Array.isArray(payload?.events) ? payload.events : [];
  const candidates = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.source === 'observed' || row.preview === true) continue;

    const sourceUrl = normalizeXUrl(row.url);
    if (!sourceUrl) continue;

    const isBanked = row.type === 'credits' || row.reset_kind === 'banked' || row.banked_grant === true;
    const isReset = row.type === 'reset';
    if (!isBanked && !isReset) continue;

    const announcedAt = parseIso(row.announced_at) || parseIso(row.effective_at) || parseIso(row.observed_at);
    if (!announcedAt) continue;

    const effectiveAt = parseIso(row.effective_at);
    const at = effectiveAt || announcedAt;

    const quote = sanitizeQuote(row.text || row.summary || '');
    if (quote === null) continue;

    candidates.push({
      kind: isBanked ? 'banked' : 'reset',
      at,
      announced_at: announcedAt,
      effective_at: effectiveAt,
      state: row.confirmed === true ? 'confirmed' : 'announced',
      quote,
      source_url: sourceUrl,
      evidence: 'public',
      date: ptDate(at),
    });
  }
  return candidates;
}

/* --------------------------------------------------------- fallback X source */

async function fetchProfile(url) {
  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en-US,en;q=0.9',
      'cache-control': 'no-cache',
    },
    signal: AbortSignal.timeout(15_000),
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`profile fetch failed: HTTP ${response.status}`);
  const html = await response.text();
  if (html.length < 10_000) throw new Error(`profile fetch returned only ${html.length} bytes`);
  return html;
}

/** The page embeds the timeline as a doubly-escaped JSON blob. */
function decodePayload(html) {
  return html.replace(/\\\\"/g, '"').replace(/\\"/g, '"');
}

function extractTweets(html, limit = 40) {
  const text = decodePayload(html);
  const chunks = text.split('"TimelineTweet"').slice(1);
  const tweets = [];
  const seen = new Set();
  for (const chunk of chunks) {
    const id = /"rest_id":"(\d+)"/.exec(chunk)?.[1];
    const created = /"created_at_ms":(\d+)/.exec(chunk)?.[1];
    const raw = /"full_text":"((?:[^"\\]|\\.)*)"/.exec(chunk)?.[1];
    if (!id || !created || !raw || seen.has(id)) continue;
    let body = raw;
    try {
      body = JSON.parse(`"${raw}"`);
    } catch {
      /* keep the raw text */
    }
    const screen = /"screen_name":"([^"]+)"/.exec(chunk)?.[1] ?? null;
    seen.add(id);
    tweets.push({
      id,
      at: new Date(Number(created)).toISOString(),
      text: body.replace(/https?:\/\/t\.co\/\S+/g, '').replace(/\s+/g, ' ').trim(),
      author: screen,
      url: `https://x.com/thsottiaux/status/${id}`,
    });
  }
  tweets.sort((a, b) => b.at.localeCompare(a.at));
  return tweets.slice(0, limit);
}

const FUTURE = /(will|coming|tomorrow|tonight|by eod|later today|within the next|next two days|heads up|soon\b|stay tuned)/i;
const PAST = /(we (?:have )?reset|has been reset|have been reset|reset is live|resets? (?:has|have) landed|landed|just reset|is out now|is live|reset everyone|reset all|is online)/i;
const RESET_WORD = /\breset(s|ting)?\b|limit reset|reset day/i;
const BANKED_WORD = /banked|stored reset/i;
const EXPLICIT_RESET_ANNOUNCEMENT = /\b(?:global\s+reset|usage\s+(?:limit\s+)?reset|rate\s+limit\s+reset|resetting\s+(?:usage\s+)?limits)\b/i;

/**
 * Classifies a public X post into `{ kind, state, reason }` or null.
 * Clear future global reset announcements become `announced` so they can
 * later be promoted to `confirmed` when the landing post arrives.
 */
function classifyXPost(tweet) {
  const text = tweet?.text;
  if (!text) return null;
  const banked = BANKED_WORD.test(text);
  const reset = RESET_WORD.test(text);
  if (!banked && !reset) return null;

  const bare = /^(?:roundup of )?day \d+\s*\/\s*(?:reset|le limit reset)\b/i.test(text) || /^le limit reset$/i.test(text);
  const future = FUTURE.test(text);
  const past = PAST.test(text) || bare;

  if (banked) {
    if (future && !past) return { kind: 'banked', state: 'announced', reason: 'banked grant announced' };
    return { kind: 'banked', state: 'confirmed', reason: 'banked grant' };
  }

  if (past) return { kind: 'reset', state: 'confirmed', reason: 'reset announced as landed' };
  if (future) {
    if (EXPLICIT_RESET_ANNOUNCEMENT.test(text)) {
      return { kind: 'reset', state: 'announced', reason: 'explicit global reset announcement' };
    }
    return null;
  }
  return { kind: 'reset', state: 'announced', reason: 'reset claim' };
}

function normalizeXPosts(tweets) {
  const candidates = [];
  for (const tweet of tweets) {
    const verdict = classifyXPost(tweet);
    if (!verdict) continue;
    const quote = sanitizeQuote(tweet.text);
    if (quote === null) continue;
    const sourceUrl = normalizeXUrl(tweet.url);
    if (!sourceUrl) continue;
    const at = parseIso(tweet.at);
    if (!at) continue;
    candidates.push({
      kind: verdict.kind,
      at,
      announced_at: at,
      effective_at: null,
      state: verdict.state,
      quote,
      source_url: sourceUrl,
      evidence: 'public',
      date: ptDate(at),
    });
  }
  return candidates;
}

/* --------------------------------------------------------------- reconcile */

function promoteRow(target, candidate) {
  target.state = 'confirmed';
  if (!target.announced_at) target.announced_at = candidate.announced_at || candidate.at;
  const nextAt = candidate.effective_at || candidate.at || target.at;
  if (candidate.effective_at !== null && candidate.effective_at !== undefined) {
    target.effective_at = candidate.effective_at;
  }
  target.at = nextAt;
  target.date = ptDate(nextAt);
  if (candidate.source_url) target.source_url = candidate.source_url;
  if (candidate.quote) target.quote = candidate.quote;
}

function plan(ledger, rawCandidates, { now = Date.now(), heartbeatHours = 48, forceTouch = false } = {}) {
  const persisted = (Array.isArray(ledger?.events) ? ledger.events : []).map((row) => ({ ...row }));
  const persistedSet = new Set(persisted);
  const additions = [];
  const upgraded = [];
  const touched = [];
  const seenUpgraded = new Set();
  const seenTouched = new Set();

  const sorted = rawCandidates.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const allRows = () => [...persisted, ...additions];

  const markUpgraded = (row, reason) => {
    if (!persistedSet.has(row) || seenUpgraded.has(row.id)) return;
    seenUpgraded.add(row.id);
    upgraded.push({ id: row.id, at: row.at, kind: row.kind, reason, quote: row.quote });
  };

  const markTouched = (row, reason) => {
    if (!persistedSet.has(row) || seenTouched.has(row.id) || seenUpgraded.has(row.id)) return;
    seenTouched.add(row.id);
    touched.push({ id: row.id, at: row.at, kind: row.kind, reason });
  };

  for (const candidate of sorted) {
    const candidateMs = Date.parse(candidate.at);
    if (!Number.isFinite(candidateMs)) continue;
    const candidateStatus = statusId(candidate.source_url);
    const pool = allRows();

    // 1. Exact status ID match
    const byStatus = candidateStatus
      ? pool.find((row) => statusId(row.source_url) === candidateStatus)
      : null;
    if (byStatus) {
      if (byStatus.state === 'announced' && candidate.state === 'confirmed') {
        promoteRow(byStatus, candidate);
        markUpgraded(byStatus, 'same-status confirmed');
      } else if (byStatus.effective_at === null && candidate.effective_at !== null) {
        byStatus.effective_at = candidate.effective_at;
        byStatus.at = candidate.effective_at;
        byStatus.date = ptDate(candidate.effective_at);
        markTouched(byStatus, 'effective_at backfilled');
      } else if ((!byStatus.quote || !byStatus.source_url) && (candidate.quote || candidate.source_url)) {
        if (!byStatus.quote && candidate.quote) byStatus.quote = candidate.quote;
        if (!byStatus.source_url && candidate.source_url) byStatus.source_url = candidate.source_url;
        markTouched(byStatus, 'metadata backfilled');
      }
      continue;
    }

    // 2. Pending promotion match (announced -> confirmed within 72h)
    if (candidate.state === 'confirmed') {
      const pendingMatch = pool.find((row) => {
        if (row.kind !== candidate.kind || row.state !== 'announced') return false;
        const rowMs = Date.parse(row.at);
        return Number.isFinite(rowMs) && candidateMs >= rowMs && candidateMs - rowMs <= PROMOTE_WINDOW_72H_MS;
      });
      if (pendingMatch) {
        promoteRow(pendingMatch, candidate);
        markUpgraded(pendingMatch, 'promoted from announced');
        continue;
      }
    }

    // 3. Same-wave 18h dedup match
    const waveMatch = pool.find((row) => {
      if (row.kind !== candidate.kind) return false;
      const rowMs = Date.parse(row.at);
      return Number.isFinite(rowMs) && Math.abs(candidateMs - rowMs) <= DAY_WINDOW_18H_MS;
    });
    if (waveMatch) {
      if (waveMatch.state === 'announced' && candidate.state === 'confirmed') {
        promoteRow(waveMatch, candidate);
        markUpgraded(waveMatch, 'promoted within 18h wave');
      } else if (!persistedSet.has(waveMatch)) {
        // Same-batch addition collapse: keep earliest announced_at, later confirmation
        // timestamp/source_url, and the longer/more informative quote.
        const prevAnnouncedMs = Date.parse(waveMatch.announced_at || waveMatch.at);
        const candAnnouncedMs = Date.parse(candidate.announced_at || candidate.at);
        if (Number.isFinite(candAnnouncedMs) && (!Number.isFinite(prevAnnouncedMs) || candAnnouncedMs < prevAnnouncedMs)) {
          waveMatch.announced_at = candidate.announced_at || candidate.at;
        }
        const prevAtMs = Date.parse(waveMatch.at);
        if (!Number.isFinite(prevAtMs) || candidateMs >= prevAtMs) {
          waveMatch.at = candidate.at;
          waveMatch.date = ptDate(candidate.at);
          if (candidate.effective_at) waveMatch.effective_at = candidate.effective_at;
          if (candidate.source_url) waveMatch.source_url = candidate.source_url;
        }
        if (candidate.state === 'confirmed') waveMatch.state = 'confirmed';
        if ((candidate.quote || '').length > (waveMatch.quote || '').length) {
          waveMatch.quote = candidate.quote;
        }
      } else if ((!waveMatch.quote || !waveMatch.source_url) && (candidate.quote || candidate.source_url)) {
        if (!waveMatch.quote && candidate.quote) waveMatch.quote = candidate.quote;
        if (!waveMatch.source_url && candidate.source_url) waveMatch.source_url = candidate.source_url;
        markTouched(waveMatch, 'metadata backfilled');
      }
      continue;
    }

    // 4. New event
    additions.push({
      ...candidate,
      id: nextId(pool, candidate.kind),
    });
  }

  const events = [...persisted, ...additions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const updatedMs = Date.parse(ledger?.updated_at || '');
  const ageMs = Number.isFinite(updatedMs) ? now - updatedMs : Infinity;
  const needsHeartbeat = Boolean(forceTouch) || !Number.isFinite(updatedMs) || ageMs >= heartbeatHours * 3_600_000;

  return {
    additions,
    upgraded,
    touched,
    needsHeartbeat,
    events,
  };
}

function buildMeta(prevMeta, nextLedger) {
  const events = Array.isArray(nextLedger?.events) ? nextLedger.events : [];
  const confirmedResets = events.filter((event) => event.kind === 'reset' && event.state === 'confirmed');
  const banked = events.filter((event) => event.kind === 'banked');
  const lastConfirmed = confirmedResets[confirmedResets.length - 1] ?? null;
  const lastAny = events[events.length - 1] ?? null;

  return {
    schema: Number.isFinite(prevMeta?.schema) ? prevMeta.schema : 1,
    updated_at: nextLedger.updated_at,
    coverage: {
      first_event: events[0]?.at ?? null,
      last_event: (lastConfirmed || lastAny)?.at ?? null,
      resets: confirmedResets.length,
      banked: banked.length,
    },
    sources: Array.isArray(prevMeta?.sources) && prevMeta.sources.length ? prevMeta.sources : DEFAULT_SOURCES,
    notes: META_NOTES,
  };
}

/* --------------------------------------------------------------------- CLI */

function loadJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function main() {
  const args = process.argv.slice(2);
  const has = (flag) => args.includes(flag);
  const readArg = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };

  const source = readArg('--source', 'timeline');
  const timelineUrl = readArg('--timeline-url', DEFAULT_TIMELINE_URL);
  const profile = readArg('--profile', DEFAULT_PROFILE);
  const apply = has('--apply');
  const forceTouch = has('--force-touch');
  const heartbeatHours = Number(readArg('--heartbeat-hours', '48'));
  const limit = Number(readArg('--limit', '40'));

  let candidates = [];
  let sourceMeta = {};
  if (source === 'x') {
    const html = await fetchProfile(profile);
    const tweets = extractTweets(html, limit);
    if (!tweets.length) throw new Error('no tweets parsed — X page shape may have changed');
    candidates = normalizeXPosts(tweets);
    sourceMeta = { source: 'x', profile, parsed: tweets.length, candidates: candidates.length };
  } else if (source === 'timeline') {
    const payload = await fetchTimeline(timelineUrl);
    candidates = normalizeTimelineEvents(payload);
    if (!candidates.length) throw new Error('no public X-backed events found in timeline payload');
    sourceMeta = {
      source: 'timeline',
      timeline_updated_at: payload.updated_at ?? null,
      raw_events: payload.events.length,
      candidates: candidates.length,
    };
  } else {
    throw new Error(`unknown --source: ${source}`);
  }

  const now = Date.now();
  const ledger = loadJson(LEDGER_PATH, { schema: 1, updated_at: null, timezone: 'UTC', events: [] });
  const prevMeta = loadJson(META_PATH, {});
  const result = plan(ledger, candidates, { now, heartbeatHours, forceTouch });

  const hasEventChanges = result.additions.length > 0 || result.upgraded.length > 0 || result.touched.length > 0;
  const nextUpdatedAt = (hasEventChanges || result.needsHeartbeat)
    ? new Date(now).toISOString()
    : ledger.updated_at;
  const nextLedger = {
    ...ledger,
    updated_at: nextUpdatedAt,
    events: result.events,
  };
  const nextMeta = buildMeta(prevMeta, nextLedger);
  const metaChanged = JSON.stringify(prevMeta) !== JSON.stringify(nextMeta);
  const shouldWrite = hasEventChanges || result.needsHeartbeat || metaChanged;

  const summary = {
    ...sourceMeta,
    additions: result.additions.length,
    upgraded: result.upgraded.length,
    touched: result.touched.length,
    heartbeat: !hasEventChanges && result.needsHeartbeat,
    meta_changed: metaChanged,
    apply,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  for (const addition of result.additions) {
    process.stdout.write(`+ ${addition.id} ${addition.kind} ${addition.at} ${addition.state} ${addition.quote.slice(0, 90)}\n`);
  }
  for (const upgrade of result.upgraded) {
    process.stdout.write(`^ ${upgrade.id} ${upgrade.kind} ${upgrade.at} confirmed (${upgrade.reason})\n`);
  }
  for (const touch of result.touched) {
    process.stdout.write(`~ ${touch.id} ${touch.kind} ${touch.at} (${touch.reason})\n`);
  }

  if (!apply) {
    process.stdout.write('dry run: pass --apply to write data/ledger.json and data/meta.json\n');
    return;
  }
  if (!shouldWrite) {
    process.stdout.write('ledger and meta already current; nothing written\n');
    return;
  }

  fs.writeFileSync(LEDGER_PATH, `${JSON.stringify(nextLedger, null, 1)}\n`);
  fs.writeFileSync(META_PATH, `${JSON.stringify(nextMeta, null, 1)}\n`);
  process.stdout.write(`wrote ${LEDGER_PATH} (${nextLedger.events.length} events) and ${META_PATH}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`ingest failed: ${error && error.stack ? error.stack : error}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  normalizeTimelineEvents,
  normalizeXPosts,
  sanitizeQuote,
  statusId,
  plan,
  buildMeta,
  classifyXPost,
};
