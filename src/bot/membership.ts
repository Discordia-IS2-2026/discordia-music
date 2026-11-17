import type { Logger } from 'pino';

import { loggerFor } from '../logger.js';
import type { ChannelInfo } from '../types.js';
import type { GatewayClient } from './gateway.js';

/**
 * Cache de los servidores y canales donde el bot es miembro.
 *
 * El exchange de mensajería entrega TODOS los mensajes de la plataforma, así que
 * el bot necesita saber en qué canales puede actuar. Refresca periódicamente
 * (por defecto cada 60 s) recorriendo `GET /servers/me` y los canales de cada uno.
 * El primer refresh es obligatorio antes de aceptar comandos.
 */
export class MembershipCache {
  private readonly log: Logger = loggerFor('membership');
  private readonly channels = new Map<string, ChannelInfo>();
  private readonly serverIds = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private ready = false;

  constructor(
    private readonly gateway: GatewayClient,
    private readonly refreshMs: number,
  ) {}

  get isReady(): boolean {
    return this.ready;
  }

  async refresh(): Promise<void> {
    const servers = await this.gateway.listMyServers();
    const nextChannels = new Map<string, ChannelInfo>();
    const nextServers = new Set<string>();

    for (const server of servers) {
      nextServers.add(server.id);
      try {
        const channels = await this.gateway.listChannels(server.id);
        for (const channel of channels) {
          nextChannels.set(channel.id, channel);
        }
      } catch (error) {
        this.log.warn({ err: error, serverId: server.id }, 'failed to list channels, skipping');
      }
    }

    this.channels.clear();
    for (const [id, channel] of nextChannels) this.channels.set(id, channel);
    this.serverIds.clear();
    for (const id of nextServers) this.serverIds.add(id);
    this.ready = true;

    this.log.info(
      { servers: this.serverIds.size, channels: this.channels.size },
      'membership cache refreshed',
    );
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.refresh().catch((error: unknown) => {
        this.log.warn({ err: error }, 'periodic membership refresh failed');
      });
    }, this.refreshMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  getChannel(channelId: string): ChannelInfo | undefined {
    return this.channels.get(channelId);
  }

  hasServer(serverId: string): boolean {
    return this.serverIds.has(serverId);
  }

  voiceChannels(serverId: string): ChannelInfo[] {
    return [...this.channels.values()].filter(
      (channel) => channel.serverId === serverId && channel.type === 'VOICE',
    );
  }
}
