import type { Logger } from 'pino';

import type { MessageComponent, Track } from '../types.js';

/** Ids de los botones del reproductor (los recibe el bot en `message.interaction`). */
export const PLAYER_TOGGLE = 'music:toggle';
export const PLAYER_SKIP = 'music:skip';

export const PLAYER_COMPONENTS: readonly MessageComponent[] = [
  { type: 'button', id: PLAYER_TOGGLE, label: 'Pausar o reanudar', emoji: '⏯️' },
  { type: 'button', id: PLAYER_SKIP, label: 'Saltar canción', emoji: '⏭️' },
];

/** Lo que el panel necesita del gateway. */
export interface PlayerMessages {
  sendMessage(
    channelId: string,
    content: string,
    components?: readonly MessageComponent[],
  ): Promise<{ messageId: string }>;
  setComponents(channelId: string, messageId: string, components: readonly MessageComponent[]): Promise<void>;
}

interface PanelMessage {
  channelId: string;
  messageId: string;
}

export const formatPlayerDuration = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds)) return '--:--';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

/** Texto del reproductor (con markdown). */
export const playerText = (track: Track): string =>
  `🎶 **Ahora suena:** ${track.title} (${formatPlayerDuration(track.durationSec)}) — pedida por ${track.requestedByName}`;

/**
 * El mensaje-reproductor de cada servidor: cada vez que arranca una canción se
 * manda uno nuevo con ⏯️ ⏭️, y al anterior se le sacan los botones (así solo el
 * de la canción actual es clickeable). Cuando no suena nada más, el último
 * también los pierde. Los errores solo se loguean: la música sigue igual.
 */
export class NowPlayingPanel {
  private readonly panels = new Map<string, PanelMessage>();
  /** Una cadena por servidor: un mensaje nuevo no se cruza con el retiro del anterior. */
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly messages: PlayerMessages,
    private readonly log: Logger,
  ) {}

  /** ¿Es el reproductor vigente de ese servidor? (los viejos ya no tienen botones). */
  isCurrent(serverId: string, messageId: string): boolean {
    return this.panels.get(serverId)?.messageId === messageId;
  }

  /** Servidor cuyo reproductor vigente es `messageId`, si hay. */
  serverFor(messageId: string): string | null {
    for (const [serverId, panel] of this.panels) if (panel.messageId === messageId) return serverId;
    return null;
  }

  show(serverId: string, channelId: string, track: Track): Promise<void> {
    return this.enqueue(serverId, async () => {
      await this.retireNow(serverId);
      const { messageId } = await this.messages.sendMessage(channelId, playerText(track), PLAYER_COMPONENTS);
      this.panels.set(serverId, { channelId, messageId });
    });
  }

  retire(serverId: string): Promise<void> {
    return this.enqueue(serverId, () => this.retireNow(serverId));
  }

  /** Espera a que termine lo pendiente (tests y apagado). */
  async idle(): Promise<void> {
    await Promise.all(this.queues.values());
  }

  private async retireNow(serverId: string): Promise<void> {
    const panel = this.panels.get(serverId);
    if (!panel) return;
    this.panels.delete(serverId);
    await this.messages.setComponents(panel.channelId, panel.messageId, []);
  }

  private enqueue(serverId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(serverId) ?? Promise.resolve();
    const next = previous
      .then(task)
      .catch((error: unknown) => this.log.warn({ err: error, serverId }, 'no pude actualizar el reproductor'));
    this.queues.set(serverId, next);
    return next;
  }
}
