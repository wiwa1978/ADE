#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" -lt 3 ]]; then
  echo "Usage: update-container-app.sh <resource-group> <app-name> <image> [az containerapp update arguments...]" >&2
  exit 2
fi

resource_group="$1"
app_name="$2"
image="$3"
shift 3

for attempt in {1..6}; do
  if latest_revision="$(az containerapp update \
    --resource-group "${resource_group}" \
    --name "${app_name}" \
    --image "${image}" \
    "$@" \
    --query properties.latestRevisionName \
    --output tsv)"; then
    if [[ -z "${latest_revision}" ]]; then
      echo "Azure returned an empty revision name for ${app_name}." >&2
      exit 1
    fi
    printf '%s\n' "${latest_revision}"
    exit 0
  fi

  if [[ "${attempt}" -eq 6 ]]; then
    echo "Container App update for ${app_name} failed after ${attempt} attempts." >&2
    exit 1
  fi

  echo "Container App update for ${app_name} failed on attempt ${attempt}; retrying in 10 seconds." >&2
  sleep 10
done
