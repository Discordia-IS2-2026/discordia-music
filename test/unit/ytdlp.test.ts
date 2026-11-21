import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  buildYtdlpArgs,
  describeYtdlpError,
  type FetchFn,
  isPreviewTrack,
  isYoutubeUrl,
  parseTrackJson,
  resolveTrack,
  youtubeTitleToQuery,
  youtubeVideoId,
  type YtdlpOptions,
} from '../../src/media/ytdlp.js';

const dir = mkdtempSync(join(tmpdir(), 'ytdlp-fake-'));

after(() => rmSync(dir, { recursive: true, force: true }));

/** Crea un ejecutable falso que imita a yt-dlp (stdout + stderr + exit code). */
const fakeYtdlp = (name: string, body: string): string => {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

const base: YtdlpOptions = { ytdlpPath: 'yt-dlp' };

test('buildYtdlpArgs agrega el proxy sólo si está configurado', () => {
  assert.deepEqual(buildYtdlpArgs(base, ['-j', 'consulta']), [
    '--no-warnings',
    '--quiet',
    '-j',
    'consulta',
  ]);

  assert.deepEqual(buildYtdlpArgs({ ...base, proxy: 'socks5://proxy:1080' }, ['-j']), [
    '--no-warnings',
    '--quiet',
    '--proxy',
    'socks5://proxy:1080',
    '-j',
  ]);
});

test('describeYtdlpError explica que no se encontró la canción', () => {
  assert.match(
    describeYtdlpError('ERROR: Unable to download webpage: HTTP Error 404: Not Found') ?? '',
    /No encontré esa canción en SoundCloud/,
  );
});

test('describeYtdlpError distingue un link inválido y un fallo de red', () => {
  assert.match(
    describeYtdlpError('ERROR: Unsupported URL: ftp://x') ?? '',
    /no es válido/,
  );
  assert.match(
    describeYtdlpError('ERROR: Unable to download webpage: timed out') ?? '',
    /No pude conectarme/,
  );
});

test('describeYtdlpError devuelve null para errores desconocidos', () => {
  assert.equal(describeYtdlpError('ERROR: algo raro'), null);
});

test('resolveTrack falla con un mensaje claro si yt-dlp no existe', async () => {
  await assert.rejects(
    () => resolveTrack('cualquier cosa', { ytdlpPath: '/ruta/inexistente/yt-dlp-xyz' }),
    /yt-dlp no está instalado/,
  );
});

test('resolveTrack busca en SoundCloud (scsearch5) cuando no es una URL', async () => {
  const ytdlp = fakeYtdlp(
    'busqueda',
    `case "$*" in
  *scsearch5:radiohead*) echo '{"id":"1","title":"Creep","duration":200,"webpage_url":"https://soundcloud.com/x/creep"}' ;;
  *) echo "ERROR: no se pasó scsearch5" >&2; exit 1 ;;
esac`,
  );

  const meta = await resolveTrack('radiohead', { ytdlpPath: ytdlp });
  assert.equal(meta.title, 'Creep');
  assert.equal(meta.webpageUrl, 'https://soundcloud.com/x/creep');
});

test('resolveTrack no busca cuando recibe una URL', async () => {
  const ytdlp = fakeYtdlp(
    'url',
    `case "$*" in
  *scsearch*) echo "ERROR: no corresponde buscar" >&2; exit 1 ;;
  *soundcloud.com*) echo '{"id":"9","title":"Directo","duration":10,"webpage_url":"https://soundcloud.com/x/directo"}' ;;
  *) exit 1 ;;
esac`,
  );

  const meta = await resolveTrack('https://soundcloud.com/x/directo', { ytdlpPath: ytdlp });
  assert.equal(meta.id, '9');
});

test('resolveTrack avisa cuando la búsqueda no tiene resultados', async () => {
  const ytdlp = fakeYtdlp('sin-resultados', 'exit 0');

  await assert.rejects(
    () => resolveTrack('asdfghjkl', { ytdlpPath: ytdlp }),
    /No encontré resultados para «asdfghjkl»/,
  );
});

test('resolveTrack traduce el 404 en vez de mostrar el stderr crudo', async () => {
  const ytdlp = fakeYtdlp(
    'no-existe',
    'echo "ERROR: Unable to download webpage: HTTP Error 404: Not Found" >&2\nexit 1',
  );

  await assert.rejects(() => resolveTrack('asdf', { ytdlpPath: ytdlp }), (error: Error) => {
    assert.match(error.message, /No encontré esa canción en SoundCloud/);
    assert.doesNotMatch(error.message, /^yt-dlp salió con código/);
    return true;
  });
});

test('parseTrackJson toma la primera línea (primer resultado)', () => {
  const stdout = [
    '{"id":"abc","title":"Numb","duration":185,"webpage_url":"https://soundcloud.com/a/numb"}',
    '{"id":"def","title":"Otro","duration":100}',
  ].join('\n');
  assert.deepEqual(parseTrackJson(stdout), {
    id: 'abc',
    title: 'Numb',
    durationSec: 185,
    webpageUrl: 'https://soundcloud.com/a/numb',
  });
});

test('parseTrackJson tolera campos faltantes', () => {
  assert.deepEqual(parseTrackJson('{}'), {
    id: '',
    title: 'Desconocido',
    durationSec: null,
    webpageUrl: '',
  });
});

test('parseTrackJson falla si no hay JSON', () => {
  assert.throws(() => parseTrackJson('   \n  '), /no devolvió metadata/);
});

// ---- previews de SoundCloud Go+ ----

const PREVIEW_FORMATS =
  '[{"format_id":"hls_mp3_0_1_preview","url":"https://cf-hls-media.sndcdn.com/playlist/0/30/a.m3u8"},{"format_id":"http_mp3_0_1_preview","url":"https://cf-preview-media.sndcdn.com/preview/0/30/a.mp3"}]';
const FULL_FORMATS =
  '[{"format_id":"hls_aac_96k","url":"https://playback.media-streaming.soundcloud.cloud/x/aac_96k/y"}]';

const scLine = (id: string, title: string, duration: number, formats: string): string =>
  `{"id":"${id}","title":"${title}","duration":${String(duration)},"webpage_url":"https://soundcloud.com/x/${id}","formats":${formats}}`;

test('isPreviewTrack reconoce una preview de 30 s y no una canción completa', () => {
  assert.equal(isPreviewTrack(JSON.parse(scLine('p', 'P', 30, PREVIEW_FORMATS))), true);
  assert.equal(isPreviewTrack(JSON.parse(scLine('f', 'F', 200, FULL_FORMATS))), false);
  // Sin formatos no se puede saber: no se descarta.
  assert.equal(isPreviewTrack({}), false);
  // Basta un formato completo para que no sea preview.
  const mixed = `[${PREVIEW_FORMATS.slice(1, -1)},${FULL_FORMATS.slice(1, -1)}]`;
  assert.equal(isPreviewTrack({ formats: JSON.parse(mixed) }), false);
});

test('resolveTrack saltea las previews y se queda con la primera canción completa', async () => {
  const ytdlp = fakeYtdlp(
    'con-previews',
    `echo '${scLine('oficial', 'Blinding Lights', 30, PREVIEW_FORMATS)}'
echo '${scLine('completa', 'The Weeknd - Blinding Lights', 200, FULL_FORMATS)}'
echo '${scLine('otra', 'Remix', 180, FULL_FORMATS)}'`,
  );
  const meta = await resolveTrack('blinding lights', { ytdlpPath: ytdlp });
  assert.equal(meta.id, 'completa');
  assert.equal(meta.durationSec, 200);
});

test('resolveTrack corta yt-dlp apenas aparece una canción completa', async () => {
  // Después del primer resultado el falso tarda 10 s: si no se corta, el test vence.
  const ytdlp = fakeYtdlp(
    'lento',
    `echo '${scLine('rapida', 'Primera', 200, FULL_FORMATS)}'
exec sleep 10`,
  );
  const started = Date.now();
  const meta = await resolveTrack('algo', { ytdlpPath: ytdlp });
  assert.equal(meta.id, 'rapida');
  assert.ok(Date.now() - started < 5000, 'no esperó al resto de los resultados');
});

test('resolveTrack avisa si sólo hay previews', async () => {
  const ytdlp = fakeYtdlp(
    'solo-previews',
    `echo '${scLine('a', 'A', 30, PREVIEW_FORMATS)}'
echo '${scLine('b', 'B', 30, PREVIEW_FORMATS)}'`,
  );
  await assert.rejects(
    () => resolveTrack('tema go plus', { ytdlpPath: ytdlp }),
    /De «tema go plus» sólo encontré previews de 30 s/,
  );
});

test('resolveTrack avisa si el link de SoundCloud es una preview', async () => {
  const ytdlp = fakeYtdlp('link-preview', `echo '${scLine('a', 'A', 30, PREVIEW_FORMATS)}'`);
  await assert.rejects(
    () => resolveTrack('https://soundcloud.com/x/a', { ytdlpPath: ytdlp }),
    /SoundCloud Go\+/,
  );
});

// ---- links de YouTube ----

test('isYoutubeUrl y youtubeVideoId reconocen los formatos de link', () => {
  const id = 'ODsqyfI5R28';
  for (const link of [
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&list=PL123&t=30`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}&si=abc`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`,
  ]) {
    assert.equal(isYoutubeUrl(link), true, link);
    assert.equal(youtubeVideoId(link), id, link);
  }
  assert.equal(isYoutubeUrl('https://soundcloud.com/x/y'), false);
  assert.equal(isYoutubeUrl('youtube chayanne'), false);
  assert.equal(isYoutubeUrl('https://notyoutube.com/watch?v=ODsqyfI5R28'), false);
  assert.equal(youtubeVideoId('https://www.youtube.com/playlist?list=PL123'), null);
  assert.equal(youtubeVideoId('https://www.youtube.com/@canal'), null);
});

test('youtubeTitleToQuery limpia el título y suma el artista si falta', () => {
  assert.equal(
    youtubeTitleToQuery('The Weeknd - Blinding Lights (Official Video)', 'TheWeekndVEVO'),
    'The Weeknd - Blinding Lights',
  );
  assert.equal(youtubeTitleToQuery('Chayanne - Y Tú Te Vas', 'chayanneVEVO'), 'Chayanne - Y Tú Te Vas');
  assert.equal(youtubeTitleToQuery('Creep [Letra] | Radiohead Archive', ''), 'Creep');
  assert.equal(youtubeTitleToQuery('Flowers', 'Miley Cyrus - Topic'), 'Miley Cyrus Flowers');
  // Paréntesis que son parte del tema se conservan.
  assert.equal(
    youtubeTitleToQuery('Queen - Bohemian Rhapsody (Live Aid 1985)', 'Queen Official'),
    'Queen - Bohemian Rhapsody (Live Aid 1985)',
  );
});

const fakeFetch =
  (status: number, body: unknown, seen: string[] = []): FetchFn =>
  async (url) => {
    seen.push(url);
    return new Response(JSON.stringify(body), { status });
  };

test('resolveTrack con link de YouTube busca el título en SoundCloud sin tocar YouTube', async () => {
  const ytdlp = fakeYtdlp(
    'desde-youtube',
    `case "$*" in
  *youtube*|*youtu.be*) echo "ERROR: Sign in to confirm you're not a bot" >&2; exit 1 ;;
  *"scsearch5:Chayanne - Y Tú Te Vas"*) echo '${scLine('sc', 'Chayanne - Y tu te vas', 241, FULL_FORMATS)}' ;;
  *) echo "ERROR: búsqueda inesperada: $*" >&2; exit 1 ;;
esac`,
  );
  const seen: string[] = [];
  const meta = await resolveTrack(
    'https://youtu.be/ODsqyfI5R28?si=x',
    { ytdlpPath: ytdlp },
    fakeFetch(200, { title: 'Chayanne - Y Tú Te Vas', author_name: 'chayanneVEVO' }, seen),
  );
  assert.equal(meta.id, 'sc');
  assert.equal(meta.webpageUrl, 'https://soundcloud.com/x/sc');
  assert.equal(meta.fromYoutube, 'Chayanne - Y Tú Te Vas');
  assert.equal(seen.length, 1);
  assert.match(seen[0] ?? '', /^https:\/\/www\.youtube\.com\/oembed\?format=json&url=/);
  assert.match(decodeURIComponent(seen[0] ?? ''), /watch\?v=ODsqyfI5R28$/);
});

test('resolveTrack explica cuando YouTube no da el video (privado, inexistente)', async () => {
  await assert.rejects(
    () =>
      resolveTrack(
        'https://www.youtube.com/watch?v=xxxxxxxxxxx',
        { ytdlpPath: 'no-se-usa' },
        fakeFetch(404, 'Not Found'),
      ),
    /No pude leer ese video de YouTube/,
  );
});

test('resolveTrack explica cuando no se puede conectar con YouTube', async () => {
  const failing: FetchFn = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(
    () => resolveTrack('https://youtu.be/ODsqyfI5R28', { ytdlpPath: 'no-se-usa' }, failing),
    /No pude conectarme con YouTube/,
  );
});

test('resolveTrack rechaza un link de YouTube que no es de un video', async () => {
  await assert.rejects(
    () =>
      resolveTrack('https://www.youtube.com/playlist?list=PL1', { ytdlpPath: 'no-se-usa' }, fakeFetch(200, {})),
    /no es de un video/,
  );
});
