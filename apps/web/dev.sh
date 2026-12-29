#!/bin/bash
# WSL2 dev server restart — starts the background services, clears Turbopack cache, starts Next.
#   ./dev.sh             Postgres + Redis (for the local Medplum server) + Mailpit, then Next
#   HH_AGENT=1 ./dev.sh  + Ollama with the confirmation agent's model, agent on
#                        (CONFIRMATION_AGENT_MODE=shadow HH_AGENT=1 ./dev.sh for shadow mode)
set -e
cd "$(dirname "$0")"

# By name: the compose file also defines a medplum-server container dev doesn't use.
services=(postgres redis mailpit)
if [ "${HH_AGENT:-}" = "1" ]; then
  services+=(ollama)
fi

if docker compose version >/dev/null 2>&1; then
  docker compose -f docker-compose.dev.yml up -d --wait "${services[@]}"
  if [ "${HH_AGENT:-}" = "1" ]; then
    model="${CONFIRMATION_AGENT_MODEL:-qwen3:4b}"
    # Instant when the model is already downloaded; ~2.5 GB the first time.
    docker compose -f docker-compose.dev.yml exec ollama ollama pull "$model"
    export CONFIRMATION_AGENT_MODE="${CONFIRMATION_AGENT_MODE:-on}"
  fi
else
  echo "docker compose not available — skipping background services (start Docker Desktop?)" >&2
fi

pkill -f "next dev" 2>/dev/null || true
rm -rf .next .next-internal

npm run dev
