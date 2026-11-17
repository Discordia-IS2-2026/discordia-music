#!/usr/bin/env bash
#
# Levanta TODO junto: stack base de discordia-infra + LiveKit + discordia-voice + el bot.
#
#   ./scripts/dev-up.sh
#
# Hace:
#   1. Prepara discordia-infra/.env (genera JWT_SECRET / LIVEKIT_API_SECRET y las
#      credenciales del bot si faltan; nunca toca lo que ya está seteado).
#   2. docker compose ... up -d --build de los dos compose (base + music).
#
# El bot se auto-registra la primera vez (no hace falta crear la cuenta a mano).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MUSIC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
INFRA_DIR="$(cd "${MUSIC_DIR}/../discordia-infra" 2>/dev/null && pwd || true)"

if [[ -z "${INFRA_DIR}" || ! -f "${INFRA_DIR}/docker-compose.yml" ]]; then
  echo "✗ No encuentro discordia-infra al lado de discordia-music (esperaba ${MUSIC_DIR}/../discordia-infra)." >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "✗ Docker no está instalado o no está en el PATH." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "✗ El daemon de Docker no responde (¿está corriendo?)." >&2
  exit 1
fi

ENV_FILE="${INFRA_DIR}/.env"
if [[ ! -f "${ENV_FILE}" && -f "${INFRA_DIR}/.env.example" ]]; then
  cp "${INFRA_DIR}/.env.example" "${ENV_FILE}"
fi
touch "${ENV_FILE}"

random_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

env_value() { # key -> valor actual (o vacío)
  grep -E "^$1=" "${ENV_FILE}" 2>/dev/null | tail -n1 | cut -d= -f2- || true
}

ensure_env() { # key default
  local key="$1" default="$2" current
  current="$(env_value "${key}")"
  if [[ -z "${current}" ]]; then
    # Si el .env no termina en salto de línea, lo agregamos: si no, la clave
    # nueva quedaría pegada al final de la última línea.
    if [[ -s "${ENV_FILE}" && "$(tail -c1 "${ENV_FILE}" | wc -l)" -eq 0 ]]; then
      printf '\n' >> "${ENV_FILE}"
    fi
    printf '%s=%s\n' "${key}" "${default}" >> "${ENV_FILE}"
    echo "  + ${key} agregado a .env"
  fi
}

echo "▶ Preparando ${ENV_FILE}"
ensure_env JWT_SECRET "$(random_secret)"
ensure_env LOCAL_LIVEKIT_API_SECRET "$(random_secret)"
ensure_env MUSIC_BOT_NAME "MusicBot"
ensure_env MUSIC_BOT_EMAIL "musicbot@discordia.app"
ensure_env MUSIC_BOT_PASSWORD "Discordia123"

echo "▶ Levantando stack base + LiveKit + voice + music (con build)…"
cd "${INFRA_DIR}"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.music.yml --profile voice)
"${COMPOSE[@]}" up -d --build

# discordia-messaging no reconecta si se le cae la conexión a RabbitMQ (bug del
# servicio): si el `up` recreó rabbitmq, la conexión queda muerta y el bot deja
# de recibir los message.created. Un restart acá garantiza conexión fresca.
echo "▶ Reiniciando messaging (conexión fresca a RabbitMQ)…"
"${COMPOSE[@]}" restart messaging >/dev/null 2>&1 || true

echo
echo "▶ Estado:"
"${COMPOSE[@]}" ps

cat <<'EOF'

✔ Listo.
  · Health del bot:  http://localhost:4050/readyz
  · Logs del bot:    cd discordia-music && ./scripts/dev-logs.sh music
  · Bajar todo:      cd discordia-music && ./scripts/dev-down.sh

Primer uso (para que el bot tenga dónde sonar):
  1) En la app, entrá a un servidor y creá una invitación.
  2) Poné el código en discordia-infra/.env  ->  MUSIC_BOT_INVITE_CODE=xxxxxx
  3) Reiniciá sólo el bot:
       cd discordia-infra && docker compose -f docker-compose.yml -f docker-compose.music.yml up -d music
  4) Entrá a un canal de voz y escribí en un canal de texto:  !play <búsqueda o link>

Notas:
  · Las credenciales del bot quedan en discordia-infra/.env (MUSIC_BOT_EMAIL/PASSWORD).
    Si las cambiás, el bot se registra de nuevo sólo si el email no existe.
  · Para voz en el navegador, el gateway necesita rutear /voice (rama dev actualizada).
    El bot igual funciona: le pide el token a voice directo.
EOF
