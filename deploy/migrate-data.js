'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {dataFile, withDataLock, writeJson} = require('../lib/data-store');
const {codexConfirmedAt} = require('../lib/post-time');
const {validCodexLedger, validAgyLedger, validClaudeLedger} = require('../lib/trackers');
const {buildMeta, sameAgyTranslationSource, statusId} = require('../tools/ingest');

const time = value => Date.parse(value) || 0;
const files = ['ledger.json', 'agy-ledger.json', 'meta.json', 'claude-ledger.json'];
const configs = [
  {tracker: 'codex', file: files[0], rows: 'events', valid: validCodexLedger,
    key: row => row.id, published: row => row.state === 'confirmed' || row.kind === 'banked',
    reset: row => row.kind === 'reset' && row.state === 'confirmed',
    date: codexConfirmedAt, link: row => row.quote_source_url || row.source_url,
    sameTranslationSource(a, b) {
      return a.quote === b.quote && a.note === b.note && this.link(a) === this.link(b);
    },
    translations: ['quote_zh', 'quote_en', 'mentioned_times']},
  ...[['agy', files[1], validAgyLedger], ['claude', files[3], validClaudeLedger]].map(([tracker, file, valid]) => ({tracker, file, rows: 'resets', valid,
    key: row => statusId(row.source.url || '') || row.id, published: () => true, reset: () => true,
    date: row => row.announced_at, sameTranslationSource: sameAgyTranslationSource,
    translations: ['text_zh', 'text_en', 'note_zh', 'note_en', 'mentioned_times']})),
];

function readFiles(dir) {
  const values = {};
  for (const name of files) {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file, {throwIfNoEntry: false})) continue;
    if (!fs.statSync(file).isFile()) throw new Error(`Not a regular snapshot file: ${file}`);
    values[name] = fs.readFileSync(file, 'utf8');
  }
  return values;
}

function parseSnapshot(raw, source) {
  return Object.fromEntries(Object.entries(raw).map(([file, bytes]) => {
    const hostLedger = source === 'host' && configs.find(config => config.file === file);
    try {
      const value = JSON.parse(bytes);
      if (hostLedger && !candidate(source, value, hostLedger)) throw new Error('invalid ledger schema');
      return [file, value];
    } catch (error) {
      if (hostLedger) throw new Error(`Invalid existing host ledger ${file}: ${error.message}`, {cause: error});
      console.warn(`Ignoring invalid JSON in ${source}/${file}`);
      return [file, null];
    }
  }));
}

function candidate(source, ledger, config, meta) {
  if (!ledger || !config.valid(ledger)) return null;
  const rows = ledger[config.rows];
  const all = new Map(rows.map(row => [config.key(row), row]));
  if (all.size !== rows.length || all.has(undefined) || all.has(null) || all.has('')) {
    throw new Error(`${config.tracker}: ambiguous record identifiers in ${source}`);
  }
  return {source, ledger, all, updated: time(ledger.updated_at || (config.tracker === 'codex' && meta?.updated_at)),
    published: new Map(rows.filter(config.published).map(row => [config.key(row), row])),
    latest: Math.max(0, ...rows.filter(config.reset).map(row => time(config.date(row))))};
}

function covers(candidate, current, config) {
  // Pending notices are not in published. Keep their live collection history
  // even if a separate archive has a newer reset or has reused the same ID.
  if (config.tracker === 'codex' && candidate !== current) {
    for (const [id, row] of current.all) {
      if (!row.first_collected_at && !row.first_confirmed_at) continue;
      const next = candidate.all.get(id);
      if (!next || next.kind !== row.kind || (row.first_confirmed_at && next.state !== 'confirmed')) return false;
      const posts = [row.source_url, row.quote_source_url].map(statusId).filter(Boolean);
      if (![next.source_url, next.quote_source_url].some(url => posts.includes(statusId(url)))) return false;
    }
  }
  for (const [id, row] of current.published) {
    const next = candidate.published.get(id);
    if (!next) return false;
    if (config.tracker === 'codex') {
      const identity = url => statusId(url) || url;
      const links = [next.source_url, next.quote_source_url].filter(Boolean).map(identity);
      if (row.kind !== next.kind || links.length && config.link(row) && !links.includes(identity(config.link(row)))) return false;
    }
  }
  return true;
}

function choose(config, snapshots) {
  let versions = Object.entries(snapshots).map(([source, files]) => [source, files[config.file]])
    .filter(([, ledger]) => ledger && config.valid(ledger));
  if (config.tracker === 'agy') {
    const state = versions.filter(([source, ledger]) => source !== 'image' && Array.isArray(ledger.withdrawn_reset_ids))
      .sort(([, a], [, b]) => time(b.updated_at) - time(a.updated_at))[0];
    if (state) {
      const withdrawn_reset_ids = state[1].withdrawn_reset_ids;
      const withdrawn = new Set(withdrawn_reset_ids);
      versions = versions.map(([source, ledger]) => [source, {...ledger, withdrawn_reset_ids,
        resets: ledger.resets.filter(row => !withdrawn.has(config.key(row)))}]);
    }
  }
  const candidates = versions.map(([source, ledger]) => candidate(source, ledger, config, snapshots[source]['meta.json']));
  const existing = candidates.filter(value => value.source !== 'image');
  const choices = candidates.filter(value => existing.every(old => covers(value, old, config)));
  if (existing.length && choices.some(value => value.source !== 'image')) {
    // A seed heartbeat alone does not establish that archived data supersedes live data.
    const image = choices.find(value => value.source === 'image');
    if (image && existing.some(old => image.latest < old.latest || image.updated < old.updated ||
      image.latest === old.latest && image.published.size <= old.published.size)) {
      choices.splice(choices.indexOf(image), 1);
    }
  }
  choices.sort((a, b) => b.published.size - a.published.size || b.updated - a.updated);
  const chosen = choices[0];
  if (!chosen) throw new Error(`${config.tracker}: no complete snapshot covers the host and active container histories`);
  const rows = chosen.ledger[config.rows].map(row => {
    const next = {...row};
    if (config.tracker === 'codex') {
      // Only live snapshots can supply these times. A changed quote or a
      // newer archive must not reset them or invent a confirmation time.
      for (const field of ['first_collected_at', 'first_confirmed_at']) {
        const live = existing.find(version => version.all.get(row.id)?.[field]);
        if (live) next[field] = live.all.get(row.id)[field];
        else delete next[field];
      }
    }
    for (const version of candidates.filter(value => value !== chosen)) {
      const previous = version.all.get(config.key(row));
      if (!previous || !config.sameTranslationSource(previous, row)) continue;
      for (const field of config.translations) {
        if (!next[field]?.length && previous[field]?.length) next[field] = previous[field];
      }
    }
    return next;
  });
  return {source: chosen.source, ledger: {...chosen.ledger, [config.rows]: rows}};
}

async function migrate(activeFiles) {
  const hostDir = path.dirname(dataFile(files[0]));
  // Reject damaged ledgers before creating the lock file, then check again under the lock.
  parseSnapshot(readFiles(hostDir), 'host');
  await withDataLock('migration', () => {
    const host = parseSnapshot(readFiles(hostDir), 'host');
    const active = parseSnapshot(activeFiles, 'active container');
    const image = parseSnapshot(readFiles(path.join(__dirname, '..', 'data')), 'image');
    const snapshots = {host, active, image};
    const selected = configs.map(config => ({...config, ...choose(config, snapshots)}));
    for (const {tracker, file, source, ledger} of selected) {
      if (!isDeepStrictEqual(ledger, host[file])) writeJson(file, ledger);
      if (tracker === 'codex') {
        const meta = buildMeta(snapshots[source]['meta.json'] || host['meta.json'] || image['meta.json'], ledger);
        if (!isDeepStrictEqual(meta, host['meta.json'])) writeJson('meta.json', meta);
      }
      console.log(`Runtime data ${tracker}: ${source}`);
    }
  });
}

if (require.main === module) {
  migrate(JSON.parse(fs.readFileSync(0, 'utf8'))).catch(error => {
    console.error(`Runtime data migration failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {migrate, readFiles};
