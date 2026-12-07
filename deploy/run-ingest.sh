#!/usr/bin/env bash
set -euo pipefail
ROOT=/root/codex-reset
PHASE="${1:?expected fetch or translate}"
case "$PHASE" in
  fetch)
    env=(-e INGEST_TIMELINE_URL -e INGEST_AGY_BASE_URL)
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
exec /usr/bin/docker run --rm --name "$NAME" --pull never --init \
  --read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 0.5 \
  -e DATA_DIR=/app/live-data -v "$ROOT/data:/app/live-data" "${env[@]}" \
  "codex-reset:$RELEASE" node tools/ingest.js --apply "${flags[@]}"
