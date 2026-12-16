#!/bin/bash
# WSL2 dev server restart — starts the background services, clears Turbopack cache, starts Next.
#   ./dev.sh             Postgres + Valkey (for the local Medplum server), then Next
#   HH_AGENT=1 ./dev.sh  + Ollama with the confirmation agent's model, agent enabled
set -e
cd "$(dirname "$0")"

compose_args=(-f docker-compose.dev.yml)
if [ "${HH_AGENT:-}" = "1" ]; then
  compose_args+=(--profile agent)
fi

if docker compose version >/dev/null 2>&1; then
  docker compose "${compose_args[@]}" up -d --wait
  if [ "${HH_AGENT:-}" = "1" ]; then
    model="${CONFIRMATION_AGENT_MODEL:-qwen3:4b}"
    # Instant when the model is already downloaded; ~3 GB the first time.
    docker compose "${compose_args[@]}" exec ollama ollama pull "$model"
    export CONFIRMATION_AGENT_ENABLED=true
  fi
else
  echo "docker compose not available — skipping background services (start Docker Desktop?)" >&2
fi

pkill -f "next dev" 2>/dev/null || true
rm -rf .next .next-internal

npm run dev
