import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { MusicManager } from '../../src/music/manager.js';
import type { Track } from '../../src/types.js';
import type { VoiceClient } from '../../src/voice/client.js';

const TIMEOUT = 60_000;

const track = (title: string): Track => ({
  id: title,
  title,
  durationSec: 125,
  query: title,
  requestedBy: 'u1',
  requestedByName: 'Sofi',
});

// Reproductor falso: conectado, y "suena" mientras haya stream.
const fakePlayer = () => {
  const player = {
    isConnected: true,
    isPlaying: false,
    isPaused: false,
    disconnects: 0,
    connect: async () => undefined,
    play: async () => {
      player.isPlaying = true;
      player.isPaused = false;
    },
    skip: () => {
      player.isPlaying = false;
      player.isPaused = false;
    },
    pause: () => {
      player.isPaused = true;
    },
    resume: () => {
      player.isPaused = false;
    },
    disconnect: async () => {
      player.disconnects += 1;
      player.isConnected = false;
    },
  };
  return player;
};

const setup = (idleTimeoutMs = TIMEOUT) => {
  const left: { serverId: string; textChannelId: string | null }[] = [];
  const manager = new MusicManager({
    voice: {} as VoiceClient,
    media: { ytdlpPath: '', ffmpegPath: '', proxy: undefined, maxQueue: 10 },
    idleTimeoutMs,
    onIdleLeft: (serverId, textChannelId) => left.push({ serverId, textChannelId }),
  });
  const player = fakePlayer();
  const session = manager.getSession('s1');
  session.player = player as unknown as typeof session.player;
  return { manager, player, session, left };
};

// Deja correr el leave() asíncrono que dispara el timer
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('MusicManager: salida por inactividad', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  it('sale solo si se une y no reproduce nada, y avisa en el chat', async () => {
    const { manager, player, session, left } = setup();
    await manager.joinVoice('s1', 'voz-1');
    session.textChannelId = 'text-1';

    mock.timers.tick(TIMEOUT - 1);
    await flush();
    assert.equal(player.disconnects, 0);

    mock.timers.tick(1);
    await flush();
    assert.equal(player.disconnects, 1);
    assert.equal(session.player, null);
    assert.deepEqual(left, [{ serverId: 's1', textChannelId: 'text-1' }]);
  });

  it('mientras suena no sale; cuando se termina la cola arranca a contar', async () => {
    const { manager, player, left } = setup();
    await manager.enqueue('s1', 'text-1', 'voz-1', track('A'));

    mock.timers.tick(TIMEOUT * 3);
    await flush();
    assert.equal(player.disconnects, 0);

    // Terminó la canción y no hay más en la cola
    player.isPlaying = false;
    await manager.advance('s1');
    mock.timers.tick(TIMEOUT);
    await flush();
    assert.equal(player.disconnects, 1);
    assert.equal(left.length, 1);
  });

  it('en pausa cuenta como inactivo; reanudar cancela la salida', async () => {
    const { manager, player } = setup();
    await manager.enqueue('s1', 'text-1', 'voz-1', track('A'));

    manager.pause('s1');
    mock.timers.tick(TIMEOUT - 1);
    manager.resume('s1');
    mock.timers.tick(TIMEOUT * 2);
    await flush();
    assert.equal(player.disconnects, 0);

    manager.pause('s1');
    mock.timers.tick(TIMEOUT);
    await flush();
    assert.equal(player.disconnects, 1);
  });

  it('una canción nueva antes del plazo cancela la salida', async () => {
    const { manager, player } = setup();
    await manager.joinVoice('s1', 'voz-1');
    mock.timers.tick(TIMEOUT - 1);
    await manager.enqueue('s1', 'text-1', 'voz-1', track('A'));
    mock.timers.tick(TIMEOUT * 2);
    await flush();
    assert.equal(player.disconnects, 0);
  });

  it('!stop deja al bot en el canal pero arranca a contar', async () => {
    const { manager, player } = setup();
    await manager.enqueue('s1', 'text-1', 'voz-1', track('A'));
    manager.stop('s1');
    mock.timers.tick(TIMEOUT);
    await flush();
    assert.equal(player.disconnects, 1);
  });

  it('si ya salió con !leave, el timer no hace nada', async () => {
    const { manager, player, left } = setup();
    await manager.joinVoice('s1', 'voz-1');
    await manager.leave('s1');
    mock.timers.tick(TIMEOUT * 2);
    await flush();
    assert.equal(player.disconnects, 1);
    assert.equal(left.length, 0);
  });

  it('con timeout 0 no sale nunca', async () => {
    const { manager, player } = setup(0);
    await manager.joinVoice('s1', 'voz-1');
    mock.timers.tick(TIMEOUT * 100);
    await flush();
    assert.equal(player.disconnects, 0);
  });
});
