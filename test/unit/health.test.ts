import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { createHealthServer } from '../../src/health.js';
import type { HealthCheck } from '../../src/health.js';

const get = async (server: { address: () => unknown }, path: string) => {
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

test('/livez responde 200 y /readyz según los checks', async () => {
  const checks: HealthCheck[] = [{ name: 'ok', run: async () => true }];
  const server = createHealthServer(checks);
  server.listen(0);
  await once(server, 'listening');
  try {
    assert.equal((await get(server, '/livez')).status, 200);
    assert.equal((await get(server, '/readyz')).status, 200);
    assert.equal((await get(server, '/nada')).status, 404);
  } finally {
    server.close();
  }
});

test('/readyz responde 503 y nombra el check que falla', async () => {
  const server = createHealthServer([
    { name: 'bueno', run: async () => true },
    { name: 'malo', run: async () => false },
  ]);
  server.listen(0);
  await once(server, 'listening');
  try {
    const response = await get(server, '/readyz');
    assert.equal(response.status, 503);
    assert.deepEqual(response.body.checks, [
      { name: 'bueno', ok: true },
      { name: 'malo', ok: false },
    ]);
  } finally {
    server.close();
  }
});

test('/readyz trata una excepción como check fallido', async () => {
  const server = createHealthServer([
    {
      name: 'explota',
      run: async () => {
        throw new Error('boom');
      },
    },
  ]);
  server.listen(0);
  await once(server, 'listening');
  try {
    assert.equal((await get(server, '/readyz')).status, 503);
  } finally {
    server.close();
  }
});
