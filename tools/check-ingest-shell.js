#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-ingest-shell-'));
const commands = path.join(dir, 'commands');
const script = path.join(dir, 'tools/ingest.sh');
const fixture = path.join(dir, 'fixture');
const node = path.join(dir, 'node-fixture');

try {
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.copyFileSync(path.join(__dirname, 'ingest.sh'), script);
  fs.writeFileSync(path.join(dir, 'data/agy-ledger.json'), '{}');
  fs.writeFileSync(fixture, `git() {
  case "$1" in
    diff) test ! -f "$ARCHIVE_FIXTURE/dirty";;
    ls-files) return 0;;
    pull|add|commit|push)
      printf '%s\\n' "$1" >> "$ARCHIVE_FIXTURE/commands"
      if [ "$1" = push ]; then rm "$ARCHIVE_FIXTURE/dirty"; fi;;
    *) return 2;;
  esac
}
mkdir() { command mkdir "$ARCHIVE_FIXTURE/lock"; }
rmdir() { command rmdir "$ARCHIVE_FIXTURE/lock"; }
osascript() { return 0; }
`);
  fs.writeFileSync(node, `#!/usr/bin/env bash
set -eu
case "$1" in
  tools/ingest.js)
    printf 'ingest\\n' >> "$ARCHIVE_FIXTURE/commands"
    if [ "$PARTIAL" = 1 ]; then
      printf '{"events":[{"id":"successful-source"}]}\\n' > "$DATA_DIR/ledger.json"
      touch "$ARCHIVE_FIXTURE/dirty"
      exit 1
    fi;;
  tools/check.js)
    grep -q successful-source data/ledger.json
    printf 'check\\n' >> "$ARCHIVE_FIXTURE/commands";;
  *) exit 2;;
esac
`, {mode: 0o755});
  function run(partial) {
    return spawnSync('bash', [script], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env, BASH_ENV: fixture, ARCHIVE_FIXTURE: dir, CODEX_RESET_NODE: node,
        CODEX_RESET_PROXY: 'http://127.0.0.1:0', PARTIAL: String(partial),
      },
    });
  }
  const partial = run(1);
  assert.equal(partial.status, 1, partial.stderr);
  assert.match(partial.stdout, /archive pushed[\s\S]*ingest reported a failure/);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'pull\ningest\ncheck\nadd\ncommit\npush\n');
  const next = run(0);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.match(next.stdout, /ledger and meta already current/);
  assert.equal(fs.readFileSync(commands, 'utf8'), 'pull\ningest\ncheck\nadd\ncommit\npush\npull\ningest\n');
  console.log('PASS: manual ingest checks and archives partial success, reports source failure, and allows the next run');
} finally {
  fs.rmSync(dir, {recursive: true, force: true});
}
