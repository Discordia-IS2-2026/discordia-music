import type { Logger } from 'pino';

import { loggerFor } from '../logger.js';
import type { ChannelInfo, MessageComponent, PublicUser, ServerSummary } from '../types.js';
import type { BotAuth } from './auth.js';

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

/**
 * Cliente HTTP del gateway con el JWT del bot.
 *
 * Reintenta una vez tras un 401 (renueva el token). Todo lo que el bot necesita
 * hablar con Discordia pasa por acá: servidores, canales y envío de mensajes.
 */
export class GatewayClient {
  private readonly log: Logger = loggerFor('gateway');

  constructor(
    private readonly auth: BotAuth,
    private readonly baseUrl: string,
  ) {}

  /** Servidores donde el bot ya es miembro: `GET /servers/me`. */
  async listMyServers(): Promise<ServerSummary[]> {
    const body = await this.request<{ data: ServerSummary[] }>('GET', '/servers/me');
    return body.data ?? [];
  }

  /** Canales de un servidor: `GET /servers/:id/channels`. */
  async listChannels(serverId: string): Promise<ChannelInfo[]> {
    return this.request<ChannelInfo[]>('GET', `/servers/${encodeURIComponent(serverId)}/channels`);
  }

  /**
   * Publica un mensaje como el bot: `POST /channels/:id/messages`. Con
   * `components`, el mensaje lleva botones (solo una cuenta bot puede). Devuelve
   * el id del mensaje creado.
   */
  async sendMessage(
    channelId: string,
    content: string,
    components?: readonly MessageComponent[],
  ): Promise<{ messageId: string }> {
    const message = await this.request<{ messageId: string }>(
      'POST',
      `/channels/${encodeURIComponent(channelId)}/messages`,
      {
        clientMsgId: crypto.randomUUID(),
        content,
        ...(components && components.length > 0 ? { components } : {}),
      },
    );
    return { messageId: message.messageId };
  }

  /** Cambia los botones de un mensaje del bot (`[]` los saca): `PUT .../components`. */
  async setComponents(
    channelId: string,
    messageId: string,
    components: readonly MessageComponent[],
  ): Promise<void> {
    await this.request(
      'PUT',
      `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/components`,
      { components },
    );
  }

  /** Se une a un servidor por código de invitación: `POST /invites/:code/join`. */
  async joinInvite(code: string): Promise<{ serverId: string; alreadyMember: boolean }> {
    return this.request('POST', `/invites/${encodeURIComponent(code)}/join`);
  }

  /** Perfiles públicos de autores: `GET /users?ids=...` (máx. 100 por request). */
  async getUsersByIds(ids: string[]): Promise<PublicUser[]> {
    if (ids.length === 0) return [];
    const query = ids.map(encodeURIComponent).join(',');
    return this.request<PublicUser[]>('GET', `/users?ids=${query}`);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response = await this.send(method, path, body, await this.auth.ensureToken());
    if (response.status === 401) {
      this.log.debug({ method, path }, 'gateway returned 401, refreshing token');
      response = await this.send(method, path, body, await this.auth.forceRefresh());
    }
    if (!response.ok) {
      const detail = (await safeText(response)) || response.statusText;
      throw new GatewayError(response.status, `${method} ${path} -> ${response.status}: ${detail}`);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private send(
    method: string,
    path: string,
    body: unknown,
    token: string,
  ): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }
}

const safeText = async (response: Response): Promise<string> => {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return '';
  }
};
