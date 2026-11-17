# YouTube desde un servidor (bloqueo por bot)

## El síntoma

Desde una IP de datacenter (AWS, GCP, Azure, cualquier VPS) YouTube responde a
`yt-dlp` sin sesión iniciada con:

```
ERROR: [youtube] u5CVsCnxyXg: Sign in to confirm you’re not a bot.
```

El bot lo muestra así:

```
No pude resolver esa canción: YouTube pidió confirmar la cuenta, algo que pasa
desde IPs de datacenter como la de este servidor. Faltan las cookies del bot
(YTDLP_COOKIES_FILE) o un proxy (YTDLP_PROXY): ver docs/youtube.md.
```

No es un problema de versión de `yt-dlp` ni del bot: es reputación de IP. La
búsqueda (`ytsearch1`) suele funcionar porque devuelve ids, pero la extracción
del stream y la metadata requieren una sesión. Los videos con restricción de
edad (`Sign in to confirm your age`) fallan incluso desde una IP residencial sin
cookies.

Hay dos salidas: **cookies** (gratis) o **proxy residencial** (pago). Las
cookies alcanzan para este proyecto.

## Solución: cookies de una cuenta descartable

> Las cookies son **credenciales**: quien las tenga entra a la cuenta de Google
> sin contraseña. Usá una cuenta secundaria/descartable, nunca la personal, y no
> las commitees.

### 1. Crear la cuenta y exportar las cookies

En una máquina **con navegador** (no en el server):

1. Creá una cuenta de Google descartable e iniciá sesión en <https://youtube.com>.
   Mirá un par de videos y suscribite a un canal: una cuenta sin actividad
   también recibe el chequeo.
2. Exportá las cookies en formato Netscape. Con la extensión *Get cookies.txt
   LOCALLY* en Firefox/Chrome, exportá desde `youtube.com` y guardá `cookies.txt`.

   O con `yt-dlp` local, apuntando al perfil del navegador:

   ```bash
   yt-dlp --cookies-from-browser firefox --cookies cookies.txt \
     --skip-download "https://www.youtube.com/watch?v=jNQXAC9IVRw"
   ```

   Si `yt-dlp` viene de snap, está confinado a su propio HOME y no ve el perfil;
   pasá la ruta explícita
   (`--cookies-from-browser "firefox:$HOME/snap/firefox/common/.mozilla/firefox/xxxx.default-release"`)
   o usá el binario standalone.

3. Verificá que sirven antes de copiarlas:

   ```bash
   yt-dlp --cookies cookies.txt -j --no-warnings "ytsearch1:radiohead" | head -c 200
   ```

   Tiene que imprimir un JSON. Si sigue apareciendo el error de bot, el bloqueo
   es de la IP incluso autenticado: pasá a la sección de proxy.

### 2. Instalarlas en el server

En local (Docker) o en producción, el bot lee `/data/ytdlp/cookies.txt`; el
directorio del host es `${MUSIC_YTDLP_DIR:-./secrets/ytdlp}` (relativo a
`discordia-infra`).

```bash
mkdir -p ~/discordia/discordia-infra/secrets/ytdlp
# copiar cookies.txt ahí
chmod 600 ~/discordia/discordia-infra/secrets/ytdlp/cookies.txt
```

`secrets/` está en el `.gitignore` de `discordia-infra`: no se sube nunca.

Reiniciar el bot para que tome el mount (no hace falta rebuild, el código ya está
en la imagen):

```bash
cd ~/discordia/discordia-infra
sudo docker compose -f docker-compose.prod.yml up -d --force-recreate music
```

Al arrancar, el log confirma cuál de los dos caminos está usando:

```
yt-dlp usará cookies para autenticarse en YouTube
```

Si el archivo no existe, en cambio:

```
no encuentro el archivo de cookies de yt-dlp: YouTube puede rechazar la extracción
```

### 3. Renovarlas

Las cookies caducan (semanas). Cuando YouTube vuelva a pedir login, se reexporta
`cookies.txt`, se reemplaza el archivo y se reinicia el servicio. No hace falta
reconstruir la imagen.

## Alternativa: proxy

Si las cookies no alcanzan (IP muy marcada), `yt-dlp` acepta un proxy:

```bash
# discordia-infra/.env
YTDLP_PROXY=socks5://usuario:clave@host:1080
```

Un proxy residencial es lo que funciona; uno de datacenter no cambia nada. No es
necesario montar archivos ni tocar la imagen: sólo la variable y reiniciar.

## Variables

| Variable               | Para qué                                                        |
| ---------------------- | --------------------------------------------------------------- |
| `YTDLP_COOKIES_FILE`   | Ruta del `cookies.txt` dentro del contenedor. El compose la fija en `/data/ytdlp/cookies.txt`. |
| `YTDLP_PROXY`          | Proxy para yt-dlp (`http://`, `socks5://`).                     |
| `YTDLP_EXTRACTOR_ARGS` | Argumentos del extractor, ej. `youtube:player_client=default,tv`. Sirve para probar clientes alternativos. |
| `MUSIC_YTDLP_DIR`      | Directorio del host con las cookies (default `./secrets/ytdlp`). |

## Diagnóstico rápido

```bash
# ¿qué versión corre?
docker compose -f docker-compose.prod.yml exec -T music yt-dlp --version

# ¿extrae con las cookies que ve el contenedor?
docker compose -f docker-compose.prod.yml exec -T music \
  yt-dlp -j --no-warnings --cookies /data/ytdlp/cookies.txt "ytsearch1:radiohead" | head -c 200

# ¿las cookies están donde el proceso las busca?
docker compose -f docker-compose.prod.yml exec -T music ls -l /data/ytdlp
```

El log del bot también reporta el motivo cuando falla la extracción en streaming
(`yt-dlp no pudo extraer el audio`), que es el caso en el que no hay a quién
responderle en el chat.
