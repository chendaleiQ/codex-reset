'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { TRACKER_IDS } = require('./trackers');

const file = () => path.join(process.env.STATE_DIR || path.join(__dirname, '..', 'state'), 'pleas.json');
const fail = (status, code) => Object.assign(new Error(code), {status, code});

function read() {
  try {
    const store = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (store.version !== 1 || !store.counts || typeof store.counts !== 'object' ||
        Array.isArray(store.counts) || !Object.values(store.counts).every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('invalid store');
    }
    return store;
  } catch (err) {
    if (err.code === 'ENOENT') return {version: 1, counts: {}, updated_at: null};
    throw fail(503, 'storage_unavailable');
  }
}

function get(tracker, epoch, mode) {
  if (!TRACKER_IDS.includes(tracker)) throw fail(400, 'invalid_tracker');
  let count = 0, writable = true;
  try {
    count = read().counts[`${tracker}:${epoch}`] || 0;
    let parent = path.dirname(file());
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    if (!fs.statSync(parent).isDirectory()) throw new Error('not a directory');
    fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    writable = false;
  }
  return {tracker, epoch, mode, count, writable};
}

function increment(tracker, epoch, n, mode) {
  if (!TRACKER_IDS.includes(tracker)) throw fail(400, 'invalid_tracker');
  if (!Number.isInteger(n) || n <= 0) throw fail(400, 'invalid_count');
  const target = file();
  const temp = target + '.' + process.pid + '.tmp';
  const key = `${tracker}:${epoch}`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const store = read();
    const count = (store.counts[key] || 0) + Math.min(n, 20);
    if (!Number.isSafeInteger(count)) throw fail(503, 'storage_unavailable');
    store.counts[key] = count;
    store.updated_at = new Date().toISOString();
    fs.writeFileSync(temp, JSON.stringify(store) + '\n', {mode: 0o600});
    fs.renameSync(temp, target);
    return {tracker, epoch, mode, count, writable: true};
  } catch {
    try { fs.unlinkSync(temp); } catch {}
    throw fail(503, 'storage_unavailable');
  }
}

module.exports = {get, increment};
