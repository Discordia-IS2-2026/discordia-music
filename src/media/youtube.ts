import { spawn, type ChildProcess } from 'node:child_process';

export interface TrackMeta {
  id: string;
  title: string;
  durationSec: number | null;
  webpageUrl: string;
}

const isUrl = (query: string): boolean => /^https?:\/\//i.test(query.trim());

const run = (command: string, args: string[]): Promise<string> =>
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
      if (code === 0) resolve(out);
      else reject(new Error(`yt-dlp salió con código ${code}: ${err.slice(0, 400)}`));
    });
  });

/**
 * Resuelve metadata de una canción con `yt-dlp -j` (un JSON por video).
 * Acepta una URL de YouTube o una búsqueda libre (usa `ytsearch1`).
 */
export const resolveTrack = async (query: string, ytdlpPath: string): Promise<TrackMeta> => {
  const args = ['-j', '--no-playlist', '--no-warnings', '--quiet'];
  if (!isUrl(query)) args.push('--default-search', 'ytsearch1');
  args.push(query);

  const stdout = await run(ytdlpPath, args);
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
  ytdlpPath: string,
  ffmpegPath: string,
): AudioProcess => {
  const ytArgs = ['-f', 'bestaudio/best', '--no-playlist', '--quiet', '--no-warnings', '-o', '-'];
  if (!isUrl(query)) ytArgs.push('--default-search', 'ytsearch1');
  ytArgs.push(query);

  const ytdlp = spawn(ytdlpPath, ytArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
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
  ytdlp.stderr.on('data', () => {
    /* yt-dlp ruidoso: se ignora */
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
