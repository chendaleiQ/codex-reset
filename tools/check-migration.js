#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {migrate, readFiles} = require('../deploy/migrate-data');
const {dataFile, readJson, writeJson} = require('../lib/data-store');
const {codexConfirmedAt} = require('../lib/post-time');
const {statusId} = require('./ingest');

const seedDir = path.join(__dirname, '..', 'data');
const codex = readJson(path.join(seedDir, 'ledger.json'));
const agy = readJson(path.join(seedDir, 'agy-ledger.json'));
const next = new Date(Math.max(Date.now(), ...codex.events.map(row => Date.parse(codexConfirmedAt(row))),
  Date.parse(codex.updated_at), Date.parse(agy.updated_at)) + 86_400_000).toISOString();
const newer = new Date(Date.parse(next) + 86_400_000).toISOString();
const event = {
  id: 'r-migration-fixture', kind: 'reset', state: 'confirmed', at: next, announced_at: next,
  quote: 'Fixture reset', quote_zh: 'fixture translation',
  source_url: 'https://x.com/thsottiaux/status/700001', quote_source_url: 'https://x.com/thsottiaux/status/700001',
};
const active = {...codex, updated_at: next, events: [...codex.events, event]};
const exportActive = (codex, agy) => ({'ledger.json': JSON.stringify(codex), 'agy-ledger.json': JSON.stringify(agy)});

async function checkMigration() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-migration-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = tmp;
  try {
    const localAgy = {...agy, updated_at: next, resets: agy.resets.map((row, i) =>
      i === 0 ? {...row, text_zh: 'fixture host translation'} : row)};
    writeJson('agy-ledger.json', localAgy);
    await migrate(exportActive(active, {...agy, resets: agy.resets.slice(1)}));
    assert.deepEqual(readJson(dataFile('ledger.json')), active, 'use the active slot when the host Codex ledger is absent');
    assert.deepEqual(readJson(dataFile('agy-ledger.json')), localAgy, 'retain the most complete AGY host snapshot');
    assert.equal(readJson(dataFile('meta.json')).coverage.last_event, next);

    const stamps = {first_collected_at: next, first_confirmed_at: newer};
    const collected = {...event, ...stamps};
    const pending = {...event, state: 'announced', first_collected_at: next};
    const withEvent = row => ({...active, events: [...codex.events, row]});
    const updated = {...active, updated_at: newer, events: [...codex.events, {...event, quote: 'Updated reset'}]};
    writeJson('ledger.json', withEvent(collected));
    await migrate(exportActive(updated, agy));
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), {...updated.events.at(-1), ...stamps},
      'host collection times survive a changed quote in a newer active export');
    writeJson('ledger.json', updated);
    await migrate(exportActive(withEvent(collected), agy));
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), {...updated.events.at(-1), ...stamps},
      'an active export can preserve collection times when the host lacks them');
    writeJson('ledger.json', withEvent(pending));
    await migrate(exportActive(updated, agy));
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), {...updated.events.at(-1), first_collected_at: next},
      'a snapshot upgrade cannot establish the first confirmation time');
    const reusedId = {...event, source_url: 'https://x.com/thsottiaux/status/700003', quote_source_url: null};
    writeJson('ledger.json', withEvent(pending));
    await assert.rejects(migrate(exportActive(withEvent(reusedId), agy)), /no complete snapshot/);
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), pending,
      'do not transfer a pending notice timestamp to another post with the same ID');

    const stampedSeedRow = {...codex.events[0], first_confirmed_at: next};
    writeJson('ledger.json', {...codex, updated_at: stampedSeedRow.at, events: [stampedSeedRow]});
    await migrate({});
    const fromImage = readJson(dataFile('ledger.json'));
    assert.equal(fromImage.events.length, codex.events.length);
    assert.deepEqual(fromImage.events[0], stampedSeedRow, 'image migration keeps confirmation-only live evidence');

    const partial = {...codex, updated_at: newer, events: [{...codex.events[0], quote_zh: 'fixture preserved host translation'}]};
    writeJson('ledger.json', partial);
    const activeWithoutTranslation = {...active, events: active.events.map((row, index) =>
      index === 0 ? {...row, quote_zh: null} : row)};
    await migrate(exportActive(activeWithoutTranslation, agy));
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), event, 'an incomplete host heartbeat cannot win');
    assert.equal(readJson(dataFile('ledger.json')).events[0].quote_zh,
      'fixture preserved host translation');

    const correctedAt = new Date(Date.parse(next) - 3_600_000).toISOString();
    const corrected = {...active, updated_at: newer,
      events: [...codex.events, {...event, at: correctedAt, effective_at: correctedAt}]};
    writeJson('ledger.json', corrected);
    await migrate(exportActive(active, agy));
    assert.deepEqual(readJson(dataFile('ledger.json')).events.at(-1), corrected.events.at(-1),
      'a stale active export cannot undo a newer on-disk correction to the same reset');

    const [firstAgy, secondAgy, ...otherAgy] = agy.resets;
    const previousLimit = {text_zh: 'fixture translated text', note_zh: '额度为 50', note_en: 'Limit: 50',
      mentioned_times: [{raw: '50'}]};
    const untranslated = {text_zh: null, text_en: null, note_zh: null, note_en: null, mentioned_times: null};
    const editedAgy = {...agy, updated_at: newer, resets: [
      {...firstAgy, text: 'Fixture reset', note: '', limit_change: 'Limit: 100', ...untranslated},
      {...secondAgy, text: 'Unchanged fixture reset', note: 'Limit: 50', ...untranslated},
      ...otherAgy,
    ]};
    writeJson('agy-ledger.json', editedAgy);
    await migrate(exportActive(active, {...agy, resets: [
      {...firstAgy, text: 'Fixture reset', note: '', limit_change: 'Limit: 50', ...previousLimit},
      {...secondAgy, text: 'Unchanged fixture reset', note: '', limit_change: 'Limit: 50', ...previousLimit},
      ...otherAgy,
    ]}));
    const [editedReset, sameReset] = readJson(dataFile('agy-ledger.json')).resets;
    assert.deepEqual(editedReset, editedAgy.resets[0], 'a changed limit_change invalidates translations from the other snapshot');
    assert.equal(sameReset.note_zh, previousLimit.note_zh, 'the same displayed note can still recover a translation');

    const lastAgy = localAgy.resets.at(-1);
    const agyId = statusId(lastAgy.source.url) || lastAgy.id;
    const withdrawn = {...localAgy, withdrawn_reset_ids: [agyId], resets: localAgy.resets.slice(0, -1)};
    writeJson('agy-ledger.json', withdrawn);
    await migrate(exportActive(active, {...agy, updated_at: newer}));
    const ledger = readJson(dataFile('agy-ledger.json'));
    assert.deepEqual(ledger.withdrawn_reset_ids, [agyId]);
    assert.equal(ledger.resets.length, withdrawn.resets.length, 'a newer timestamp cannot revive a withdrawn reset');
    assert.equal(ledger.resets.some(row => row.id === lastAgy.id), false);

    const conflicting = {...active, events: [...codex.events, {...event,
      source_url: 'https://x.com/thsottiaux/status/700002', quote_source_url: 'https://x.com/thsottiaux/status/700002'}]};
    const beforeConflict = readFiles(tmp);
    await assert.rejects(migrate(exportActive(conflicting, agy)), /no complete snapshot/);
    assert.deepEqual(readFiles(tmp), beforeConflict, 'validate both trackers before changing either one');

    const directoryBytes = () => Object.fromEntries(fs.readdirSync(tmp).map(name => [name, fs.readFileSync(dataFile(name))]));
    const damagedCodex = change => JSON.stringify({...corrected, events: [...codex.events, {...event, ...change}]});
    const damagedAgy = change => JSON.stringify({...agy, resets: [{...agy.resets[0], ...change}, ...agy.resets.slice(1)]});
    fs.unlinkSync(dataFile('.write.lock'));
    for (const [file, bytes] of [
      ['ledger.json', '{invalid JSON\n'],
      ['ledger.json', '{"events":[null]}\n'],
      ['ledger.json', damagedCodex({state: 'corrupt'})],
      ['ledger.json', damagedCodex({kind: 'corrupt'})],
      ['agy-ledger.json', 'null\n'],
      ['agy-ledger.json', '{"resets":[{"text":"missing dates and source"}]}\n'],
      ['agy-ledger.json', damagedAgy({kind: 'corrupt'})],
      ['agy-ledger.json', damagedAgy({trigger: 'corrupt'})],
      ['agy-ledger.json', damagedAgy({sources: [{...firstAgy.source, role: 'corrupt'}]})],
    ]) {
      for (const [name, original] of Object.entries(beforeConflict)) fs.writeFileSync(dataFile(name), original);
      fs.writeFileSync(dataFile(file), bytes);
      const before = directoryBytes();
      const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'deploy', 'migrate-data.js')], {
        input: JSON.stringify(exportActive(corrected, {...agy, updated_at: newer})), encoding: 'utf8', timeout: 10_000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.stderr.includes('Invalid existing host ledger ' + file), result.stderr);
      assert.deepEqual(directoryBytes(), before, `preserve all files when ${file} is damaged`);
    }
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(tmp, {recursive: true, force: true});
  }
  console.log('PASS: runtime migration preserves history, matching translations and withdrawals, and leaves damaged host ledgers intact');
}

checkMigration().catch(error => { console.error(error); process.exitCode = 1; });
