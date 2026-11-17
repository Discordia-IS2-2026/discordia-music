import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseTrackJson, resolveTrack } from '../../src/media/youtube.js';

test('resolveTrack falla con un mensaje claro si yt-dlp no existe', async () => {
  await assert.rejects(
    () => resolveTrack('cualquier cosa', '/ruta/inexistente/yt-dlp-xyz'),
    /yt-dlp no está instalado/,
  );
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
