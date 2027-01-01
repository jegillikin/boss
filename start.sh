#!/bin/bash
set -eu

# Persistent data: uploaded photos and the first-login note.
mkdir -p /app/data/photos
chown -R 1000:1000 /app/data

# tsx compiles TypeScript on start; its cache must be somewhere writable.
export TSX_TSCONFIG_PATH=/app/code/tsconfig.json
export XDG_CACHE_HOME=/tmp/cache
mkdir -p /tmp/cache && chown 1000:1000 /tmp/cache

echo "Starting BOSS"
exec setpriv --reuid=1000 --regid=1000 --init-groups node --import tsx /app/code/src/app/main.ts
