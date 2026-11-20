import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { hasBotClaim } from '../../src/bot/auth.js';

const jwtWith = (payload: Record<string, unknown>): string =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'firma'].join('.');

describe('hasBotClaim', () => {
  it('reconoce el claim bot: true que emite discordia-users', () => {
    assert.equal(hasBotClaim(jwtWith({ sub: 'u', rol: 'user', type: 'access', bot: true })), true);
  });

  it('una cuenta común (sin claim) no es bot', () => {
    assert.equal(hasBotClaim(jwtWith({ sub: 'u', rol: 'user', type: 'access' })), false);
  });

  it('solo cuenta el booleano true', () => {
    assert.equal(hasBotClaim(jwtWith({ bot: 'true' })), false);
    assert.equal(hasBotClaim(jwtWith({ bot: 1 })), false);
  });

  it('un token mal formado no rompe: no es bot', () => {
    assert.equal(hasBotClaim('no-es-un-jwt'), false);
    assert.equal(hasBotClaim('a.%%%.c'), false);
  });
});

import { afterEach, beforeEach } from 'node:test';

import { BotAuth } from '../../src/bot/auth.js';

type Call = { url: string; body: unknown };
type Reply = { status: number; body?: unknown };

/** fetch simulado: responde en orden y anota cada llamada. */
const mockFetch = (replies: Reply[]): Call[] => {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    const reply = replies.shift();
    if (!reply) throw new Error(`fetch inesperado a ${String(url)}`);
    return new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return calls;
};

const session = (token: string) => ({
  access_token: token,
  refresh_token: 'refresh-1',
  expires_in: 3600,
  user: { id: 'bot-id', name: 'MusicBot', email: 'bot@x.com' },
});

describe('BotAuth', () => {
  const realFetch = globalThis.fetch;
  let auth: BotAuth;
  beforeEach(() => {
    auth = new BotAuth('http://gw', 'MusicBot', 'bot@x.com', 'Secreta123');
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('login: guarda la sesión y detecta la cuenta de servicio', async () => {
    const token = jwtWith({ sub: 'bot-id', bot: true });
    const calls = mockFetch([{ status: 200, body: session(token) }]);

    assert.equal(auth.isServiceAccount, false); // sin token todavía
    assert.equal(await auth.ensureToken(), token);
    assert.equal(auth.userId, 'bot-id');
    assert.equal(auth.name, 'MusicBot');
    assert.equal(auth.isServiceAccount, true);
    assert.deepEqual(calls[0], { url: 'http://gw/auth/login', body: { email: 'bot@x.com', password: 'Secreta123' } });
  });

  it('una cuenta sin el claim no es de servicio', async () => {
    mockFetch([{ status: 200, body: session(jwtWith({ sub: 'bot-id' })) }]);
    await auth.ensureToken();
    assert.equal(auth.isServiceAccount, false);
  });

  it('ensureToken reutiliza un token vigente sin pedir otro', async () => {
    const calls = mockFetch([{ status: 200, body: session('t1') }]);
    await auth.ensureToken();
    assert.equal(await auth.ensureToken(), 't1');
    assert.equal(calls.length, 1);
  });

  it('primer arranque: si el login falla, registra la cuenta', async () => {
    const calls = mockFetch([{ status: 401 }, { status: 201, body: session('nuevo') }]);

    assert.equal(await auth.login(), 'nuevo');
    assert.equal(calls[1]!.url, 'http://gw/auth/register');
    assert.deepEqual(calls[1]!.body, { name: 'MusicBot', email: 'bot@x.com', password: 'Secreta123' });
  });

  it('si tampoco puede registrarse, falla con el detalle', async () => {
    mockFetch([{ status: 401 }, { status: 409, body: { detail: 'email en uso' } }]);
    await assert.rejects(auth.login(), /register 409 .*email en uso/);
  });

  it('forceRefresh renueva con el refresh token', async () => {
    const calls = mockFetch([
      { status: 200, body: session('t1') },
      { status: 200, body: { access_token: 't2', refresh_token: 'refresh-1', expires_in: 3600 } },
    ]);
    await auth.login();

    assert.equal(await auth.forceRefresh(), 't2');
    assert.deepEqual(calls[1], { url: 'http://gw/auth/refresh', body: { refresh_token: 'refresh-1' } });
  });

  it('si el refresh falla, vuelve a loguearse', async () => {
    mockFetch([
      { status: 200, body: session('t1') },
      { status: 401 },
      { status: 200, body: session('t3') },
    ]);
    await auth.login();
    assert.equal(await auth.forceRefresh(), 't3');
  });

  it('forceRefresh sin sesión previa hace login', async () => {
    mockFetch([{ status: 200, body: session('t1') }]);
    assert.equal(await auth.forceRefresh(), 't1');
  });

  it('ensureToken con el token por vencer usa el refresh (y si falla, login)', async () => {
    mockFetch([
      { status: 200, body: { ...session('t1'), expires_in: 10 } }, // vence en < 30 s
      { status: 500 },
      { status: 200, body: session('t4') },
    ]);
    await auth.login();
    assert.equal(await auth.ensureToken(), 't4');
  });
});
