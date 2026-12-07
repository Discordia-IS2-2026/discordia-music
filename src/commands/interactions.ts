import type { MusicManager } from '../music/manager.js';
import { PLAYER_SKIP, PLAYER_TOGGLE } from '../music/nowPlaying.js';
import type { NowPlayingPanel } from '../music/nowPlaying.js';
import type { MessageInteractionEvent } from '../types.js';

export interface InteractionDeps {
  manager: Pick<MusicManager, 'getSession' | 'isPaused' | 'pause' | 'resume' | 'skip'>;
  panel: Pick<NowPlayingPanel, 'serverFor'>;
  /** Id de la cuenta del bot: solo se atienden los botones de sus mensajes. */
  botUserId: () => string | null;
  authorName: (userId: string) => Promise<string>;
  reply: (channelId: string, content: string) => Promise<unknown>;
}

/**
 * Alguien tocó ⏯️ o ⏭️ en el reproductor. Hace lo mismo que `!pause`/`!resume`
 * y `!skip`, y avisa en el canal quién lo hizo. Los botones de un reproductor
 * viejo (ya sin botones) o de otro bot se ignoran.
 */
export const handleInteraction = async (
  event: MessageInteractionEvent,
  deps: InteractionDeps,
): Promise<void> => {
  if (event.messageAuthorId !== deps.botUserId()) return;
  const serverId = deps.panel.serverFor(event.messageId);
  if (!serverId) return;
  const session = deps.manager.getSession(serverId);
  if (!session.current) return;

  if (event.componentId === PLAYER_TOGGLE) {
    const name = await deps.authorName(event.userId);
    if (deps.manager.isPaused(serverId)) {
      if (deps.manager.resume(serverId)) await deps.reply(event.channelId, `▶ ${name} reanudó la música.`);
    } else if (deps.manager.pause(serverId)) {
      await deps.reply(event.channelId, `⏸ ${name} pausó la música.`);
    }
    return;
  }

  if (event.componentId === PLAYER_SKIP) {
    const name = await deps.authorName(event.userId);
    const skipped = session.current.title;
    // Primero el aviso: después llega el reproductor de la siguiente.
    await deps.reply(event.channelId, `⏭ ${name} saltó «${skipped}».`);
    const next = await deps.manager.skip(serverId);
    if (!next) await deps.reply(event.channelId, 'No queda nada más en la cola.');
  }
};
