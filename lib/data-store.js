'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');

const seedDir = path.join(__dirname, '..', 'data');
const seedFiles = ['ledger.json', 'meta.json', 'agy-ledger.json', 'claude-ledger.json'];
const dataDir = () => path.resolve(process.env.DATA_DIR || seedDir);
const dataFile = name => path.join(dataDir(), name);
const healthFile = tracker => `ingest-${tracker}.json`;
const lockTimeoutMs = 5000;
const waitForLock = `
import fcntl, os, sys, time

parent = int(sys.argv[1])
deadline = time.monotonic() + int(sys.argv[2]) / 1000
while time.monotonic() < deadline:
    if os.getppid() != parent:
        sys.exit(1)
    try:
        fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(0)
    except BlockingIOError:
        time.sleep(0.05)
sys.exit("timed out waiting for the shared write lock")
`;

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function atomicWrite(file, data, createOnly = false) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, data, {flag: 'wx', mode: 0o644});
    if (createOnly) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function writeJson(name, value) {
  atomicWrite(dataFile(name), JSON.stringify(value, null, 1) + '\n');
}

function initializeDataDir() {
  const dir = dataDir();
  if (dir === seedDir) return;
  fs.mkdirSync(dir, {recursive: true});
  if (seedFiles.every(name => fs.existsSync(dataFile(name)))) return;
  lockData('initialize', () => {
    for (const name of seedFiles) {
      if (fs.existsSync(dataFile(name))) continue;
      let bytes;
      try { bytes = fs.readFileSync(path.join(seedDir, name)); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      // A hard link publishes the whole seed without replacing a racing writer's file.
      try { atomicWrite(dataFile(name), bytes, true); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  });
}

function lockData(tracker, write) {
  // The helper locks the inherited open file description, which Node owns until close or exit.
  const fd = fs.openSync(dataFile('.write.lock'), 'a', 0o644);
  try {
    const linux = process.platform === 'linux';
    const [command, args] = linux
      ? ['flock', ['-x', '3']]
      : ['python3', ['-c', waitForLock, String(process.pid), String(lockTimeoutMs)]];
    const result = spawnSync(command, args, {
      stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8',
      timeout: linux ? lockTimeoutMs : lockTimeoutMs + 500, killSignal: 'SIGKILL',
    });
    if (result.error) throw new Error(`${tracker} data write lock: ${result.error.message}`, {cause: result.error});
    if (result.status !== 0) throw new Error(`${tracker} data write lock: ${result.stderr.trim() || result.signal || result.status}`);
    // Only synchronous disk updates belong here.
    return write();
  } finally {
    fs.closeSync(fd);
  }
}

async function withDataLock(tracker, write) {
  return lockData(tracker, write);
}

const lastGood = new Map();
function readRuntime(name, valid, fallback) {
  const file = dataFile(name);
  try {
    const value = readJson(file);
    if (valid(value)) {
      lastGood.set(file, value);
      return value;
    }
  } catch { /* Continue serving the last valid snapshot. */ }
  if (lastGood.has(file)) return lastGood.get(file);
  if (dataDir() !== seedDir && seedFiles.includes(name)) {
    try {
      const seed = readJson(path.join(seedDir, name));
      if (valid(seed)) return seed;
    } catch { /* A missing or unreadable seed can also fall back to the empty dataset. */ }
  }
  return fallback;
}

module.exports = {dataFile, healthFile, initializeDataDir, readJson, readRuntime, withDataLock, writeJson};
