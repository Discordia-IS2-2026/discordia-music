import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import pino from 'pino';

import { handleInteraction } from '../../src/commands/interactions.js';
import type { InteractionDeps } from '../../src/commands/interactions.js';
import { MusicManager } from '../../src/music/manager.js';
import { NowPlayingPanel, PLAYER_COMPONENTS, PLAYER_SKIP, PLAYER_TOGGLE, playerText } from '../../src/music/nowPlaying.js';
import type { MessageComponent, MessageInteractionEvent, Track } from '../../src/types.js';
import type { VoiceClient } from '../../src/voice/client.js';

const log = pino({ level: 'silent' });

const track = (title: string): Track => ({
  id: title,
  title,
  durationSec: 125,
  query: title,
  requestedBy: 'u1',
  requestedByName: 'Sofi',
});

type Call =
  | { kind: 'send'; channelId: string; content: string; components?: readonly MessageComponent[] }
  | { kind: 'set'; channelId: string; messageId: string; components: readonly MessageComponent[] };

const fakeMessages = () => {
  const calls: Call[] = [];
  let next = 0;
  return {
    calls,
    sendMessage: async (channelId: string, content: string, components?: readonly MessageComponent[]) => {
      calls.push({ kind: 'send', channelId, content, components });
      next += 1;
      return { messageId: `m${next}` };
    },
    setComponents: async (channelId: string, messageId: string, components: readonly MessageComponent[]) => {
      calls.push({ kind: 'set', channelId, messageId, components });
    },
  };
};

describe('NowPlayingPanel', () => {
  it('manda el reproductor con ⏯️ ⏭️ y le saca los botones al anterior', async () => {
    const messages = fakeMessages();
    const panel = new NowPlayingPanel(messages, log);

    await panel.show('s1', 'text-1', track('Primera'));
    await panel.show('s1', 'text-1', track('Segunda'));

    assert.deepEqual(messages.calls, [
      { kind: 'send', channelId: 'text-1', content: playerText(track('Primera')), components: PLAYER_COMPONENTS },
      { kind: 'set', channelId: 'text-1', messageId: 'm1', components: [] },
      { kind: 'send', channelId: 'text-1', content: playerText(track('Segunda')), components: PLAYER_COMPONENTS },
    ]);
    assert.equal(panel.isCurrent('s1', 'm2'), true);
    assert.equal(panel.serverFor('m1'), null);
    assert.match(playerText(track('Primera')), /\*\*Ahora suena:\*\* Primera \(2:05\) — pedida por Sofi/);
  });

  it('al terminar la cola el último pierde los botones; retirar dos veces no hace nada', async () => {
    const messages = fakeMessages();
    const panel = new NowPlayingPanel(messages, log);
    await panel.show('s1', 'text-1', track('Única'));

    await panel.retire('s1');
    await panel.retire('s1');

    assert.equal(messages.calls.filter((call) => call.kind === 'set').length, 1);
    assert.equal(panel.serverFor('m1'), null);
  });

  it('un error del gateway no rompe nada', async () => {
    const panel = new NowPlayingPanel(
      {
        sendMessage: async () => {
          throw new Error('caído');
        },
        setComponents: async () => undefined,
      },
      log,
    );
    await panel.show('s1', 'text-1', track('X'));
    assert.equal(panel.serverFor('m1'), null);
  });
});

describe('MusicManager avisa cuándo empieza y termina la música', () => {
  const fakePlayer = () => ({
    isConnected: true,
    isPlaying: true,
    isPaused: false,
    play: async () => undefined,
    skip: () => undefined,
    disconnect: async () => undefined,
  });

  it('skip con cola anuncia la siguiente; sin cola, el fin', async () => {
    const started: string[] = [];
    let ended = 0;
    const manager = new MusicManager({
      voice: {} as VoiceClient,
      media: { ytdlpPath: '', ffmpegPath: '', proxy: undefined, maxQueue: 10 },
      onTrackStarted: (_server, channel, current) => started.push(`${channel}:${current.title}`),
      onPlaybackEnded: () => {
        ended += 1;
      },
    });
    const session = manager.getSession('s1');
    session.player = fakePlayer() as unknown as typeof session.player;
    session.textChannelId = 'text-1';
    session.current = track('A');
    session.queue = [track('B')];

    await manager.skip('s1');
    await manager.skip('s1');

    assert.deepEqual(started, ['text-1:B']);
    assert.equal(ended, 1);
  });
});

describe('MusicManager: pausa, cola y salida', () => {
  const setup = () => {
    let ended = 0;
    const started: string[] = [];
    const player = {
      isConnected: true,
      isPlaying: true,
      isPaused: false,
      play: async () => undefined,
      skip: () => undefined,
      disconnect: async () => undefined,
      pause() {
        this.isPaused = true;
      },
      resume() {
        this.isPaused = false;
      },
    };
    const manager = new MusicManager({
      voice: {} as VoiceClient,
      media: { ytdlpPath: '', ffmpegPath: '', proxy: undefined, maxQueue: 10 },
      onTrackStarted: (_server, _channel, current) => started.push(current.title),
      onPlaybackEnded: () => {
        ended += 1;
      },
    });
    const session = manager.getSession('s1');
    session.player = player as unknown as typeof session.player;
    session.textChannelId = 'text-1';
    session.current = track('A');
    session.queue = [track('B'), track('C')];
    return { manager, session, started, ended: () => ended };
  };

  it('pausa y reanuda una sola vez', () => {
    const { manager } = setup();
    assert.equal(manager.isPaused('s1'), false);
    assert.equal(manager.pause('s1'), true);
    assert.equal(manager.pause('s1'), false);
    assert.equal(manager.isPaused('s1'), true);
    assert.equal(manager.resume('s1'), true);
    assert.equal(manager.resume('s1'), false);
    assert.equal(manager.isPlaying('s1'), true);
    assert.equal(manager.isPaused('otro'), false);
  });

  it('remove saca de la cola; stop corta y avisa el fin', () => {
    const { manager, session, ended } = setup();
    assert.equal(manager.remove('s1', 2)?.title, 'C');
    assert.equal(manager.remove('s1', 5), null);
    assert.equal(manager.remove('otro', 1), null);
    manager.stop('s1');
    assert.equal(session.current, null);
    assert.deepEqual(session.queue, []);
    assert.equal(ended(), 1);
  });

  it('cuando termina una canción arranca la siguiente; al vaciarse, el fin', async () => {
    const { manager, started, ended } = setup();
    await manager.advance('s1');
    await manager.advance('s1');
    await manager.advance('s1');
    assert.deepEqual(started, ['B', 'C']);
    assert.equal(ended(), 1);
  });

  it('salir del canal (o apagar) también avisa el fin', async () => {
    const { manager, session, ended } = setup();
    await manager.shutdown();
    assert.equal(session.player, null);
    assert.equal(ended(), 1);
    await manager.leave('otro');
  });
});

describe('handleInteraction', () => {
  const event = (componentId: string, messageId = 'm1'): MessageInteractionEvent => ({
    channelId: 'text-1',
    messageId,
    messageAuthorId: 'bot',
    componentId,
    userId: 'u2',
  });

  const setup = (paused = false) => {
    const replies: string[] = [];
    const actions: string[] = [];
    let isPaused = paused;
    const deps: InteractionDeps = {
      manager: {
        getSession: () => ({ current: track('Tema') }) as ReturnType<MusicManager['getSession']>,
        isPaused: () => isPaused,
        pause: () => {
          actions.push('pause');
          isPaused = true;
          return true;
        },
        resume: () => {
          actions.push('resume');
          isPaused = false;
          return true;
        },
        skip: async () => {
          actions.push('skip');
          return null;
        },
      },
      panel: { serverFor: (messageId) => (messageId === 'm1' ? 's1' : null) },
      botUserId: () => 'bot',
      authorName: async () => 'Ana',
      reply: async (_channel, content) => {
        replies.push(content);
      },
    };
    return { deps, replies, actions };
  };

  it('⏯️ pausa si está sonando y reanuda si está en pausa', async () => {
    const playing = setup(false);
    await handleInteraction(event(PLAYER_TOGGLE), playing.deps);
    assert.deepEqual(playing.actions, ['pause']);
    assert.deepEqual(playing.replies, ['⏸ Ana pausó la música.']);

    const paused = setup(true);
    await handleInteraction(event(PLAYER_TOGGLE), paused.deps);
    assert.deepEqual(paused.actions, ['resume']);
    assert.deepEqual(paused.replies, ['▶ Ana reanudó la música.']);
  });

  it('⏭️ salta y avisa quién; si no queda nada lo dice', async () => {
    const { deps, replies, actions } = setup();
    await handleInteraction(event(PLAYER_SKIP), deps);
    assert.deepEqual(actions, ['skip']);
    assert.deepEqual(replies, ['⏭ Ana saltó «Tema».', 'No queda nada más en la cola.']);
  });

  it('ignora reproductores viejos, mensajes de otro autor y botones desconocidos', async () => {
    const { deps, replies, actions } = setup();
    await handleInteraction(event(PLAYER_SKIP, 'viejo'), deps);
    await handleInteraction({ ...event(PLAYER_SKIP), messageAuthorId: 'otro' }, deps);
    await handleInteraction(event('music:loop'), deps);
    assert.deepEqual(actions, []);
    assert.deepEqual(replies, []);
  });
});
