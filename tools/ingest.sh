#!/usr/bin/env bash
# Local/manual ingest fallback wrapper.
#
# Manual Git archive fallback (e.g. `bash tools/ingest.sh --only codex --source x`).
# VPS collection is handled by systemd independently of this repository.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1 || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "[codex-reset ingest] node not found; set CODEX_RESET_NODE"
  exit 1
fi
NODE_BIN="${CODEX_RESET_NODE:-$NODE_BIN}"

REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO"
LOG_PREFIX="[codex-reset ingest $(date -u +%Y-%m-%dT%H:%MZ)]"

notify_failure() {
  osascript -e "display notification \"$1\" with title \"Codex Reset 数据采集失败\"" >/dev/null 2>&1 || true
}

# Local proxy, if one is listening (used by `--source x`).
PROXY="${CODEX_RESET_PROXY:-http://127.0.0.1:7890}"
if (exec 3<>"/dev/tcp/127.0.0.1/${PROXY##*:}") 2>/dev/null; then
  export http_proxy="$PROXY" https_proxy="$PROXY" all_proxy="$PROXY"
  export HTTP_PROXY="$PROXY" HTTPS_PROXY="$PROXY" ALL_PROXY="$PROXY"
  export NODE_USE_ENV_PROXY=1
  echo "$LOG_PREFIX proxy: $PROXY"
fi

# One run at a time; an overlapping invocation is skipped, not queued.
LOCK="/tmp/codex-reset-ingest.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "$LOG_PREFIX another ingest is running; skip"
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

# Require a clean index so the automatic commit cannot include unrelated changes.
if ! git diff --quiet || ! git diff --cached --quiet || [ -n "$(git ls-files --others --exclude-standard -- data/agy-ledger.json data/claude-ledger.json)" ]; then
  echo "$LOG_PREFIX working tree is dirty; refusing to commit data automatically"
  notify_failure "工作区有未提交修改，跳过自动同步"
  exit 1
fi

git pull --rebase --quiet

ingest_status=0
DATA_DIR="$REPO/data" "$NODE_BIN" tools/ingest.js --apply "$@" || ingest_status=$?

files=(data/ledger.json data/meta.json data/claude-ledger.json)
if [ -f data/agy-ledger.json ]; then files+=(data/agy-ledger.json); fi
if git diff --quiet -- "${files[@]}" && [ -z "$(git ls-files --others --exclude-standard -- "${files[@]}")" ]; then
  echo "$LOG_PREFIX ledger and meta already current"
else
  if ! "$NODE_BIN" tools/check.js; then
    echo "$LOG_PREFIX checks failed after ingest; reverting data files"
    for file in "${files[@]}"; do
      if git ls-files --error-unmatch -- "$file" >/dev/null 2>&1; then
        git checkout -- "$file"
      else
        rm -f -- "$file"
      fi
    done
    notify_failure "台账校验失败，已回滚本次写入"
    exit 1
  fi

  git add -- "${files[@]}"
  git commit -m "data: 更新公开重置台账归档 ($(date -u +%Y-%m-%dT%H:%MZ))"
  if ! git push; then
    echo "$LOG_PREFIX push failed"
    notify_failure "台账归档推送失败"
    exit 1
  fi
  echo "$LOG_PREFIX archive pushed"
fi

if [ "$ingest_status" -ne 0 ]; then
  echo "$LOG_PREFIX ingest reported a failure; check the source logs"
  notify_failure "采集失败，请检查数据归档与采集日志"
fi
exit "$ingest_status"
