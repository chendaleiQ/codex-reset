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
CURRENT="$(cat current-slot 2>/dev/null || true)"
case "$ACTION" in
  status) docker ps -a --filter name=codex-reset- --format '{{.Names}} {{.Status}} {{.Ports}}'; cat current-release 2>/dev/null || true; exit;;
  logs) test -n "$CURRENT"; docker logs --tail=100 "codex-reset-$CURRENT"; exit;;
  deploy) ;;
  rollback) test -f previous-slot; RELEASE="$(cat previous-release)";;
  *) echo 'Usage: activate.sh deploy RELEASE | rollback | status | logs' >&2; exit 2;;
esac
[[ "$RELEASE" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]] || exit 2
if [[ "$ACTION" == rollback ]]; then
  SLOT="$(cat previous-slot)"
elif [[ "$CURRENT" == blue ]]; then SLOT=green
else SLOT=blue
fi
case "$SLOT" in blue) PORT=8091;; green) PORT=8092;; *) exit 2;; esac
CONTAINER="codex-reset-$SLOT"
if [[ "$ACTION" == deploy ]]; then
  cd "$ROOT/releases/$RELEASE"
  python3 - <<'PY'
import hashlib,json,pathlib
manifest=json.loads(pathlib.Path('RELEASE.json').read_text())
for name,expected in manifest['files'].items():
    assert hashlib.sha256(pathlib.Path(name).read_bytes()).hexdigest()==expected, name
print('Release file hashes verified:', manifest['id'])
PY
  docker build -f deploy/Dockerfile -t "codex-reset:$RELEASE" .
  if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
    [[ "$SLOT" != "$CURRENT" ]] || exit 2
    docker rm -f "$CONTAINER"
  fi
  # STATE_DIR/pleas.json is the one writable surface, shared across releases.
  mkdir -p "$ROOT/state"
  chown 1000:1000 "$ROOT/state" 2>/dev/null || true
  docker run -d --name "$CONTAINER" --restart unless-stopped --init \
    --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 192m --log-opt max-size=10m --log-opt max-file=3 \
    -e STATE_DIR=/app/state -v "$ROOT/state:/app/state" \
    -p "127.0.0.1:$PORT:3000" "codex-reset:$RELEASE"
else
  docker start "$CONTAINER" >/dev/null
fi
cd "$ROOT"
candidate="$(mktemp -d "$ROOT/candidate.XXXXXX")"
trap 'rm -rf "$candidate"' EXIT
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
  if [[ "$HAD_PROXY" == 1 ]]; then mv proxy-before-deploy.conf active-proxy.conf; else rm -f active-proxy.conf; fi
  nginx -t && nginx -s reload || true
  exit 1
fi
# On a configured site, verify the actual TLS virtual host before accepting the release.
if grep -q active-proxy.conf /www/server/panel/vhost/nginx/codex-reset.conf 2>/dev/null; then
  SERVED=0
  # The origin serves a Cloudflare Origin CA certificate, which is signed by a private
  # root. Trust it explicitly when the root is installed; otherwise fall back to an
  # unverified loopback check (the public TLS is verified separately by check-deploy).
  LOOPBACK_TLS=(-k)
  if [[ -f /etc/ssl/certs/cloudflare-origin-ca.pem ]]; then
    LOOPBACK_TLS=(--cacert /etc/ssl/certs/cloudflare-origin-ca.pem)
  fi
  for i in $(seq 1 10); do
    if curl -fsS "${LOOPBACK_TLS[@]}" --noproxy '*' --max-time 5 --resolve codex-reset.opentunnel.asia:443:127.0.0.1 \
      https://codex-reset.opentunnel.asia/__health > served-health.json && \
      python3 -c 'import json,sys; assert json.load(open("served-health.json"))["release"]["id"]==sys.argv[1]' "$RELEASE"; then
      SERVED=1; break
    fi
    sleep 1
  done
  if [[ "$SERVED" != 1 ]]; then
    if [[ "$HAD_PROXY" == 1 ]]; then
      mv proxy-before-deploy.conf active-proxy.conf
      nginx -t && nginx -s reload
    fi
    echo 'TLS route verification failed; release not accepted' >&2
    exit 1
  fi
else
  echo 'Container ready. Initial domain/certificate/Nginx setup is still required.'
fi
if [[ -n "$CURRENT" ]]; then
  printf '%s\n' "$CURRENT" > previous-slot
  cp current-release previous-release
fi
printf '%s\n' "$SLOT" > current-slot
printf '%s\n' "$RELEASE" > current-release
ln -sfn "releases/$RELEASE" current
echo "Active: $CONTAINER, release: $RELEASE, loopback port: $PORT"
