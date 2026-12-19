#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v npm >/dev/null 2>&1; then
    echo "Node.js with npm is required to start the gallery." >&2
    exit 1
fi

if [ ! -x "$SCRIPT_DIR/node_modules/.bin/vite" ] || [ ! -f "$SCRIPT_DIR/node_modules/@ffmpeg-installer/ffmpeg/package.json" ]; then
    npm ci
fi

exec npm start -- "$@"
