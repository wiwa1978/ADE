#!/usr/bin/env bash
set -euo pipefail

# This dedicated runner retains Docker layers between jobs. Only disposable build
# artifacts are reclaimed: never containers, volumes, databases or remote images.
minimum_kib=$((12 * 1024 * 1024))
available_kib() { df -Pk . | awk 'NR == 2 { print $4 }'; }
df -h .
if (( $(available_kib) < minimum_kib )); then
  docker builder prune --all --force --keep-storage 2GB
  docker image prune --force
fi
if (( $(available_kib) < minimum_kib )); then
  while IFS= read -r reference; do
    # Without --force Docker refuses images referenced by active containers.
    docker image rm "$reference" || true
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' \
    --filter 'reference=saas-platform-api-ci:*' \
    --filter 'reference=saas-platform-web-ci:*' \
    --filter 'reference=saas-platform-admin-ci:*' \
    --filter 'reference=acrsingletenanthono*.azurecr.io/api:*' \
    --filter 'reference=acrsingletenanthono*.azurecr.io/web:*' \
    --filter 'reference=acrsingletenanthono*.azurecr.io/admin:*' | sort -u)
  docker builder prune --all --force --keep-storage 2GB
fi
df -h .
if (( $(available_kib) < minimum_kib )); then
  docker system df
  echo 'Build runner requires at least 12 GiB free after scoped cache cleanup.' >&2
  exit 1
fi
