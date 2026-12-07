#!/usr/bin/env bash
# Runs on the server. Immutable releases, two isolated slots, health-gated Nginx switch.
set -euo pipefail
ROOT=/root/codex-reset
ACTION="${1:-}"
RELEASE="${2:-}"
mkdir -p "$ROOT"
exec 9>"$ROOT/deploy.lock"
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
cd "$ROOT"
recorded_slot="$(cat current-slot 2>/dev/null || true)"
recorded_release="$(cat current-release 2>/dev/null || true)"
CURRENT="$recorded_slot"
proxy_port="$(sed -nE 's/^proxy_pass http:\/\/127\.0\.0\.1:(809[12]);$/\1/p' active-proxy.conf 2>/dev/null || true)"
routed_slot=''
case "$proxy_port" in 8091) routed_slot=blue;; 8092) routed_slot=green;; esac
if [[ -n "$routed_slot" ]]; then CURRENT="$routed_slot"; fi
slot_running() {
  [[ "$(docker container inspect -f '{{.State.Running}}' "codex-reset-$1" 2>/dev/null)" == true ]]
}
slot_image() {
  docker container inspect -f '{{.Config.Image}}' "codex-reset-$1" 2>/dev/null
}
case "$ACTION" in
  status) docker ps -a --filter name=codex-reset- --format '{{.Names}} {{.Status}} {{.Ports}}'; cat current-release 2>/dev/null || true; exit;;
  logs) test -n "$CURRENT"; docker logs --tail=100 "codex-reset-$CURRENT"; exit;;
  deploy) ;;
  rollback) test -f previous-slot; RELEASE="$(cat previous-release)";;
  *) echo 'Usage: activate.sh deploy RELEASE | rollback | status | logs' >&2; exit 2;;
esac
[[ "$RELEASE" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]] || exit 2
if [[ "$ACTION" == deploy ]]; then
  installer="$ROOT/releases/$RELEASE/deploy/install-ingest.sh"
  if [[ ! -d /run/systemd/system ]]; then
    echo 'Collection setup pending: this host is not running systemd; deployment stopped before switching slots.' >&2
    exit 78
  fi
  bash "$installer" --check-config
fi
RESUME=0
if [[ "$ACTION" == rollback ]]; then
  SLOT="$(cat previous-slot)"
elif [[ -n "$routed_slot" && "$(slot_image "$routed_slot")" == "codex-reset:$RELEASE" ]]; then
  SLOT="$routed_slot"
  RESUME=1
elif [[ -n "$recorded_slot" && "$recorded_release" == "$RELEASE" ]]; then
  SLOT="$recorded_slot"
else
  if [[ -z "$CURRENT" ]] || ! slot_running "$CURRENT"; then
    if slot_running blue; then
      if slot_running green; then
        echo 'Both Web slots are running but the active slot is unknown; resolve active-proxy.conf before migrating data.' >&2
        exit 1
      fi
      CURRENT=blue
    elif slot_running green; then
      CURRENT=green
    fi
  fi
  if [[ "$CURRENT" == blue ]]; then SLOT=green; else SLOT=blue; fi
fi
case "$SLOT" in blue) PORT=8091;; green) PORT=8092;; *) exit 2;; esac
CONTAINER="codex-reset-$SLOT"
candidate="$(mktemp -d "$ROOT/candidate.XXXXXX")"
trap 'rm -rf "$candidate"' EXIT

pin_collector() {
  local id="$1" image="codex-reset:$1" pin="codex-reset-collector-keep-$1"
  if ! docker container inspect "$pin" >/dev/null 2>&1; then
    docker create --name "$pin" --label codex-reset.collector-pin=true "$image" >/dev/null
  fi
}

activate_collector() {
  pin_collector "$RELEASE"
  docker image tag "codex-reset:$RELEASE" codex-reset:collector-current
  if [[ "$old_collector" != "$RELEASE" ]]; then
    printf '%s\n' "$RELEASE" > current-collector.new
    mv current-collector.new current-collector
  fi
  if [[ "$legacy_locks" == 1 ]]; then exec 7>&- 8>&-; fi
  if [[ "$old_collector" =~ ^[0-9TZ]+-[0-9a-f]{12}$ && "$old_collector" != "$RELEASE" ]] &&
    docker container inspect "codex-reset-collector-keep-$old_collector" >/dev/null 2>&1; then
    docker rm "codex-reset-collector-keep-$old_collector" >/dev/null
  fi
  bash "$installer"
  printf 'INGEST_PREFLIGHT=%s\n' "$ingest_preflight"
}

record_switch() {
  local old_slot="$1"
  if [[ -n "$old_slot" && "$old_slot" != "$SLOT" && -n "$recorded_release" && "$recorded_release" != "$RELEASE" ]]; then
    printf '%s\n' "$old_slot" > previous-slot
    printf '%s\n' "$recorded_release" > previous-release
  fi
  printf '%s\n' "$SLOT" > current-slot
  printf '%s\n' "$RELEASE" > current-release
  ln -sfn "releases/$RELEASE" current
}

if [[ "$ACTION" == deploy ]]; then
  legacy_locks=0
  old_collector="$(cat current-collector 2>/dev/null || true)"
fi
if [[ "$ACTION" == deploy && "$RESUME" == 0 ]]; then
  if [[ "$old_collector" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]]; then
    if docker image inspect "codex-reset:$old_collector" >/dev/null 2>&1; then
      pin_collector "$old_collector"
    else
      echo "Collector image $old_collector is missing; this deployment will restore it." >&2
    fi
  fi
  cd "$ROOT/releases/$RELEASE"
  python3 - <<'PY'
import hashlib,json,pathlib
manifest=json.loads(pathlib.Path('RELEASE.json').read_text())
for name,expected in manifest['files'].items():
    assert hashlib.sha256(pathlib.Path(name).read_bytes()).hexdigest()==expected, name
print('Release file hashes verified:', manifest['id'])
PY
  docker build -f deploy/Dockerfile -t "codex-reset:$RELEASE" .
fi
if [[ "$ACTION" == deploy && "$old_collector" =~ ^[0-9TZ]+-[0-9a-f]{12}$ && "$old_collector" != "$RELEASE" ]] &&
  ! grep -Fq "dataFile('.write.lock')" "$ROOT/releases/$old_collector/lib/data-store.js" 2>/dev/null; then
  # A pre-migration collector uses different data locks, so drain its systemd jobs until the pointer changes.
  exec 7>>/run/lock/codex-reset-ingest-translate.lock
  exec 8>>/run/lock/codex-reset-ingest-fetch.lock
  if ! flock -w 90 7 || ! flock -w 90 8; then
    echo 'Previous collector is still running; deployment stopped before changing collectors.' >&2
    exit 1
  fi
  legacy_locks=1
fi
if [[ "$ACTION" == deploy && "$RESUME" == 0 ]]; then
  # Read the old slot before removing any container or mounting the shared data.
  if [[ -n "$CURRENT" ]] && slot_running "$CURRENT"; then
    docker exec -i "codex-reset-$CURRENT" node - > "$candidate/active-data.json" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const seed = '/app/data';
const data = {};
for (const name of ['ledger.json', 'agy-ledger.json', 'meta.json']) {
  for (const dir of new Set([process.env.DATA_DIR || seed, seed])) {
    try { data[name] = fs.readFileSync(path.join(dir, name), 'utf8'); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
process.stdout.write(JSON.stringify(data));
JS
  else
    printf '{}\n' > "$candidate/active-data.json"
  fi
  mkdir -p "$ROOT/state"
  chown 1000:1000 "$ROOT/state" 2>/dev/null || true
  install -d -m 0755 -o 1000 -g 1000 "$ROOT/data"
  docker run --rm -i --read-only --cap-drop ALL --security-opt no-new-privileges \
    -e DATA_DIR=/app/live-data -v "$ROOT/data:/app/live-data" \
    -v "$PWD/deploy:/app/deploy:ro" "codex-reset:$RELEASE" \
    node deploy/migrate-data.js < "$candidate/active-data.json"
fi
if [[ "$ACTION" == deploy ]]; then
  if bash "$installer" --preflight "$RELEASE"; then
    ingest_preflight=passed
  else
    preflight_status=$?
    if [[ "$preflight_status" == 78 ]]; then exit 78; fi
    if [[ "${ALLOW_DEGRADED_INGEST_DEPLOY:-0}" != 1 ]]; then
      echo 'Candidate collection preflight failed; deployment stopped before switching slots.' >&2
      exit "$preflight_status"
    fi
    ingest_preflight=degraded
    echo 'Warning: candidate collection preflight failed; continuing because ALLOW_DEGRADED_INGEST_DEPLOY=1.' >&2
  fi
fi
if [[ "$ACTION" == deploy && "$RESUME" == 0 ]]; then
  if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
    if [[ "$SLOT" == "$CURRENT" || "$recorded_release" == "$RELEASE" ]]; then
      [[ "$(slot_image "$SLOT")" == "codex-reset:$RELEASE" ]] || exit 2
    fi
    docker rm -f "$CONTAINER"
  fi
  docker run -d --name "$CONTAINER" --restart unless-stopped --init \
    --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 192m --log-opt max-size=10m --log-opt max-file=3 \
    -e STATE_DIR=/app/state -v "$ROOT/state:/app/state" \
    -e DATA_DIR=/app/live-data -v "$ROOT/data:/app/live-data:ro" \
    -p "127.0.0.1:$PORT:3000" "codex-reset:$RELEASE"
elif [[ "$ACTION" == rollback ]]; then
  docker start "$CONTAINER" >/dev/null
elif [[ "$RESUME" == 1 ]] && ! slot_running "$SLOT"; then
  docker start "$CONTAINER" >/dev/null
fi
cd "$ROOT"
READY=0
for i in $(seq 1 30); do
  if curl -fsS --max-time 3 "http://127.0.0.1:$PORT/__health" > "$candidate/health.json" && \
    python3 -c 'import json,sys; d=json.load(open(sys.argv[2])); assert d["ok"] and d["release"]["id"]==sys.argv[1]' "$RELEASE" "$candidate/health.json"; then
    READY=1; break
  fi
  sleep 2
done
[[ "$READY" == 1 ]] || { docker logs --tail=40 "$CONTAINER"; exit 1; }
gate=trackers
if [[ "$ACTION" == rollback ]]; then
  # Identify the target by its immutable manifest, never by a failed tracker endpoint.
  gate="$(python3 - "releases/$RELEASE/RELEASE.json" "$candidate/health.json" <<'PY'
import json, sys
manifest = json.load(open(sys.argv[1]))
served = json.load(open(sys.argv[2]))["release"]
assert all(manifest[k] == served[k] for k in ("id", "sha256")), "Wrong rollback manifest"
files = manifest["files"].keys()
trackers = {"lib/trackers.js", "data/agy-ledger.json"}
if trackers <= files:
    print("trackers")
elif trackers.isdisjoint(files) and {"lib/model.js", "lib/vigil.js", "public/index.html"} <= files:
    print("forecast")
else:
    sys.exit("Unrecognized rollback release")
PY
)"
fi
if [[ "$gate" == forecast ]]; then
  curl -fsS --max-time 25 "http://127.0.0.1:$PORT/api/timeline" -o "$candidate/timeline.json"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert isinstance(d.get("events"),list) and len(d["events"])>50' "$candidate/timeline.json"
  curl -fsS --max-time 25 "http://127.0.0.1:$PORT/api/forecast" -o "$candidate/forecast.json"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["model"]["interval_sample"]>0 and isinstance(d["probabilities"]["rounded_24h"],int)' "$candidate/forecast.json"
else
  for tracker in codex agy; do
    if [[ "$tracker" == codex ]]; then min=50; else min=10; fi
    curl -fsS --max-time 25 "http://127.0.0.1:$PORT/api/v1/resets?tracker=$tracker" -o "$candidate/resets.json"
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert isinstance(d.get("data"),list) and len(d["data"])>int(sys.argv[2])' "$candidate/resets.json" "$min"
    curl -fsS --max-time 25 "http://127.0.0.1:$PORT/api/v1/status?tracker=$tracker" -o "$candidate/status.json"
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["data"]; assert d["stats"]["total"]>int(sys.argv[2]) and d["latest_reset"]' "$candidate/status.json" "$min"
  done
fi
site_configured=0
if grep -q active-proxy.conf /www/server/panel/vhost/nginx/codex-reset.conf 2>/dev/null; then
  site_configured=1
  # Cloudflare Origin CA is private. Public TLS is checked independently from the deploy runner.
  LOOPBACK_TLS=(-k)
  if [[ -f /etc/ssl/certs/cloudflare-origin-ca.pem ]]; then
    LOOPBACK_TLS=(--cacert /etc/ssl/certs/cloudflare-origin-ca.pem)
  fi
fi
origin_serves_release() {
  curl -fsS "${LOOPBACK_TLS[@]}" --noproxy '*' --max-time 5 --resolve codex-reset.opentunnel.asia:443:127.0.0.1 \
    https://codex-reset.opentunnel.asia/__health > served-health.json && \
    python3 -c 'import json,sys; assert json.load(open("served-health.json"))["release"]["id"]==sys.argv[1]' "$RELEASE"
}
wait_for_origin() {
  for i in $(seq 1 10); do
    if origin_serves_release; then return 0; fi
    sleep 1
  done
  return 1
}
restore_proxy() {
  if [[ "$HAD_PROXY" == 1 ]]; then mv proxy-before-deploy.conf active-proxy.conf; else rm -f active-proxy.conf; fi
  nginx -t && nginx -s reload || true
}
if [[ "$RESUME" == 1 ]]; then
  # The proxy file can change before Nginx reloads it or the deploy records the new slot.
  if [[ "$recorded_slot" != "$SLOT" || "$recorded_release" != "$RELEASE" || "$(readlink current 2>/dev/null || true)" != "releases/$RELEASE" ]]; then
    if [[ "$site_configured" == 1 ]] && ! origin_serves_release; then
      HAD_PROXY=0
      if [[ -f proxy-before-deploy.conf ]]; then HAD_PROXY=1; fi
      if ! nginx -t || ! nginx -s reload || ! wait_for_origin; then
        restore_proxy
        echo 'TLS route verification failed; release not accepted' >&2
        exit 1
      fi
    fi
    record_switch "$recorded_slot"
  fi
  activate_collector
  echo "Already active: $CONTAINER, release: $RELEASE, loopback port: $PORT"
  exit 0
fi
# Refresh any static Nginx sitemap before switching the slot.
SITEMAP_DIR=/www/wwwroot/codex-reset.opentunnel.asia
if [[ -d "$SITEMAP_DIR" ]]; then
  SITEMAP_TMP="$(mktemp "$SITEMAP_DIR/.sitemap.XXXXXX")"
  if curl -fsS --max-time 15 -H 'Host: codex-reset.opentunnel.asia' -H 'X-Forwarded-Proto: https' \
    "http://127.0.0.1:$PORT/sitemap.xml" -o "$SITEMAP_TMP" && grep -q '<urlset' "$SITEMAP_TMP"; then
    chmod 644 "$SITEMAP_TMP"
    if [[ -f "$SITEMAP_DIR/sitemap-main.xml" ]]; then
      cp "$SITEMAP_TMP" "$SITEMAP_DIR/sitemap-main.xml"
      chmod 644 "$SITEMAP_DIR/sitemap-main.xml"
    fi
    mv -f "$SITEMAP_TMP" "$SITEMAP_DIR/sitemap.xml"
  else
    rm -f "$SITEMAP_TMP"
    echo 'Warning: failed to refresh static sitemap.xml; keeping previous file' >&2
  fi
fi
HAD_PROXY=0
if [[ -f active-proxy.conf ]]; then cp active-proxy.conf proxy-before-deploy.conf; HAD_PROXY=1; fi
printf 'proxy_pass http://127.0.0.1:%s;\n' "$PORT" > active-proxy.conf.new
mv active-proxy.conf.new active-proxy.conf
if ! nginx -t || ! nginx -s reload; then
  restore_proxy
  exit 1
fi
# On a configured site, verify the actual TLS virtual host before accepting the release.
if [[ "$site_configured" == 1 ]]; then
  if ! wait_for_origin; then
    restore_proxy
    echo 'TLS route verification failed; release not accepted' >&2
    exit 1
  fi
else
  echo 'Container ready. Initial domain/certificate/Nginx setup is still required.'
fi
record_switch "$CURRENT"
echo "Active: $CONTAINER, release: $RELEASE, loopback port: $PORT"
if [[ "$ACTION" == deploy ]]; then
  activate_collector
fi
