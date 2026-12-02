#!/bin/sh
set -eu

cd "$(dirname "$0")"

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash your changes before deploying so the tag matches the deployed code." >&2
  exit 1
fi

timestamp=$(date -u '+%Y%m%d-%H%M%SZ')
tag="deploy-$timestamp"
git tag -a "$tag" -m "Cloudflare deployment $timestamp"
git push origin "refs/tags/$tag"
VITE_DEPLOY_TAG="$tag" npm run deploy -- --tag "$tag" --message "Git tag: $tag"
