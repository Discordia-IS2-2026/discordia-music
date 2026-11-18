import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  buildYtdlpArgs,
  describeYtdlpError,
  parseTrackJson,
  resolveTrack,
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

test('resolveTrack busca en SoundCloud (scsearch1) cuando no es una URL', async () => {
  const ytdlp = fakeYtdlp(
    'busqueda',
    `case "$*" in
  *scsearch1*) echo '{"id":"1","title":"Creep","duration":200,"webpage_url":"https://soundcloud.com/x/creep"}' ;;
  *) echo "ERROR: no se pasó scsearch1" >&2; exit 1 ;;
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
  *scsearch1*) echo "ERROR: no corresponde buscar" >&2; exit 1 ;;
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
