# discordia-music

Bot de música para Discordia. Dos capacidades:

- **In-chat (Fase 1)**: comandos con prefijo (`!`) en canales de texto; el bot responde ahí mismo.
- **Audio real (Fase 2)**: se une al canal de voz (LiveKit) y reproduce audio de SoundCloud con
  `yt-dlp` + `ffmpeg`.

No hay un bot "drop-in" para Discordia (la plataforma es propia), así que este servicio se
apoya en las mismas piezas que el resto del sistema: gateway, discordia-voice y RabbitMQ.

> Documentación detallada del flujo interno, componentes y configuración:
> [`docs/funcionamiento.md`](docs/funcionamiento.md).

## Cómo funciona

```
mensaje creado ──▶ exchange discordia.messaging (routing key message.created)
                        │
                        ▼
          discordia-music (este servicio)
            · parsea el comando (!)
            · verifica que el bot sea miembro del servidor
            · si es música: resuelve con yt-dlp y reproduce en LiveKit
            · responde publicando un mensaje como el BOT (vía gateway)
```

- **Identidad**: el bot es una **cuenta normal** (`BOT_EMAIL`/`BOT_PASSWORD`). Reusa login,
  membresía y mensajería sin tocar el backend.
- **Comandos**: los escucha del exchange de mensajería. La respuesta va por
  `POST /channels/:id/messages` como el bot, así aparece **en vivo** en web y mobile.
- **Voz**: el bot le pide el token de LiveKit a **discordia-voice directo** (no por el gateway),
  con su propio JWT. Queda sujeto al mismo `check-membership` que un usuario.

## Requisitos

- Node ≥ 24.
- `ffmpeg` (decodifica a PCM) y `yt-dlp` (extrae el audio de SoundCloud) en el PATH, o en Docker
  (la imagen ya los trae).
- Un backend Discordia andando (gateway, servers, messaging, users, RabbitMQ) y, para el audio,
  discordia-voice + LiveKit.

## Puesta en marcha (local, sin Docker)

```bash
cd discordia-music
npm install
cp .env.example .env         # completá BOT_EMAIL / BOT_PASSWORD / BOT_INVITE_CODE

# 1) (opcional) crear la cuenta del bot y unirla a un servidor por invitación:
npm run bootstrap

# 2) Levantar el bot (se registra solo si la cuenta no existe):
npm run dev
```

Para agregar el bot a un servidor: desde la web, entrá al servidor y usá **Invitar bot de
música** en la barra lateral. La web crea la invitación y le pide al bot que se una; si el
bot está apagado, muestra el código para configurarlo como `BOT_INVITE_CODE`. También podés
hacerlo a mano: creá una invitación desde la app y usá ese código como `BOT_INVITE_CODE`
(o `POST /invites/:code/join` con el token del bot).

## Comandos

| Comando | Qué hace |
|---|---|
| `!play <url o búsqueda>` | Reproduce o encola. Si no está en voz, entra al canal donde estés. |
| `!join` | Entra al canal de voz en el que estás. |
| `!leave` | Sale del canal de voz. |
| `!pause` / `!resume` | Pausa o reanuda. |
| `!skip` | Salta a la siguiente. |
| `!stop` | Corta y vacía la cola. |
| `!queue` | Muestra la cola (alias `!q`). |
| `!nowplaying` | Qué está sonando (alias `!np`). |
| `!remove <n>` | Saca la canción n de la cola. |
| `!clear` | Vacía la cola. |
| `!help` | Ayuda. |

Para `!play`, tenés que estar en un canal de voz (el bot deduce cuál por los participantes).
El resto de los comandos funcionan en el servidor donde el bot ya esté conectado.

**Salida por inactividad:** si el bot está en un canal de voz sin reproducir nada (se
terminó la cola, alguien usó `!stop` o la música quedó en pausa) durante
`MUSIC_IDLE_TIMEOUT_SECONDS` (2 minutos por defecto), sale solo y lo avisa en el último
canal de texto donde se le habló. Si vuelve a sonar algo antes, la cuenta se cancela.
`0` desactiva la salida automática.

## Variables de entorno

Ver [`.env.example`](.env.example). Las importantes: `GATEWAY_URL`, `VOICE_SERVICE_URL`,
`BOT_EMAIL`, `BOT_PASSWORD`, `BOT_INVITE_CODE`, `RABBITMQ_URL`, `COMMAND_PREFIX`.
Opcional para el audio: `YTDLP_PROXY` (proxy para yt-dlp).

## Levantarlo todo junto (Docker)

El bot viene con un script que levanta **todo**: stack base + LiveKit + discordia-voice + el bot.

```bash
cd discordia-music
./scripts/dev-up.sh
```

Qué hace:

1. Prepara `discordia-infra/.env`: genera `JWT_SECRET` y `LOCAL_LIVEKIT_API_SECRET` si faltan, y
   agrega las credenciales del bot (`MUSIC_BOT_EMAIL`/`MUSIC_BOT_PASSWORD`). No pisa lo ya seteado.
2. `docker compose -f docker-compose.yml -f docker-compose.music.yml --profile voice up -d --build`.
   LiveKit y `discordia-voice` ya están en el compose base (profile `voice`), no en el override.

El bot **se registra solo** la primera vez (no hace falta crear la cuenta a mano). Después:

- Health: `http://localhost:4055/readyz`
- Logs: `./scripts/dev-logs.sh music`
- Bajar: `./scripts/dev-down.sh`

Para que tenga dónde sonar: creá una invitación en la app, poné el código en
`discordia-infra/.env` como `MUSIC_BOT_INVITE_CODE=xxxxxx` y reiniciá el bot:

```bash
cd discordia-infra && docker compose -f docker-compose.yml -f docker-compose.music.yml --profile voice up -d music
```

El bot corre con `network_mode: host` para que el WebRTC de LiveKit funcione en una sola máquina;
por eso habla con todo por `localhost` y `voice` se publica en **4041** (el 4040 del host lo usa notifications).

## Por qué SoundCloud

YouTube bloquea la extracción de audio cuando el bot corre en una IP de datacenter
(AWS, VPS): `Sign in to confirm you’re not a bot`. Las cookies de una cuenta no
alcanzan, porque además exige un PO token, y los clientes que zafan del chequeo no
entregan formatos (`No video formats found!`).

SoundCloud no tiene ese problema: `yt-dlp` busca y extrae audio sin sesión desde
cualquier IP. Por eso el bot usa **solo SoundCloud**: la búsqueda de `!play` va con
`scsearch1` y el streaming sale del mismo resultado. Las URLs directas de SoundCloud
también funcionan.

Si en algún momento se quiere volver a YouTube, hace falta un proxy residencial
(`YTDLP_PROXY`) o un proveedor de PO tokens; no es un cambio de flags.

## Decisiones y límites

- **Sin embeds**: Discordia no soporta embeds, así que el bot responde en texto plano.
- **Cola en memoria**: si el bot se reinicia, se pierde la cola (es un bot, no un reproductor).
- **Mensajes globales**: el exchange entrega *todos* los mensajes de la plataforma; el bot filtra
  por membresía (cache de `/servers/me` + canales) y por prefijo.
- **`!play` necesita un canal de voz**: no hay UI de slash-commands; el bot infiere el canal por
  quién está conectado. `!join` es explícito para ese caso.
- **Permisos**: hoy rige `check-membership` v1 (ser miembro alcanza). Cuando discordia-servers
  publique los permisos (v2), el bot hereda el permiso `CONNECT_VOICE` sin cambios.

## Tests

```bash
npm test           # unitarios (node:test + tsx)
npm run typecheck
npm run build
```
