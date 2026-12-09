#!/usr/bin/env bash
set -euo pipefail
ROOT=/root/codex-reset
UNITS=/etc/systemd/system
ENV_FILE=/etc/codex-reset/ingest.env
cd "$(dirname "$0")"
test "$(id -u)" = 0
if [[ ! -f "$ENV_FILE" || "$(stat -c '%a:%u' "$ENV_FILE")" != 600:0 ]]; then
  echo "Collection setup pending: create root-owned $ENV_FILE with mode 0600 (empty uses fetch defaults), then rerun the deployment." >&2
  exit 78
fi
case "${1:-}" in
  --check-config) exit 0;;
  --preflight)
    RELEASE="${2:?expected candidate release}"
    [[ "$RELEASE" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]]
    NAME="codex-reset-ingest-preflight-$$"
    # Use the same env-file parser as the real service, without giving the candidate write access.
    exec systemd-run --unit="$NAME" --collect --wait --pipe --service-type=exec \
      --property="EnvironmentFile=$ENV_FILE" --property=RuntimeMaxSec=75s --property=TimeoutStopSec=15s \
      --property="ExecStopPost=-/usr/bin/docker rm -f $NAME" \
      /usr/bin/docker run --name "$NAME" --pull never --init \
      --read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 0.5 \
      -e DATA_DIR=/app/live-data -v "$ROOT/data:/app/live-data:ro" \
      -e INGEST_TIMELINE_URL -e INGEST_AGY_BASE_URL -e INGEST_CLAUDE_URL \
      "codex-reset:$RELEASE" node tools/ingest.js --no-ai;;
  '') ;;
  *) echo 'Usage: install-ingest.sh [--check-config | --preflight RELEASE]' >&2; exit 2;;
esac
RELEASE="$(cat "$ROOT/current-collector")"
[[ "$RELEASE" =~ ^[0-9TZ]+-[0-9a-f]{12}$ ]]
/usr/bin/docker image inspect "codex-reset:$RELEASE" >/dev/null
install -m 0755 run-ingest.sh "$ROOT/run-ingest.sh.new"
mv "$ROOT/run-ingest.sh.new" "$ROOT/run-ingest.sh"
install -m 0644 codex-reset-ingest@.service codex-reset-ingest-{fetch,translate}.timer "$UNITS/"
install -D -m 0644 codex-reset-ingest@fetch.service.d/timeout.conf "$UNITS/codex-reset-ingest@fetch.service.d/timeout.conf"
systemctl daemon-reload
timers=(codex-reset-ingest-{fetch,translate}.timer)
systemctl enable "${timers[@]}"
systemctl restart "${timers[@]}"
for timer in "${timers[@]}"; do
  systemctl is-active --quiet "$timer"
  systemctl is-enabled --quiet "$timer"
done
systemctl list-timers 'codex-reset-ingest-*'
systemctl start --no-block codex-reset-ingest@fetch.service
