import http from 'node:http';

export interface HealthCheck {
  name: string;
  run: () => Promise<boolean>;
}

/** Handler adicional (p. ej. /music/join). Devuelve true si atendió la request. */
export type ExtraRequestHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
) => Promise<boolean> | boolean;

const json = (res: http.ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
};

/**
 * Servidor de salud. `/livez` no toca dependencias; `/readyz` corre los checks
 * (RabbitMQ, cache de membresía, sesión del bot) y nombra el que falla.
 *
 * Los `handlers` extra se evalúan antes del ruteo de salud; así el bot puede
 * exponer endpoints propios (por ejemplo, la invitación desde la web) en el
 * mismo puerto.
 */
export const createHealthServer = (
  checks: HealthCheck[],
  handlers: ExtraRequestHandler[] = [],
): http.Server =>
  http.createServer((req, res) => {
    void (async () => {
      for (const handler of handlers) {
        if (await handler(req, res)) return;
      }

      if (req.method !== 'GET') {
        json(res, 405, { detail: 'method not allowed' });
        return;
      }
      if (req.url === '/livez') {
        json(res, 200, { status: 'ok' });
        return;
      }
      if (req.url === '/readyz') {
        const results = await Promise.all(
          checks.map(async (check) => ({
            name: check.name,
            ok: await check.run().catch(() => false),
          })),
        );
        const ok = results.every((result) => result.ok);
        json(res, ok ? 200 : 503, { status: ok ? 'ready' : 'not ready', checks: results });
        return;
      }
      json(res, 404, { detail: 'not found' });
    })();
  });
