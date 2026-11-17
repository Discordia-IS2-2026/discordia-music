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
} from '../../src/media/youtube.js';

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

test('buildYtdlpArgs agrega cookies, proxy y extractor-args sólo si están', () => {
  assert.deepEqual(buildYtdlpArgs(base, ['-j', 'consulta']), [
    '--no-warnings',
    '--quiet',
    '-j',
    'consulta',
  ]);

  assert.deepEqual(
    buildYtdlpArgs(
      {
        ...base,
        cookiesFile: '/data/ytdlp/cookies.txt',
        proxy: 'http://proxy:8080',
        extractorArgs: 'youtube:player_client=tv',
      },
      ['-j'],
    ),
    [
      '--no-warnings',
      '--quiet',
      '--cookies',
      '/data/ytdlp/cookies.txt',
      '--proxy',
      'http://proxy:8080',
      '--extractor-args',
      'youtube:player_client=tv',
      '-j',
    ],
  );
});

test('describeYtdlpError explica el bloqueo por bot de YouTube', () => {
  const straight = describeYtdlpError(
    "ERROR: [youtube] abc: Sign in to confirm you're not a bot.",
  );
  const curly = describeYtdlpError(
    'ERROR: [youtube] abc: Sign in to confirm you’re not a bot. This helps protect our community.',
  );
  for (const message of [straight, curly]) {
    assert.match(message ?? '', /cookies/i);
    assert.match(message ?? '', /docs\/youtube\.md/);
  }
});

test('describeYtdlpError distingue restricción de edad y video privado', () => {
  assert.match(
    describeYtdlpError('ERROR: [youtube] abc: Sign in to confirm your age') ?? '',
    /restricción de edad/,
  );
  assert.match(describeYtdlpError('ERROR: Private video. Sign in') ?? '', /privado/);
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

test('resolveTrack traduce el bloqueo por bot en vez de mostrar el stderr crudo', async () => {
  const ytdlp = fakeYtdlp(
    'bot-check',
    "echo \"ERROR: [youtube] abc: Sign in to confirm you're not a bot.\" >&2\nexit 1",
  );

  await assert.rejects(() => resolveTrack('radiohead', { ytdlpPath: ytdlp }), (error: Error) => {
    assert.match(error.message, /cookies/i);
    assert.doesNotMatch(error.message, /^yt-dlp salió con código/);
    return true;
  });
});

test('resolveTrack avisa cuando la búsqueda no tiene resultados', async () => {
  const ytdlp = fakeYtdlp('sin-resultados', 'exit 0');

  await assert.rejects(
    () => resolveTrack('asdfghjkl', { ytdlpPath: ytdlp }),
    /No encontré resultados para «asdfghjkl»/,
  );
});

test('resolveTrack devuelve la metadata del primer resultado', async () => {
  const ytdlp = fakeYtdlp(
    'ok',
    `echo '{"id":"abc","title":"Numb","duration":185,"webpage_url":"https://youtu.be/abc"}'`,
  );

  assert.deepEqual(await resolveTrack('numb', { ytdlpPath: ytdlp }), {
    id: 'abc',
    title: 'Numb',
    durationSec: 185,
    webpageUrl: 'https://youtu.be/abc',
  });
});

test('parseTrackJson toma la primera línea (primer resultado)', () => {
  const stdout = [
    '{"id":"abc","title":"Numb","duration":185,"webpage_url":"https://youtu.be/abc"}',
    '{"id":"def","title":"Otro","duration":100}',
  ].join('\n');
  assert.deepEqual(parseTrackJson(stdout), {
    id: 'abc',
    title: 'Numb',
    durationSec: 185,
    webpageUrl: 'https://youtu.be/abc',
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
