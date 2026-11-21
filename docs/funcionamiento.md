# Funcionamiento de discordia-music

Bot de música de Discordia. Se apoya en las mismas piezas que el resto de la
plataforma (gateway, mensajería y voz) en lugar de usar la API de Discord: el bot
es una **cuenta normal** de Discordia.

Tiene dos capacidades:

- **Comandos in-chat (Fase 1)**: escucha los mensajes de los canales de texto,
  detecta el prefijo `!` y responde en el mismo canal.
- **Audio real (Fase 2)**: se une a un canal de voz (LiveKit), extrae audio de
  SoundCloud con `yt-dlp` + `ffmpeg` y lo publica como una pista de voz más.

## Arquitectura

```
 App web / mobile
        │  POST /channels/:id/messages
        ▼
 discordia-gateway ──────────────► discordia-messaging
        ▲                               │
        │                               │ exchange discordia.messaging
        │                               │ routing key message.created
        │                               ▼
        │                      discordia-music (este servicio)
        │                        ├─ BotAuth / GatewayClient
        │                        ├─ MembershipCache
        │                        ├─ CommandConsumer
        │                        ├─ Command handlers
        │                        ├─ MusicManager
        │                        └─ ServerPlayer ──► discordia-voice ──► LiveKit SFU
        │
        └──── respuestas del bot (POST como el bot)
```

El exchange de mensajería entrega **todos** los mensajes de la plataforma. El bot
filtra por membresía (solo actúa en servidores/canales donde es miembro) y por
prefijo de comando.

## Componentes

| Archivo | Responsabilidad |
|---|---|
| `src/index.ts` | Arranque y apagado ordenado: auth, membresía, consumidor, salud y voz. |
| `src/config.ts` | Carga y valida la configuración desde variables de entorno. |
| `src/logger.ts` | Logger Pino con redacción de credenciales y tokens. |
| `src/types.ts` | Tipos compartidos (servidores, canales, tracks, eventos). |
| `src/bot/auth.ts` | Sesión del bot: login, registro automático y refresh del JWT. |
| `src/bot/gateway.ts` | Cliente HTTP del gateway con el JWT del bot (reintenta una vez tras 401). |
| `src/bot/membership.ts` | Cache de servidores/canales donde el bot es miembro (refresh periódico). |
| `src/events/consumer.ts` | Consumidor RabbitMQ de `message.created`, con DLQ y reconexión. |
| `src/commands/parser.ts` | Parsea `!comando args` y resuelve alias. |
| `src/commands/handlers.ts` | Implementación de cada comando y armado de la respuesta. |
| `src/music/manager.ts` | Estado musical por servidor: cola, canción actual y reproductor. |
| `src/media/ytdlp.ts` | Metadata con `yt-dlp -j` y pipeline de audio `yt-dlp → ffmpeg`. |
| `src/voice/client.ts` | Cliente de `discordia-voice` (join y participantes) con JWT propio. |
| `src/voice/livekit.ts` | Conexión a la sala de LiveKit y publicación de la pista de audio. |
| `src/voice/player.ts` | Reproductor de un servidor: conecta, reproduce, pausa y saltea. |
| `src/voice/audioStream.ts` | Convierte PCM en frames de 10 ms y los envía al `AudioSource`. |
| `src/http/joinHandler.ts` | Endpoint `POST /music/join` para que la web agregue el bot con una invitación. |
| `src/health.ts` | Servidor HTTP de salud (`/livez`, `/readyz`) y handlers extra. |

## Flujo de un comando

1. Un usuario escribe `!play lofi` en un canal de texto.
2. `discordia-messaging` publica `message.created` en el exchange
   `discordia.messaging`.
3. `CommandConsumer` recibe el evento, lo valida con Zod y lo entrega al bot.
4. El bot descarta sus propios mensajes, verifica que el canal pertenezca a un
   servidor donde es miembro y parsea el prefijo.
5. `handleCommand` resuelve alias (`!p` → `play`) y ejecuta el handler.
6. En `play`:
   - Busca el canal de voz donde está el autor consultando participantes en
     `discordia-voice` (o reusa la sesión activa del servidor).
   - Resuelve la canción con `yt-dlp -j`: búsqueda `scsearch5` en SoundCloud
     (saltea las previews de 30 s), link de SoundCloud directo, o link de
     YouTube convertido en búsqueda (título por oEmbed).
   - Se conecta al canal de voz y encola la canción.
   - Si no había nada sonando, arranca el pipeline de audio.
7. La respuesta se publica como el bot con `POST /channels/:id/messages` del
   gateway, así aparece en vivo en web y mobile.
8. Cuando una canción termina, `ServerPlayer` avisa a `MusicManager`, que toma la
   siguiente de la cola.

Si el handler falla, el bot responde con el error en el canal. Si el evento es
inválido o el manejo lanza, el mensaje se rechaza y va a la dead-letter queue
(`discordia-music.commands.dead`).

## Pipeline de audio

```
yt-dlp (mejor audio) ──► ffmpeg (PCM s16le 48 kHz estéreo) ──► AudioStream
                                                                  │ frames de 10 ms
                                                                  ▼
                                                     AudioSource.captureFrame
                                                                  │
                                                                  ▼
                                                     pista publicada en LiveKit
```

- `audioStream.ts` lee exactamente 480 muestras por canal por frame.
- Mantiene el buffer del SFU acotado a ~300 ms: si se llena, frena la lectura.
- `pause`/`resume` se implementan pausando el bucle de lectura; `skip`/`stop`
  matan los procesos y limpian la cola del `AudioSource`.
- La pista se publica como `SOURCE_MICROPHONE` para que LiveKit la trate como
  audio de voz normal.
- La fuente es **SoundCloud** (`scsearch5`), no YouTube: desde la IP de un
  servidor YouTube exige sesión y PO token, y no entrega audio. `yt-dlp` acepta
  opcionalmente `YTDLP_PROXY` si alguna canción está restringida por región.

## Membresía y alcance

El bot no puede consultar "todos los mensajes de sus servidores" sin saber cuáles
son. `MembershipCache` mantiene:

- la lista de servidores del bot (`GET /servers/me`);
- los canales de cada servidor (`GET /servers/:id/channels`);
- el índice de canales de voz por servidor, usado por `!play`/`!join`.

Se refresca cada `MEMBERSHIP_REFRESH_MS` (60 s por defecto) y el primer refresh es
obligatorio antes de aceptar comandos. Si falla el listado de canales de un
servidor, se omite ese servidor y se sigue con el resto.

## Voz

El bot llama a `discordia-voice` **directo**, no a través del gateway, usando su
propio JWT. `discordia-voice` valida ese JWT con el mismo secreto y aplica el
mismo `check-membership` y permiso de conexión que a un usuario.

`POST /voice/channels/:id/join` devuelve `{ url, token, room }`; con eso el bot
abre una `Room` de LiveKit y publica una única pista de audio. En el compose de
infra `voice` se publica en el puerto **4041** porque el 4040 del host lo usa
`notifications`; por eso `VOICE_SERVICE_URL` apunta a `http://localhost:4041`
cuando corre todo en la misma máquina con `network_mode: host`.

## Invitación desde la web

La web tiene una acción **Invitar bot de música** en la barra lateral del
servidor. El flujo es:

1. La web crea una invitación con el usuario logueado:
   `POST /servers/:serverId/invites`.
2. Llama `POST /music/join` al gateway con `{ code }`.
3. El gateway valida el JWT y proxya a este servicio (con `x-internal-token` si
   `INTERNAL_SERVICE_TOKEN` está configurado).
4. `joinHandler` canjea el código con la cuenta del bot
   (`POST /invites/:code/join`) y refresca la cache de membresía.
5. La web muestra que el bot se unió. Si el bot está apagado, muestra el código
   para configurarlo a mano como `BOT_INVITE_CODE`.

El endpoint vive en el mismo puerto de salud (`PORT`, por defecto 4055) y solo
acepta `POST /music/join`; el resto sigue siendo `/livez`, `/readyz` o 404.

## Estado y salud

- La cola y la canción actual viven **en memoria**, por servidor. Un reinicio
  pierde las colas.
- `GET /livez` responde 200 sin tocar dependencias.
- `GET /readyz` corre los checks de RabbitMQ, membresía y sesión del bot; si
  alguno falla responde 503 y nombra el check.
- Al recibir `SIGINT`/`SIGTERM` se desconecta de voz, cierra el servidor de salud
  y el consumidor antes de salir.
- El consumidor reconecta solo cada 5 s si se cae RabbitMQ, con `prefetch(10)` y
  ack manual.

## Variables de entorno

| Variable | Default | Uso |
|---|---|---|
| `NODE_ENV` | `development` | Entorno de ejecución. |
| `LOG_LEVEL` | `info` | Nivel de Pino. |
| `PORT` | `4055` | Puerto del servidor de salud. |
| `GATEWAY_URL` | `http://localhost:3000` | Gateway de Discordia. |
| `INTERNAL_SERVICE_TOKEN` | vacío | Secreto compartido con el gateway para `/music/join`. |
| `VOICE_SERVICE_URL` | `http://localhost:4040` | Base de `discordia-voice` (en compose: 4041). |
| `BOT_NAME` | `MusicBot` | Nombre de la cuenta si hay que registrarla. |
| `BOT_EMAIL` | — (requerido) | Email de la cuenta del bot. |
| `BOT_PASSWORD` | — (requerido) | Password de la cuenta del bot. |
| `BOT_INVITE_CODE` | vacío | Invitación para unir el bot a un servidor al arrancar. |
| `COMMAND_PREFIX` | `!` | Prefijo de los comandos in-chat. |
| `RABBITMQ_URL` | `amqp://guest:guest@localhost:5672` | Broker. |
| `RABBITMQ_MESSAGING_EXCHANGE` | `discordia.messaging` | Exchange de mensajería. |
| `RABBITMQ_MUSIC_QUEUE` | `discordia-music.commands` | Cola propia del bot. |
| `MEMBERSHIP_REFRESH_MS` | `60000` | Frecuencia del refresh de membresía. |
| `MUSIC_VOICE_ENABLED` | `true` | Habilita los comandos de audio. |
| `YTDLP_PATH` | `yt-dlp` | Binario de yt-dlp. |
| `FFMPEG_PATH` | `ffmpeg` | Binario de ffmpeg. |
| `YTDLP_PROXY` | vacío | Proxy opcional para yt-dlp (`socks5://`, `http://`). |
| `MUSIC_MAX_QUEUE` | `50` | Tope de canciones en cola por servidor. |

## Comandos

| Comando | Alias | Qué hace |
|---|---|---|
| `!play <url o búsqueda>` | `!p` | Reproduce o encola; entra al canal de voz del autor. |
| `!join` | — | Entra al canal de voz en el que está el autor. |
| `!leave` | — | Sale del canal de voz. |
| `!pause` / `!resume` | — | Pausa o reanuda. |
| `!skip` | `!s` | Salta a la siguiente. |
| `!stop` | — | Corta y vacía la cola (queda en el canal). |
| `!queue` | `!q` | Muestra la cola. |
| `!nowplaying` | `!np` | Muestra qué está sonando. |
| `!remove <n>` | — | Saca la canción n de la cola. |
| `!clear` | — | Vacía la cola. |
| `!help` | — | Ayuda. |

## Límites y decisiones

- **Sin embeds**: Discordia no soporta embeds; las respuestas son texto plano.
- **Un proceso, varios servidores a la vez**: el bot mantiene una conexión de
  voz por servidor (`MusicManager` → un `ServerPlayer` por servidor). Para que
  voz no lo saque de un canal al entrar a otro, la cuenta tiene que estar marcada
  como bot en discordia-users (`BOT_ACCOUNT_EMAILS` con el email del bot): así su
  access token trae `bot: true` y discordia-voice no le aplica el "un canal por
  usuario". Si no está marcada, el bot lo avisa al arrancar.
- **Un solo proceso por cuenta**: dos procesos con la misma cuenta entrando al
  mismo canal pelean por la identidad en LiveKit y se expulsan mutuamente.
- **Cola en memoria**: no hay persistencia; reiniciar el bot vacía las colas.
- **Permisos v1**: hoy alcanza con ser miembro (`check-membership`). Cuando
  `discordia-servers` publique permisos v2, el bot hereda `CONNECT_VOICE` sin
  cambios.
- **Mensajes globales**: el bot recibe todo el exchange y filtra localmente, así
  que la membresía es la barrera de acceso.
- **`!play` requiere voz**: no hay slash-commands ni UI; el canal se infiere por
  los participantes del canal de voz.
