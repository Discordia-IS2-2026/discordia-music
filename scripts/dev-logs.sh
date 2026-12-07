#!/usr/bin/env bash
#
# Sigue los logs de un servicio (por defecto, el bot).
#   ./scripts/dev-logs.sh            # music
#   ./scripts/dev-logs.sh voice
#   ./scripts/dev-logs.sh gateway
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MUSIC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
INFRA_DIR="$(cd "${MUSIC_DIR}/../discordia-infra" && pwd)"
SERVICE="${1:-music}"

cd "${INFRA_DIR}"
exec docker compose -f docker-compose.yml -f docker-compose.music.yml logs -f "${SERVICE}"
