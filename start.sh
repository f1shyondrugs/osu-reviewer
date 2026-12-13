#!/usr/bin/env bash
# Start osu! Reviewer on Linux / macOS. Add --open-hub to open straight into the overview.
cd "$(dirname "$0")"
if [ ! -d node_modules/electron ]; then
  echo "Electron is missing – run \"npm install\" in this folder first." >&2
  exit 1
fi
exec npx electron . "$@"
