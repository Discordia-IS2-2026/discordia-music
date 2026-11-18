import { spawn, type ChildProcess } from 'node:child_process';

import { loggerFor } from '../logger.js';

export interface TrackMeta {
  id: string;
  title: string;
  durationSec: number | null;
  webpageUrl: string;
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
 * Acepta una URL o una búsqueda libre en SoundCloud (`scsearch1`).
 */
export const resolveTrack = async (query: string, options: YtdlpOptions): Promise<TrackMeta> => {
  const extra = ['-j', '--no-playlist'];
  if (!isUrl(query)) extra.push('--default-search', 'scsearch1');
  extra.push(query);

  const { stdout, stderr } = await run(options.ytdlpPath, buildYtdlpArgs(options, extra));

  // Con `--quiet` un fallo de extracción deja stdout vacío y el motivo sólo en
  // stderr, así que no se puede reportar genérico: se traduce el error real.
  if (!stdout.trim()) {
    throw new Error(
      describeYtdlpError(stderr) ?? `No encontré resultados para «${query.trim()}».`,
    );
  }

  return parseTrackJson(stdout, query);
};

/**
 * Parsea la salida de `yt-dlp -j`. Con una búsqueda, yt-dlp puede imprimir
 * varias líneas (una por resultado): se toma la primera, que es la elegida.
 */
export const parseTrackJson = (stdout: string, fallbackUrl = ''): TrackMeta => {
  const line = stdout
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  if (!line) throw new Error('yt-dlp no devolvió metadata');

  const json = JSON.parse(line) as {
    id?: unknown;
    title?: unknown;
    duration?: unknown;
    webpage_url?: unknown;
  };
  return {
    id: typeof json.id === 'string' ? json.id : '',
    title: typeof json.title === 'string' ? json.title : 'Desconocido',
    durationSec: typeof json.duration === 'number' ? json.duration : null,
    webpageUrl: typeof json.webpage_url === 'string' ? json.webpage_url : fallbackUrl,
  };
};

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
