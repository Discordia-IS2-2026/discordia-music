import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { MembershipCache } from '../../src/bot/membership.js';
import type { AppConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { handleCommand } from '../../src/commands/handlers.js';
import type { CommandContext } from '../../src/commands/handlers.js';
import type { MusicManager } from '../../src/music/manager.js';
import type { Track } from '../../src/types.js';
import type { VoiceClient } from '../../src/voice/client.js';

interface FakeSession {
  serverId: string;
  textChannelId: string | null;
  voiceChannelId: string | null;
  current: Track | null;
  queue: Track[];
  player: { isConnected: boolean; isPlaying: boolean; isPaused: boolean } | null;
}

const track = (title: string): Track => ({
  id: title,
  title,
  durationSec: 60,
  query: title,
  requestedBy: 'u1',
  requestedByName: 'Sofi',
});

const makeManager = (session: FakeSession) =>
  ({
    getSession: () => session,
    enqueue: async () => ({ started: true, position: 0 }),
    joinVoice: async () => undefined,
    skip: async () => null,
    pause: () => false,
    resume: () => false,
    stop: () => undefined,
    remove: () => null,
    leave: async () => undefined,
  }) as unknown as MusicManager;

const makeContext = (
  session: FakeSession,
  overrides: { voiceEnabled?: boolean } = {},
): { ctx: CommandContext; replies: string[] } => {
  const base = loadConfig({ BOT_EMAIL: 'x@y.z', BOT_PASSWORD: 'pw' });
  const config: AppConfig = { ...base, voice: { enabled: overrides.voiceEnabled ?? true } };
  const replies: string[] = [];
  const ctx: CommandContext = {
    serverId: session.serverId,
    channelId: 'text-1',
    authorId: 'u1',
    authorName: 'Sofi',
    reply: async (content) => {
      replies.push(content);
    },
    manager: makeManager(session),
    membership: { voiceChannels: () => [] } as unknown as MembershipCache,
    voice: {} as unknown as VoiceClient,
    config,
  };
  return { ctx, replies };
};

const baseSession = (overrides: Partial<FakeSession> = {}): FakeSession => ({
  serverId: 's1',
  textChannelId: null,
  voiceChannelId: null,
  current: null,
  queue: [],
  player: null,
  ...overrides,
});

test('help lista los comandos con el prefijo', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('help', [], ctx);
  assert.match(replies[0] ?? '', /!play/);
});

test('queue informa vacío y luego lista', async () => {
  const empty = makeContext(baseSession());
  await handleCommand('queue', [], empty.ctx);
  assert.match(empty.replies[0] ?? '', /vacía/i);

  const withItems = makeContext(
    baseSession({ current: track('A'), queue: [track('B'), track('C')] }),
  );
  await handleCommand('queue', [], withItems.ctx);
  const message = withItems.replies[0] ?? '';
  assert.match(message, /Sonando: A/);
  assert.match(message, /1\. B/);
  assert.match(message, /2\. C/);
});

test('nowplaying sin nada sonando', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('nowplaying', [], ctx);
  assert.match(replies[0] ?? '', /No hay nada sonando/);
});

test('pause sin reproducción', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('pause', [], ctx);
  assert.match(replies[0] ?? '', /nada sonando/i);
});

test('play con voz deshabilitada', async () => {
  const { ctx, replies } = makeContext(baseSession(), { voiceEnabled: false });
  await handleCommand('play', ['algo'], ctx);
  assert.match(replies[0] ?? '', /deshabilitado/);
});

test('play sin canal de voz pide entrar a uno', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('play', ['algo'], ctx);
  assert.match(replies[0] ?? '', /canal de voz/);
});

test('play sin argumentos muestra el uso', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('play', [], ctx);
  assert.match(replies[0] ?? '', /Uso:/);
});

test('clear informa cuando ya estaba vacía', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('clear', [], ctx);
  assert.match(replies[0] ?? '', /ya estaba vacía/);
});

test('remove valida el índice', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('remove', ['x'], ctx);
  assert.match(replies[0] ?? '', /Uso:/);
});

test('skip sin conexión', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('skip', [], ctx);
  assert.match(replies[0] ?? '', /No estoy en un canal de voz/);
});

test('comando desconocido sugiere help', async () => {
  const { ctx, replies } = makeContext(baseSession());
  await handleCommand('banana', [], ctx);
  assert.match(replies[0] ?? '', /banana/);
  assert.match(replies[0] ?? '', /!help/);
});

test('play con link de YouTube aclara que suena la versión de SoundCloud', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'play-yt-'));
  const ytdlp = join(dir, 'yt-dlp');
  writeFileSync(
    ytdlp,
    `#!/bin/sh\necho '{"id":"sc","title":"Chayanne - Y tu te vas","duration":241,"webpage_url":"https://soundcloud.com/x/sc"}'\n`,
  );
  chmodSync(ytdlp, 0o755);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ title: 'Chayanne - Y Tú Te Vas', author_name: 'chayanneVEVO' }), {
      status: 200,
    })) as typeof fetch;
  try {
    const { ctx, replies } = makeContext(
      baseSession({
        voiceChannelId: 'voz-1',
        player: { isConnected: true, isPlaying: false, isPaused: false },
      }),
    );
    ctx.config.media.ytdlpPath = ytdlp;
    await handleCommand('play', ['https://youtu.be/ODsqyfI5R28'], ctx);
    // La canción la anuncia el reproductor (con botones); la respuesta solo aclara el origen.
    assert.doesNotMatch(replies[0] ?? '', /Reproduciendo/);
    assert.match(replies[0] ?? '', /versión de SoundCloud de «Chayanne - Y Tú Te Vas»/);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
