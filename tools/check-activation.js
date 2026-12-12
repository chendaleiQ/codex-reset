#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-activation-'));
const old = '20261206T120000Z-123456789abc';
const previous = '20261205T120000Z-3456789abcde';
const release = '20261207T120000Z-23456789abcd';
const app = path.join(tmp, 'app');
const deploy = path.join(app, 'releases', release, 'deploy');
const bin = path.join(tmp, 'bin');
const units = path.join(tmp, 'units');
const log = path.join(tmp, 'log');
const systemd = path.join(tmp, 'systemd');
const envFile = path.join(tmp, 'ingest.env');
const initial = {
  'active-proxy.conf': 'proxy_pass http://127.0.0.1:8091;\n',
  'current-slot': 'blue\n', 'previous-slot': 'green\n',
  'current-release': `${old}\n`, 'previous-release': `${previous}\n`, 'current-collector': `${old}\n`,
  'container-blue': `${old}\n`, 'container-green': `${previous}\n`,
};

try {
  for (const dir of [bin, units, systemd, path.join(tmp, 'lock')]) fs.mkdirSync(dir);
  fs.cpSync(path.join(__dirname, '..', 'deploy'), deploy, {recursive: true, filter: file =>
    !path.basename(file).startsWith('.env')});
  function adapt(name, replacements) {
    const file = path.join(deploy, name);
    let script = fs.readFileSync(file, 'utf8');
    for (const [from, to] of replacements) {
      assert.ok(script.includes(from), `${name}: ${from}`);
      script = script.replaceAll(from, to);
    }
    fs.writeFileSync(file, script);
  }
  const root = ['ROOT=/root/codex-reset', `ROOT="${app}"`];
  adapt('activate.sh', [root, ['/run/systemd/system', systemd], ['/run/lock/', tmp + '/lock/'], ['/www/', tmp + '/www/'],
    ['/etc/nginx/', tmp + '/etc/nginx/']]);
  adapt('install-ingest.sh', [root, ['UNITS=/etc/systemd/system', `UNITS="${units}"`],
    ['ENV_FILE=/etc/codex-reset/ingest.env', `ENV_FILE="${envFile}"`], ['/usr/bin/docker', 'docker']]);
  adapt('run-ingest.sh', [root, ['/usr/bin/docker', 'docker']]);
  fs.writeFileSync(path.join(deploy, '..', 'RELEASE.json'), JSON.stringify({id: release, files: {}}));
  for (const [file, contents] of Object.entries(initial)) fs.writeFileSync(path.join(app, file), contents);
  fs.mkdirSync(path.join(app, 'releases', old, 'lib'), {recursive: true});
  fs.writeFileSync(path.join(app, 'releases', old, 'lib', 'data-store.js'), "dataFile('.write.lock')");
  const oldSha = 'a'.repeat(64);
  fs.writeFileSync(path.join(app, 'releases', old, 'RELEASE.json'),
    JSON.stringify({id: old, sha256: oldSha, files: {'lib/trackers.js': '', 'data/agy-ledger.json': ''}}));
  fs.writeFileSync(path.join(tmp, 'resets.json'), JSON.stringify({data: Array(51).fill({})}));

  fs.writeFileSync(path.join(bin, 'mock'), `#!/usr/bin/env bash
set -eu
tool="\${0##*/}"
printf '%s %s\n' "$tool" "$*" >> "$TEST_LOG"
case "$tool" in
  flock) [[ "\${2:-}:\${TEST_SITEMAP_LOCK_FAIL:-0}" != 15:1 ]];;
  chown) ;;
  nginx)
    if [[ "$*" == '-s reload' ]]; then cp "$TEST_APP/active-proxy.conf" "$TEST_APP/loaded-proxy.conf"; fi;;
  id) echo 0;;
  stat) echo "\${TEST_ENV_PERMISSIONS:-600:0}";;
  install)
    case "$1" in
      -d) mkdir -p "\${!#}";;
      -D) shift; mkdir -p "$(dirname "\${!#}")"; /usr/bin/install "$@";;
      *) /usr/bin/install "$@";;
    esac;;
  systemd-run)
    [[ " $* " == *" --property=EnvironmentFile=$TEST_ENV_FILE "* ]]
    [[ " $* " == *" $TEST_APP/data:/app/live-data:ro "* ]]
    [[ " $* " == *" codex-reset:$TEST_RELEASE node tools/ingest.js --no-ai "* ]]
    [[ " $* " != *' --apply '* ]]
    [[ "\${TEST_FETCH_FAIL:-0}" == 0 ]];;
  systemctl)
    [[ "$(cat "$TEST_APP/current-collector")" == "$TEST_RELEASE" ]]
    [[ "$1:\${TEST_TIMER_FAIL:-0}" != enable:1 ]];;
  docker)
    case "$1 $2" in
      'container inspect')
        if [[ "$3" == -f ]]; then
          slot_file="$TEST_APP/container-\${5#codex-reset-}"
          [[ -f "$slot_file" ]]
          case "$4" in
            '{{.State.Running}}')
              if [[ -f "$slot_file.stopped" ]]; then echo false; else echo true; fi;;
            '{{.Config.Image}}') printf 'codex-reset:%s\n' "$(cat "$slot_file")";;
            *) exit 2;;
          esac
        elif [[ "$3" == codex-reset-ingest-fetch ]]; then
          [[ -f "$TEST_APP/stale-fetch" ]]
        fi;;
      'image inspect'|'image tag'|'build -f') ;;
      'exec -i') cat >/dev/null; echo '{}';;
      'run --rm')
        if [[ "$3" == --name ]]; then [[ ! -f "$TEST_APP/stale-fetch" ]]; else cat >/dev/null; fi;;
      'run -d') printf '%s\n' "$TEST_RELEASE" > "$TEST_APP/container-\${4#codex-reset-}";;
      'start codex-reset-'*) rm "$TEST_APP/container-\${2#codex-reset-}.stopped";;
      'rm -f')
        if [[ "$3" == codex-reset-ingest-fetch ]]; then rm "$TEST_APP/stale-fetch"; else rm "$TEST_APP/container-\${3#codex-reset-}"; fi;;
      'rm codex-reset-collector-'*) ;;
      *) exit 2;;
    esac;;
  curl)
    output=/dev/stdout
    while (( $# )); do
      case "$1" in
        http://*|https://*) url="$1"; shift;;
        -o) output="$2"; shift 2;;
        *) shift;;
      esac
    done
    case "$url" in
      *:8091/*) slot=blue;;
      *:8092/*) slot=green;;
      https://codex-reset.opentunnel.asia/__health)
        if grep -q 8092 "$TEST_APP/loaded-proxy.conf"; then slot=green; else slot=blue; fi;;
      *) exit 2;;
    esac
    case "$url" in
      */__health)
        [[ ! -f "$TEST_APP/container-$slot.stopped" ]]
        printf '{"ok":true,"release":{"id":"%s","sha256":"%s"}}\n' "$(cat "$TEST_APP/container-$slot")" '${oldSha}';;
      */resets\?*) cat "$TEST_RESETS" > "$output";;
      */status\?*) printf '%s\n' '{"data":{"stats":{"total":51},"latest_reset":{"id":"fixture"}}}' > "$output";;
      *) exit 2;;
    esac;;
  *) exit 2;;
esac
`, {mode: 0o755});
  for (const mock of ['flock', 'chown', 'id', 'stat', 'install', 'systemd-run', 'systemctl', 'docker', 'nginx', 'curl']) {
    fs.symlinkSync('mock', path.join(bin, mock));
  }
  function run(extra = {}, args = ['deploy', release]) {
    fs.writeFileSync(log, '');
    const result = spawnSync('bash', [path.join(deploy, 'activate.sh'), ...args], {
      encoding: 'utf8', timeout: 5000,
      env: {...process.env, PATH: bin + path.delimiter + process.env.PATH, TEST_APP: app,
        TEST_LOG: log, TEST_RELEASE: release, TEST_ENV_FILE: envFile, TEST_RESETS: path.join(tmp, 'resets.json'),
        ALLOW_DEGRADED_INGEST_DEPLOY: '0', ...extra},
    });
    assert.ifError(result.error);
    return {...result, calls: fs.readFileSync(log, 'utf8')};
  }
  const read = file => fs.readFileSync(path.join(app, file), 'utf8');
  const snapshot = () => Object.fromEntries(Object.keys(initial).map(file => [file, read(file)]));
  const noConfig = run({ALLOW_DEGRADED_INGEST_DEPLOY: '1'});
  assert.equal(noConfig.status, 78, noConfig.stderr);
  assert.match(noConfig.stderr, /Collection setup pending.*ingest\.env/);
  assert.doesNotMatch(noConfig.calls, /docker|nginx|systemd-run|systemctl/);
  assert.deepEqual(snapshot(), initial);
  fs.writeFileSync(envFile, '', {mode: 0o600});
  const badPermissions = run({TEST_ENV_PERMISSIONS: '644:0'});
  assert.equal(badPermissions.status, 78, badPermissions.stderr);
  assert.deepEqual(snapshot(), initial);

  const failedPreflight = run({TEST_FETCH_FAIL: '1'});
  assert.equal(failedPreflight.status, 1, failedPreflight.stderr);
  assert.match(failedPreflight.calls, /systemd-run.*tools\/ingest\.js --no-ai/);
  assert.doesNotMatch(failedPreflight.calls, /^docker (?:rm -f|run -d|image tag)|^(?:nginx|systemctl) /m);
  assert.deepEqual(snapshot(), initial);

  const failedTimer = run({TEST_FETCH_FAIL: '1', ALLOW_DEGRADED_INGEST_DEPLOY: '1', TEST_TIMER_FAIL: '1'});
  assert.equal(failedTimer.status, 1, failedTimer.stderr);
  assert.match(failedTimer.stderr, /continuing because ALLOW_DEGRADED_INGEST_DEPLOY=1/);
  assert.match(failedTimer.calls, /systemd-run[^\n]*\n[\s\S]*docker run -d[\s\S]*nginx -s reload[\s\S]*systemctl enable/);
  assert.equal(read('current-slot'), 'green\n');
  assert.equal(read('current-release'), `${release}\n`);
  assert.equal(read('current-collector'), `${release}\n`);
  assert.equal(read('previous-slot'), 'blue\n');
  assert.equal(read('previous-release'), `${old}\n`);
  const beforeResume = snapshot();

  const resumed = run({TEST_SITEMAP_LOCK_FAIL: '1'});
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stderr, /failed to refresh static sitemaps/);
  assert.match(resumed.stdout, /^INGEST_PREFLIGHT=passed$/m);
  assert.match(resumed.stdout, /^Already active: codex-reset-green/m);
  assert.doesNotMatch(resumed.calls, /^docker (?:build|rm -f|run -d)|^nginx /m);
  assert.match(resumed.calls, /systemctl restart codex-reset-ingest-fetch.timer codex-reset-ingest-translate.timer/);
  assert.match(resumed.calls, /systemctl start --no-block codex-reset-ingest@fetch.service/);
  assert.deepEqual(snapshot(), beforeResume);

  const degraded = run({TEST_FETCH_FAIL: '1', ALLOW_DEGRADED_INGEST_DEPLOY: '1'});
  assert.equal(degraded.status, 0, degraded.stderr);
  assert.match(degraded.stdout, /^INGEST_PREFLIGHT=degraded$/m);
  assert.deepEqual(snapshot(), beforeResume);

  for (const file of ['current-slot', 'current-release', 'previous-slot', 'previous-release', 'current-collector']) {
    fs.writeFileSync(path.join(app, file), initial[file]);
  }
  fs.unlinkSync(path.join(app, 'current'));
  fs.symlinkSync(`releases/${old}`, path.join(app, 'current'));
  fs.unlinkSync(path.join(app, 'releases', old, 'lib', 'data-store.js'));
  fs.writeFileSync(path.join(app, 'loaded-proxy.conf'), initial['active-proxy.conf']);
  const nginxConfig = path.join(tmp, 'etc/nginx/conf.d/codex-reset.conf');
  fs.mkdirSync(path.dirname(nginxConfig), {recursive: true});
  fs.writeFileSync(nginxConfig, 'include active-proxy.conf;\n');
  const interruptedSwitch = run();
  assert.equal(interruptedSwitch.status, 0, interruptedSwitch.stderr);
  assert.doesNotMatch(interruptedSwitch.calls, /^docker (?:build|rm -f|run -d)/m);
  assert.match(interruptedSwitch.calls, /flock -w 90 7\nflock -w 90 8[\s\S]*systemd-run /);
  assert.match(interruptedSwitch.calls, /^nginx -s reload$/m);
  assert.deepEqual(snapshot(), beforeResume);
  assert.equal(fs.readlinkSync(path.join(app, 'current')), `releases/${release}`);
  assert.equal(read('loaded-proxy.conf'), read('active-proxy.conf'));

  for (const slot of ['blue', 'green']) fs.writeFileSync(path.join(app, `container-${slot}.stopped`), '');
  const bothStopped = run();
  assert.equal(bothStopped.status, 0, bothStopped.stderr);
  assert.match(bothStopped.calls, /^docker start codex-reset-green$/m);
  assert.doesNotMatch(bothStopped.calls, /^docker (?:rm -f|start codex-reset-blue|run -d)/m);
  assert.ok(fs.existsSync(path.join(app, 'container-blue.stopped')));
  assert.deepEqual(snapshot(), beforeResume);
  const legacyConfig = path.join(tmp, 'www/server/panel/vhost/nginx/codex-reset.conf');
  fs.mkdirSync(path.dirname(legacyConfig), {recursive: true});
  fs.renameSync(nginxConfig, legacyConfig);
  const rollback = run({}, ['rollback']);
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.match(rollback.calls, /--resolve codex-reset\.opentunnel\.asia:443:127\.0\.0\.1/);
  assert.match(rollback.calls, /^docker start codex-reset-blue$/m);
  assert.equal(read('current-slot'), 'blue\n');
  assert.equal(read('current-release'), `${old}\n`);
  assert.equal(read('container-blue'), `${old}\n`);

  fs.writeFileSync(path.join(app, 'stale-fetch'), 'interrupted collector');
  fs.writeFileSync(log, '');
  const fetch = spawnSync('bash', [path.join(deploy, 'run-ingest.sh'), 'fetch'], {encoding: 'utf8', timeout: 5000,
    env: {...process.env, PATH: bin + path.delimiter + process.env.PATH, TEST_APP: app, TEST_LOG: log}});
  assert.ifError(fetch.error);
  assert.equal(fetch.status, 0, fetch.stderr);
  assert.match(fs.readFileSync(log, 'utf8'), /docker rm -f codex-reset-ingest-fetch\ndocker run --rm --name codex-reset-ingest-fetch/);
  console.log('PASS: config and candidate collection gate the switch; same-ID recovery restarts a stopped slot and preserves rollback');
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}
