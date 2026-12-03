#!/bin/sh
set -eu

cd "$(dirname "$0")"

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash your changes before deploying so the tag matches the deployed code." >&2
  exit 1
fi

check_migrations() {
  migration_status=$(npx wrangler d1 migrations list DB --remote) || exit 1
  printf '%s\n' "$migration_status"
}

check_migrations
case "$migration_status" in
  *"No migrations to apply!"*) ;;
  *)
    if [ ! -t 0 ] || [ ! -t 1 ]; then
      echo "Run deploy.sh in an interactive terminal to approve production migrations." >&2
      exit 1
    fi
    npx wrangler d1 migrations apply DB --remote
    check_migrations
    case "$migration_status" in
      *"No migrations to apply!"*) ;;
      *) echo "Production migrations are still pending. Deployment stopped." >&2; exit 1 ;;
    esac
    ;;
esac

timestamp=$(date -u '+%Y%m%d-%H%M%SZ')
tag="deploy-$timestamp"
git tag -a "$tag" -m "Cloudflare deployment $timestamp"
git push origin "refs/tags/$tag"
VITE_DEPLOY_TAG="$tag" npm run deploy -- --tag "$tag" --message "Git tag: $tag"
