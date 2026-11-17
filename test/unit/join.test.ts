import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import pino from 'pino';

import { GatewayError } from '../../src/bot/gateway.js';
import { createHealthServer } from '../../src/health.js';
import { createJoinHandler } from '../../src/http/joinHandler.js';
import type { JoinHandlerDeps } from '../../src/http/joinHandler.js';

const log = pino({ level: 'silent' });

const start = async (overrides: Partial<JoinHandlerDeps> = {}) => {
  const calls = { joined: [] as string[], refreshed: 0 };
  const deps: JoinHandlerDeps = {
    joinInvite: async (code) => {
      calls.joined.push(code);
      return { serverId: 'server-1', alreadyMember: false };
    },
    refreshMembership: async () => {
      calls.refreshed += 1;
    },
    internalToken: undefined,
    log,
    ...overrides,
  };
  const server = createHealthServer([], [createJoinHandler(deps)]);
  server.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { server, calls, url: `http://127.0.0.1:${port}` };
};

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${url}/music/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

test('POST /music/join une al bot y refresca la membresía', async () => {
  const { server, calls, url } = await start();
  try {
    const response = await post(url, { code: 'invite-code' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { serverId: 'server-1', alreadyMember: false });
    assert.deepEqual(calls.joined, ['invite-code']);
    assert.equal(calls.refreshed, 1);
  } finally {
    server.close();
  }
});

test('POST /music/join exige el token interno cuando está configurado', async () => {
  const { server, calls, url } = await start({ internalToken: 'secreto' });
  try {
    const unauthorized = await post(url, { code: 'invite-code' });
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(calls.joined, []);

    const ok = await post(url, { code: 'invite-code' }, { 'x-internal-token': 'secreto' });
    assert.equal(ok.status, 200);
  } finally {
    server.close();
  }
});

test('POST /music/join valida el body y el código', async () => {
  const { server, url } = await start();
  try {
    assert.equal((await post(url, { code: '   ' })).status, 400);
    assert.equal((await post(url, {})).status, 400);
    assert.equal(
      (
        await fetch(`${url}/music/join`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{',
        })
      ).status,
      400,
    );
  } finally {
    server.close();
  }
});

test('POST /music/join traduce un código inválido a 404', async () => {
  const { server, url } = await start({
    joinInvite: async () => {
      throw new GatewayError(404, 'invitation is invalid or unavailable');
    },
  });
  try {
    assert.equal((await post(url, { code: 'nope' })).status, 404);
  } finally {
    server.close();
  }
});

test('GET /music/join responde 405 y /livez sigue funcionando', async () => {
  const { server, url } = await start();
  try {
    assert.equal((await fetch(`${url}/music/join`)).status, 405);
    assert.equal((await fetch(`${url}/livez`)).status, 200);
  } finally {
    server.close();
  }
});
