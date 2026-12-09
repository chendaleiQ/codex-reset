#!/usr/bin/env bash
# Called under the deployment lock or between collections against the active slot.
set -euo pipefail
port="$1"
dir="$2"
[[ -d "$dir" ]] || exit 0
tmp="$(mktemp "$dir/.sitemap.XXXXXX")"
trap 'rm -f "$tmp" "$tmp.alias"' EXIT
curl -fsS --max-time 10 -H 'Host: codex-reset.opentunnel.asia' -H 'X-Forwarded-Proto: https' \
  "http://127.0.0.1:$port/sitemap.xml" -o "$tmp"
grep -q '</urlset>' "$tmp"
chmod 644 "$tmp"
if ! cmp -s "$tmp" "$dir/sitemap-main.xml"; then
  ln "$tmp" "$tmp.alias"
  mv -f "$tmp.alias" "$dir/sitemap-main.xml"
fi
if ! cmp -s "$tmp" "$dir/sitemap.xml"; then mv -f "$tmp" "$dir/sitemap.xml"; fi
