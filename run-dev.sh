#!/bin/sh
set -eu

cd "$(dirname "$0")"

if [ "${1:-}" = "--lan" ]; then
  export MJ_DEV_LAN=1
  shift
fi

if [ ! -d node_modules ]; then
  npm ci
fi

exec npm run dev -- "$@"
