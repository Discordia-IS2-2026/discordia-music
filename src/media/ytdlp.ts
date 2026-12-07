import { spawn, type ChildProcess } from 'node:child_process';

import { loggerFor } from '../logger.js';

export interface TrackMeta {
  id: string;
  title: string;
  durationSec: number | null;
  webpageUrl: string;
  /**
   * Título del video si el pedido fue un link de YouTube: la canción que suena
   * es la de SoundCloud que se encontró buscando ese título.
   */
  fromYoutube?: string;
}

/**
 * Opciones de yt-dlp. `proxy` es opcional: SoundCloud no bloquea por IP, pero
 * algunas canciones sólo están disponibles en ciertas regiones.
 */
export interface YtdlpOptions {
  ytdlpPath: string;
  proxy?: string | undefined;
}

const log = loggerFor('yt-dlp');

const isUrl = (query: string): boolean => /^https?:\/\//i.test(query.trim());

/**
 * Resultados que se piden por búsqueda. El primero suele ser el bueno, pero si
 * es una preview de SoundCloud Go+ (30 s) se pasa al siguiente.
 */
export const SEARCH_RESULTS = 5;

const YOUTUBE_HOST = /^(?:(?:www|m|music)\.)?youtube(?:-nocookie)?\.com$|^youtu\.be$/i;
const VIDEO_ID = /^[\w-]{11}$/;

/** `true` si es un link de YouTube (video, short, YouTube Music, youtu.be). */
export const isYoutubeUrl = (query: string): boolean => {
  try {
    const url = new URL(query.trim());
    return /^https?:$/.test(url.protocol) && YOUTUBE_HOST.test(url.hostname);
  } catch {
    return false;
  }
};

/** Id del video de un link de YouTube, o `null` si el link no apunta a un video. */
export const youtubeVideoId = (link: string): string | null => {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const candidate =
    url.hostname.toLowerCase() === 'youtu.be'
      ? segments[0]
      : (url.searchParams.get('v') ??
        (['shorts', 'live', 'embed'].includes(segments[0] ?? '') ? segments[1] : undefined));
  return candidate && VIDEO_ID.test(candidate) ? candidate : null;
};

const TITLE_NOISE =
  /\b(?:official|oficial|video|vídeo|videoclip|clip|audio|lyrics?|letra|visuali[sz]er|hd|hq|4k|mv)\b/i;

/**
 * Convierte el título de un video en una búsqueda para SoundCloud: saca lo
 * que no es parte del tema (`(Official Video)`, `[Letra]`, `| Canal`) y, si
 * el título no trae el artista, le antepone el canal sin `VEVO`/`- Topic`.
 */
export const youtubeTitleToQuery = (title: string, author = ''): string => {
  let query = title
    .replace(/[([【][^)\]】]*[)\]】]/g, (group) => (TITLE_NOISE.test(group) ? ' ' : group))
    .split(/\s+[|｜]\s+/)[0]!
    .replace(/\s+/g, ' ')
    .trim();
  const artist = author
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s*(?:official|oficial)$/i, '')
    .trim();
  if (artist && !/\s[-–—]\s/.test(query) && !query.toLowerCase().includes(artist.toLowerCase())) {
    query = `${artist} ${query}`;
  }
  return query || title.trim();
};

export type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const OEMBED_TIMEOUT_MS = 5000;

/**
 * Título y canal de un video con el oEmbed público de YouTube. No pide sesión
 * ni tiene el chequeo anti-bots que bloquea a yt-dlp desde la IP del servidor.
 */
export const fetchYoutubeVideo = async (
  videoId: string,
  fetchFn: FetchFn = fetch,
): Promise<{ title: string; author: string }> => {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let response: Response;
  try {
    response = await fetchFn(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`,
      { signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS) },
    );
  } catch (error) {
    log.warn({ videoId, err: (error as Error).message }, 'oEmbed de YouTube no respondió');
    throw new Error('No pude conectarme con YouTube para leer el video. Probá de nuevo en un rato.');
  }
  if (!response.ok) {
    throw new Error(
      'No pude leer ese video de YouTube: puede ser privado, no existir o no permitir que se inserte.',
    );
  }
  const json = (await response.json()) as { title?: unknown; author_name?: unknown };
  if (typeof json.title !== 'string' || !json.title.trim()) {
    throw new Error('No pude leer el título de ese video de YouTube.');
  }
  return {
    title: json.title.trim(),
    author: typeof json.author_name === 'string' ? json.author_name : '',
  };
};

/**
 * `true` si el resultado de yt-dlp es una preview de SoundCloud Go+: sin
 * cuenta paga SoundCloud sólo entrega 30 s, y todos sus formatos lo dicen en
 * el id (`http_mp3_0_1_preview`) o en la URL (`/preview/`).
 */
export const isPreviewTrack = (json: { formats?: unknown }): boolean => {
  const formats = Array.isArray(json.formats) ? (json.formats as unknown[]) : [];
  return (
    formats.length > 0 &&
    formats.every((format) => {
      const { format_id: id, url } = (format ?? {}) as { format_id?: unknown; url?: unknown };
      return (
        (typeof id === 'string' && id.includes('preview')) ||
        (typeof url === 'string' && url.includes('/preview/'))
      );
    })
  );
};

const previewOnlyMessage = (query: string): string =>
  `De «${query}» sólo encontré previews de 30 s (temas de SoundCloud Go+). Probá agregando el artista o con otra versión.`;

interface RunResult {
  stdout: string;
  stderr: string;
}

/**
 * Traduce los errores de yt-dlp que más aparecen a algo accionable para el
 * usuario. Devuelve `null` si no es un caso conocido.
 */
export const describeYtdlpError = (stderr: string): string | null => {
  const text = stderr.toLowerCase();
  if (text.includes('404') || text.includes('not found')) {
    return 'No encontré esa canción en SoundCloud.';
  }
  if (text.includes('unsupported url') || text.includes('is not a valid url')) {
    return 'Ese link no es válido o yt-dlp no lo reconoce.';
  }
  if (text.includes('unable to download webpage') || text.includes('timed out')) {
    return 'No pude conectarme con SoundCloud. Probá de nuevo en un rato.';
  }
  return null;
};

/**
 * Argumentos comunes a todas las invocaciones: silencio y proxy opcional.
 * `extra` son los específicos de cada operación.
 */
export const buildYtdlpArgs = (options: YtdlpOptions, extra: string[]): string[] => {
  const args = ['--no-warnings', '--quiet'];
  if (options.proxy) args.push('--proxy', options.proxy);
  return [...args, ...extra];
};

const run = (command: string, args: string[]): Promise<RunResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        reject(new Error(`yt-dlp no está instalado o no está en el PATH (buscado como "${command}")`));
        return;
      }
      reject(error);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout: out, stderr: err });
        return;
      }
      reject(
        new Error(
          describeYtdlpError(err) ??
            `yt-dlp salió con código ${String(code)}: ${err.trim().slice(0, 400)}`,
        ),
      );
    });
  });

/**
 * Resuelve metadata de una canción con `yt-dlp -j` (un JSON por resultado).
 *
 * - Búsqueda libre: SoundCloud (`scsearch5`), salteando las previews de 30 s.
 * - Link de YouTube: YouTube bloquea a yt-dlp desde la IP de un servidor, así
 *   que se lee el título por oEmbed y se busca ese tema en SoundCloud.
 * - Otro link (SoundCloud): se resuelve directo; si es una preview, se avisa.
 */
export const resolveTrack = async (
  query: string,
  options: YtdlpOptions,
  fetchFn: FetchFn = fetch,
): Promise<TrackMeta> => {
  const trimmed = query.trim();

  if (isYoutubeUrl(trimmed)) {
    const videoId = youtubeVideoId(trimmed);
    if (!videoId) {
      throw new Error('Ese link de YouTube no es de un video. Pasame el link de una canción.');
    }
    const video = await fetchYoutubeVideo(videoId, fetchFn);
    const search = youtubeTitleToQuery(video.title, video.author);
    log.info({ videoId, title: video.title, search }, 'link de YouTube: se busca en SoundCloud');
    const meta = await searchSoundcloud(search, options);
    return { ...meta, fromYoutube: video.title };
  }

  if (!isUrl(trimmed)) return searchSoundcloud(trimmed, options);

  const { stdout, stderr } = await run(
    options.ytdlpPath,
    buildYtdlpArgs(options, ['-j', '--no-playlist', trimmed]),
  );
  // Con `--quiet` un fallo de extracción deja stdout vacío y el motivo sólo en
  // stderr, así que no se puede reportar genérico: se traduce el error real.
  if (!stdout.trim()) {
    throw new Error(describeYtdlpError(stderr) ?? `No encontré resultados para «${trimmed}».`);
  }
  const line = firstLine(stdout);
  if (line && isPreviewTrack(safeJson(line) ?? {})) {
    throw new Error(
      'Ese tema es de SoundCloud Go+: sin cuenta paga sólo deja escuchar una preview de 30 s. Probá buscándolo por nombre.',
    );
  }
  return parseTrackJson(stdout, trimmed);
};

const firstLine = (stdout: string): string | undefined =>
  stdout
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);

const safeJson = (line: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/**
 * Busca en SoundCloud y devuelve el primer resultado que no sea una preview.
 * yt-dlp imprime un JSON por resultado a medida que los resuelve, así que en
 * cuanto aparece uno completo se corta el proceso: el caso común tarda lo
 * mismo que pedir un solo resultado.
 */
const searchSoundcloud = (query: string, options: YtdlpOptions): Promise<TrackMeta> =>
  new Promise((resolve, reject) => {
    const args = buildYtdlpArgs(options, [
      '-j',
      '--no-playlist',
      `scsearch${String(SEARCH_RESULTS)}:${query}`,
    ]);
    const child = spawn(options.ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let pending = '';
    let err = '';
    let previews = 0;
    let settled = false;

    const take = (line: string): void => {
      if (settled || !line.trim()) return;
      const json = safeJson(line.trim());
      if (!json) return;
      if (isPreviewTrack(json)) {
        previews += 1;
        return;
      }
      settled = true;
      child.kill();
      resolve(trackFromJson(json, ''));
    };

    child.stdout.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        take(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8');
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      reject(
        error.code === 'ENOENT'
          ? new Error(
              `yt-dlp no está instalado o no está en el PATH (buscado como "${options.ytdlpPath}")`,
            )
          : error,
      );
    });
    child.on('close', (code) => {
      take(pending);
      if (settled) return;
      settled = true;
      if (previews > 0) {
        reject(new Error(previewOnlyMessage(query)));
        return;
      }
      const known = describeYtdlpError(err);
      if (known) {
        reject(new Error(known));
        return;
      }
      reject(
        new Error(
          code === 0 || code === null
            ? `No encontré resultados para «${query}».`
            : `yt-dlp salió con código ${String(code)}: ${err.trim().slice(0, 400)}`,
        ),
      );
    });
  });

/**
 * Parsea la salida de `yt-dlp -j`. Con una búsqueda, yt-dlp puede imprimir
 * varias líneas (una por resultado): se toma la primera, que es la elegida.
 */
export const parseTrackJson = (stdout: string, fallbackUrl = ''): TrackMeta => {
  const line = firstLine(stdout);
  if (!line) throw new Error('yt-dlp no devolvió metadata');
  return trackFromJson(JSON.parse(line) as Record<string, unknown>, fallbackUrl);
};

const trackFromJson = (json: Record<string, unknown>, fallbackUrl: string): TrackMeta => ({
  id: typeof json.id === 'string' ? json.id : '',
  title: typeof json.title === 'string' ? json.title : 'Desconocido',
  durationSec: typeof json.duration === 'number' ? json.duration : null,
  webpageUrl: typeof json.webpage_url === 'string' ? json.webpage_url : fallbackUrl,
});

export interface AudioProcess {
  /** stdout entrega PCM s16le 48000 Hz estéreo. */
  stdout: NodeJS.ReadableStream;
  stop: () => void;
}

/**
 * Arranca el pipeline de audio: `yt-dlp` extrae el mejor audio y lo pasa por
 * `ffmpeg`, que lo decodifica a PCM s16le 48 kHz estéreo por stdout.
 */
export const spawnAudioStream = (
  query: string,
  options: YtdlpOptions,
  ffmpegPath: string,
): AudioProcess => {
  const ytArgs = ['-f', 'bestaudio/best', '--no-playlist', '-o', '-'];
  if (!isUrl(query)) ytArgs.push('--default-search', 'scsearch1');
  ytArgs.push(query);

  const ytdlp = spawn(options.ytdlpPath, buildYtdlpArgs(options, ytArgs), {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ffmpeg = spawn(
    ffmpegPath,
    ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const ytOut = ytdlp.stdout;
  const ffIn = ffmpeg.stdin!;

  // El pipe puede cerrarse en cualquier momento: la canción termina, se saltea
  // con !skip (matamos los procesos) o un proceso falla. Sin estos handlers un
  // EPIPE en stdin/stdout emite un evento 'error' sin manejar y tumba el bot.
  ytOut.on('error', () => ffIn.destroy());
  ffIn.on('error', () => ytOut.unpipe(ffIn));
  ytdlp.on('error', () => ffIn.destroy());
  ffmpeg.on('error', () => ytOut.destroy());
  ffmpeg.stdout.on('error', () => {
    /* lo maneja AudioStream al leer el stream */
  });

  // En streaming no hay respuesta al usuario a quien contarle el fallo, así que
  // el motivo queda en el log.
  const ytErr: string[] = [];
  ytdlp.stderr.on('data', (chunk: Buffer) => {
    ytErr.push(chunk.toString('utf8'));
    if (ytErr.length > 20) ytErr.shift();
  });
  ytdlp.on('close', (code) => {
    // code null: lo matamos nosotros (stop/skip), no es un error.
    if (code === null || code === 0) return;
    const stderr = ytErr.join('');
    log.warn(
      { query, code, reason: describeYtdlpError(stderr) ?? stderr.trim().slice(0, 400) },
      'yt-dlp no pudo extraer el audio',
    );
  });
  ffmpeg.stderr.on('data', () => {
    /* ffmpeg ruidoso: se ignora */
  });
  ytOut.pipe(ffIn);

  const kill = (child: ChildProcess): void => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };

  return {
    stdout: ffmpeg.stdout,
    stop: () => {
      // Se desacopla y destruye el pipe ANTES de matar: así no queda ningún
      // write pendiente contra un stdin ya cerrado.
      ytOut.unpipe(ffIn);
      ytOut.destroy();
      ffIn.destroy();
      kill(ytdlp);
      kill(ffmpeg);
    },
  };
};
