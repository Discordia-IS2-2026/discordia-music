import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Logger } from 'pino';

import { GatewayError } from '../bot/gateway.js';

/** Ruta que expone el gateway como `/music/join` (ver discordia-gateway). */
const JOIN_PATH = '/music/join';
const MAX_BODY_BYTES = 4 * 1024;

export interface JoinInviteResult {
  serverId: string;
  alreadyMember: boolean;
}

export interface JoinHandlerDeps {
  joinInvite: (code: string) => Promise<JoinInviteResult>;
  refreshMembership: () => Promise<void>;
  /** Si está definido, exige el header `x-internal-token` que manda el gateway. */
  internalToken: string | undefined;
  log: Logger;
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
};

const headerValue = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

const readBody = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('body too large');
    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
};

/**
 * Endpoint para que la web agregue el bot a un servidor con una invitación.
 *
 * La web crea la invitación con su propio usuario (el gateway valida el JWT y
 * reenvía) y después llama acá. El bot canjea el código con su propia cuenta,
 * igual que en el arranque con `BOT_INVITE_CODE`.
 *
 * Devuelve `true` si la request era para este handler; `false` deja seguir al
 * servidor de salud.
 */
export const createJoinHandler =
  (deps: JoinHandlerDeps) =>
  async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if ((req.url ?? '').split('?')[0] !== JOIN_PATH) return false;

    if (req.method !== 'POST') {
      json(res, 405, { detail: 'method not allowed' });
      return true;
    }

    if (deps.internalToken && headerValue(req.headers['x-internal-token']) !== deps.internalToken) {
      json(res, 401, { detail: 'no autorizado' });
      return true;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      json(res, 400, { detail: 'body inválido' });
      return true;
    }

    const rawCode = (payload as { code?: unknown } | null)?.code;
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    if (!code) {
      json(res, 400, { detail: 'falta el código de invitación' });
      return true;
    }

    try {
      const result = await deps.joinInvite(code);
      await deps
        .refreshMembership()
        .catch((error: unknown) =>
          deps.log.warn({ err: error }, 'no se pudo refrescar la membresía tras unir el bot'),
        );
      json(res, 200, { serverId: result.serverId, alreadyMember: result.alreadyMember });
    } catch (error) {
      deps.log.warn({ err: error }, 'no se pudo unir el bot al servidor por invitación');
      const status =
        error instanceof GatewayError && error.status >= 400 && error.status < 500
          ? error.status
          : 502;
      json(res, status, {
        detail:
          status === 502
            ? 'no se pudo unir el bot al servidor'
            : 'la invitación es inválida, venció o no tenés permiso',
      });
    }

    return true;
  };
