import type { Logger } from 'pino';

import { loggerFor } from '../logger.js';

export interface VoiceJoin {
  url: string;
  token: string;
  room: string;
}

/**
 * Cliente de discordia-voice para el bot.
 *
 * El bot llama al servicio de voz DIRECTO (no por el gateway) con su propio JWT:
 * discordia-voice verifica el JWT con el mismo secreto, así que no hace falta que
 * el gateway exponga /voice para el bot. Así el bot queda sujeto al mismo
 * check-membership y permiso de conectar a voz que un usuario normal.
 */
export class VoiceClient {
  private readonly log: Logger = loggerFor('voice');

  constructor(
    private readonly baseUrl: string,
    private readonly getToken: () => Promise<string>,
  ) {}

  async join(channelId: string): Promise<VoiceJoin> {
    const response = await this.request('POST', `/voice/channels/${encodeURIComponent(channelId)}/join`);
    return (await response.json()) as VoiceJoin;
  }

  async participants(channelId: string): Promise<{ userId: string }[]> {
    const response = await this.request(
      'GET',
      `/voice/channels/${encodeURIComponent(channelId)}/participants`,
    );
    const body = (await response.json()) as { participants?: { userId: string }[] };
    return body.participants ?? [];
  }

  private async request(method: string, path: string): Promise<Response> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.getToken()}` },
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`voice ${method} ${path} -> ${response.status}: ${detail.slice(0, 300)}`);
    }
    return response;
  }
}
