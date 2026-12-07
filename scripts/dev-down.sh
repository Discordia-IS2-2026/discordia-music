#!/usr/bin/env bash
#
# Baja el stack completo (base + music/voice/livekit).
#   ./scripts/dev-down.sh          # baja contenedores
#   ./scripts/dev-down.sh -v       # además borra volúmenes (¡pierde datos!)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MUSIC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
INFRA_DIR="$(cd "${MUSIC_DIR}/../discordia-infra" && pwd)"

cd "${INFRA_DIR}"
exec docker compose -f docker-compose.yml -f docker-compose.music.yml --profile voice down "$@"
