import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, it } from 'node:test';

import { BOT_AVATAR_FILE, ensureBotAvatar } from '../../src/bot/avatar.js';

type Call = { method: string; url: string; body: unknown };
type Reply = { status: number; body?: unknown };

const mockFetch = (replies: Reply[]): Call[] => {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const raw = init?.body;
    const body = typeof raw === 'string' ? JSON.parse(raw) : raw ?? null;
    calls.push({ method: init?.method ?? 'GET', url: String(url), body });
    const reply = replies.shift();
    if (!reply) throw new Error(`fetch inesperado a ${String(url)}`);
    return new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return calls;
};

const profile = {
  name: 'MusicBot',
  bio: 'pongo música',
  avatar_url: null,
  custom_status: 'escuchando',
  custom_status_emoji: '🎵',
};

describe('ensureBotAvatar', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('el ícono existe y es un PNG chico (media acepta hasta 5 MB)', async () => {
    const image = await readFile(BOT_AVATAR_FILE);
    assert.deepEqual([...image.subarray(1, 4)], [...Buffer.from('PNG')]);
    assert.ok(image.byteLength < 5 * 1024 * 1024);
  });

  it('sin foto: presign, sube el PNG y guarda la URL sin pisar el resto del perfil', async () => {
    const calls = mockFetch([
      { status: 200, body: profile },
      { status: 200, body: { upload_url: 'http://s3/put', public_url: 'http://s3/avatar/x.png' } },
      { status: 200 },
      { status: 200, body: { ...profile, avatar_url: 'http://s3/avatar/x.png' } },
    ]);

    assert.equal(await ensureBotAvatar('http://gw', 'tok'), 'uploaded');

    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      ['GET http://gw/users/me', 'POST http://gw/media/presign', 'PUT http://s3/put', 'PUT http://gw/users/me'],
    );
    const image = await readFile(BOT_AVATAR_FILE);
    assert.deepEqual(calls[1]!.body, { purpose: 'avatar', content_type: 'image/png', size_bytes: image.byteLength });
    assert.deepEqual(calls[3]!.body, { ...profile, avatar_url: 'http://s3/avatar/x.png' });
  });

  it('si ya tiene foto no sube nada', async () => {
    const calls = mockFetch([{ status: 200, body: { ...profile, avatar_url: 'http://s3/otra.png' } }]);
    assert.equal(await ensureBotAvatar('http://gw', 'tok'), 'already-set');
    assert.equal(calls.length, 1);
  });

  it('si falla la subida no toca el perfil', async () => {
    const calls = mockFetch([
      { status: 200, body: profile },
      { status: 200, body: { upload_url: 'http://s3/put', public_url: 'http://s3/x.png' } },
      { status: 403 },
    ]);
    await assert.rejects(ensureBotAvatar('http://gw', 'tok'), /subida del ícono falló: 403/);
    assert.equal(calls.length, 3);
  });
});
