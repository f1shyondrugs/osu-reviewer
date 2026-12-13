#!/usr/bin/env bash
# Downloads the latest tosu (https://github.com/tosuapp/tosu) for Linux into ./tosu and writes a quiet tosu.env.
# Usage (from the repository folder):  bash tools/setup-tosu.sh
# tosu has no macOS build – on macOS the reviewer works without the live view.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${1:-tosu}"
if [ "$(uname -s)" != "Linux" ]; then
  echo "tosu only exists for Windows and Linux. On $(uname -s) the replay analysis works without it." >&2
  exit 1
fi
command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
extract() { # zip file, target dir
  if command -v unzip >/dev/null; then unzip -oq "$1" -d "$2"
  elif command -v bsdtar >/dev/null; then bsdtar -xf "$1" -C "$2"
  elif command -v python3 >/dev/null; then python3 -m zipfile -e "$1" "$2"
  else echo "need unzip, bsdtar or python3 to extract" >&2; exit 1; fi
}
AUTH=()
# optional: GITHUB_TOKEN avoids GitHub's anonymous API rate limit (e.g. on shared CI machines)
[ -n "${GITHUB_TOKEN:-}" ] && AUTH=(-H "Authorization: Bearer $GITHUB_TOKEN")
JSON="$(curl -fsSL -H 'User-Agent: osu-reviewer' "${AUTH[@]}" https://api.github.com/repos/tosuapp/tosu/releases/latest)"
URL="$(printf '%s' "$JSON" | grep -o '"browser_download_url": *"[^"]*tosu-linux-[^"]*\.zip"' | head -n1 | sed 's/.*"\(https[^"]*\)"/\1/')"
DIGEST=""
if command -v python3 >/dev/null; then
  DIGEST="$(printf '%s' "$JSON" | python3 -c 'import json,sys; a=[x for x in json.load(sys.stdin)["assets"] if x["name"].startswith("tosu-linux-")]; print((a[0].get("digest") or "").replace("sha256:","") if a else "")' 2>/dev/null || true)"
fi
[ -n "$URL" ] || { echo "no Linux build in the latest tosu release" >&2; exit 1; }
echo "downloading $URL"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/tosu.zip" "$URL"
if [ -n "$DIGEST" ]; then
  echo "$DIGEST  $TMP/tosu.zip" | sha256sum -c - >/dev/null && echo "SHA-256 ok"
fi
mkdir -p "$DEST"
extract "$TMP/tosu.zip" "$DEST"
chmod +x "$DEST/tosu" 2>/dev/null || true
if [ ! -f "$DEST/tosu.env" ]; then
  cat > "$DEST/tosu.env" <<'EOF'
DEBUG_LOG=false
ENABLE_AUTOUPDATE=true
OPEN_DASHBOARD_ON_STARTUP=false
CALCULATE_PP=true
ENABLE_KEY_OVERLAY=true
ENABLE_INGAME_OVERLAY=false
POLL_RATE=150
PRECISE_DATA_POLL_RATE=10
SERVER_IP=127.0.0.1
SERVER_PORT=24050
ALLOWED_IPS=127.0.0.1,localhost,absolute
STATIC_FOLDER_PATH=./static
EOF
  echo "tosu.env written"
fi
[ -x "$DEST/tosu" ] && echo "ready: $DEST/tosu" || { echo "tosu binary missing after extraction" >&2; exit 1; }
echo "Note: tosu reads osu!'s memory. If it cannot attach, run it once with sudo or allow ptrace (sysctl kernel.yama.ptrace_scope=0)."
