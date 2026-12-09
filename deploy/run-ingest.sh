#!/usr/bin/env bash
set -euo pipefail
ROOT=/root/codex-reset
PHASE="${1:?expected fetch or translate}"
case "$PHASE" in
  fetch)
    env=(-e INGEST_TIMELINE_URL -e INGEST_AGY_BASE_URL -e INGEST_CLAUDE_URL)
    flags=(--no-ai)
    ;;
  translate)
    env=(-e OPENROUTER_API_KEY -e OPENROUTER_MODEL -e OPENROUTER_FALLBACK_MODELS)
    flags=(--ai-only)
    ;;
  *) exit 2;;
esac
NAME="codex-reset-ingest-$PHASE"
# Both systemd entry points hold the phase lock, so any existing container is from an interrupted run.
if /usr/bin/docker container inspect "$NAME" >/dev/null 2>&1; then
  /usr/bin/docker rm -f "$NAME" >/dev/null
fi
if [[ "${2:-}" == cleanup ]]; then exit 0; fi
RELEASE="$(cat "$ROOT/current-collector")"
[[ "$RELEASE" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]] || exit 2
status=0
/usr/bin/docker run --rm --name "$NAME" --pull never --init \
  --read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 0.5 \
  -e DATA_DIR=/app/live-data -v "$ROOT/data:/app/live-data" "${env[@]}" \
  "codex-reset:$RELEASE" node tools/ingest.js --apply "${flags[@]}" || status=$?
# A source can publish successfully even if another source fails.
dir=/www/wwwroot/codex-reset.opentunnel.asia
if [[ -d "$dir" ]]; then
  exec 9>"$ROOT/sitemap.lock"
  flock -w 15 9
  port="$(sed -nE 's/^proxy_pass http:\/\/127\.0\.0\.1:(809[12]);$/\1/p' "$ROOT/active-proxy.conf")"
  if [[ -n "$port" ]]; then
    bash "$ROOT/releases/$RELEASE/deploy/refresh-sitemap.sh" "$port" "$dir"
  fi
fi
exit "$status"
