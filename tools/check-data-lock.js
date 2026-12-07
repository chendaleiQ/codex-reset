#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {withDataLock, writeJson} = require('../lib/data-store');

async function worker(tracker) {
  fs.writeSync(1, 'started\n');
  await withDataLock(tracker, () => {
    fs.writeSync(1, 'locked\n');
    if (tracker === 'codex') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
    else writeJson('ingest-agy.json', {last_success_at: 'fixture'});
  });
}

async function checkLock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-lock-'));
  const children = [];
  function run(tracker) {
    const child = spawn(process.execPath, [__filename, tracker], {
      env: {...process.env, DATA_DIR: dir}, stdio: ['ignore', 'pipe', 'inherit'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    const closed = once(child, 'close');
    children.push({child, closed});
    return {child, closed, output: () => output};
  }
  async function waitFor(inspect, message) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const result = inspect();
      if (result) return result;
      await delay(10);
    }
    assert.fail(message);
  }
  function processes() {
    return execFileSync('ps', ['-axo', 'pid=,ppid=,stat='], {encoding: 'utf8'}).trim().split('\n')
      .map(line => line.trim().split(/\s+/));
  }
  try {
    const holder = run('codex');
    await waitFor(() => holder.output().includes('locked\n'), 'holder acquires the lock');
    if (process.platform === 'darwin') {
      const waiter = run('agy');
      const [helperPid] = await waitFor(
        () => processes().find(([, ppid]) => Number(ppid) === waiter.child.pid),
        'waiting Node process has spawned its lock helper',
      );
      assert.ok(waiter.child.kill('SIGKILL'));
      assert.deepEqual(await waiter.closed, [null, 'SIGKILL']);
      await waitFor(() => !processes().some(([pid, , state]) => pid === helperPid && !state.startsWith('Z')),
        'orphaned macOS helper stops waiting while the lock is held');
      assert.equal(holder.child.exitCode, null);
      assert.equal(holder.child.signalCode, null);
      console.log('PASS: macOS lock helper exits while the original holder is still alive after its parent is killed');
    }
    const writer = run('agy');
    await waitFor(() => writer.output().includes('started\n'), 'next writer starts');
    const target = path.join(dir, 'ingest-agy.json');
    await delay(150);
    assert.ok(!writer.output().includes('locked\n'), 'different trackers share the same lock');
    assert.ok(!fs.existsSync(target));
    assert.ok(holder.child.kill('SIGKILL'));
    assert.deepEqual(await holder.closed, [null, 'SIGKILL']);
    await waitFor(() => writer.output().includes('locked\n'), 'next writer acquires the lock after SIGKILL');
    assert.deepEqual(await writer.closed, [0, null]);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), {last_success_at: 'fixture'});
    assert.ok(fs.statSync(path.join(dir, '.write.lock')).isFile(), 'the lock inode survives between writers');
    console.log(`PASS: ${process.platform} shared lock excludes a writer, then releases on SIGKILL`);
  } finally {
    for (const {child} of children) child.kill('SIGKILL');
    await Promise.allSettled(children.map(({closed}) => closed));
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

(process.argv[2] ? worker(process.argv[2]) : checkLock())
  .catch(error => { console.error(error); process.exitCode = 1; });
