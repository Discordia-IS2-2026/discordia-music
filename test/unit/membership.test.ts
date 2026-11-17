import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GatewayClient } from '../../src/bot/gateway.js';
import { MembershipCache } from '../../src/bot/membership.js';
import type { ChannelInfo, ServerSummary } from '../../src/types.js';

const channel = (id: string, serverId: string, type: 'TEXT' | 'VOICE'): ChannelInfo => ({
  id,
  serverId,
  name: id,
  type,
  topic: null,
  categoryId: null,
  position: 0,
  createdAt: new Date(0).toISOString(),
});

const makeGateway = (
  servers: ServerSummary[],
  channels: Record<string, ChannelInfo[]>,
): GatewayClient =>
  ({
    listMyServers: async () => servers,
    listChannels: async (serverId: string) => channels[serverId] ?? [],
  }) as unknown as GatewayClient;

test('refresh llena el cache de servidores y canales', async () => {
  const gateway = makeGateway(
    [{ id: 's1', name: 'Uno', iconUrl: null, ownerId: 'o' }],
    { s1: [channel('c1', 's1', 'TEXT'), channel('v1', 's1', 'VOICE')] },
  );
  const cache = new MembershipCache(gateway, 60_000);
  assert.equal(cache.isReady, false);
  await cache.refresh();
  assert.equal(cache.isReady, true);
  assert.equal(cache.hasServer('s1'), true);
  assert.equal(cache.hasServer('s2'), false);
  assert.equal(cache.getChannel('c1')?.type, 'TEXT');
  assert.deepEqual(
    cache.voiceChannels('s1').map((c) => c.id),
    ['v1'],
  );
});

test('errores por servidor no rompen el refresh', async () => {
  const gateway = {
    listMyServers: async () => [
      { id: 's1', name: 'Uno', iconUrl: null, ownerId: 'o' },
      { id: 's2', name: 'Dos', iconUrl: null, ownerId: 'o' },
    ],
    listChannels: async (serverId: string) => {
      if (serverId === 's1') throw new Error('boom');
      return [channel('c2', 's2', 'TEXT')];
    },
  } as unknown as GatewayClient;
  const cache = new MembershipCache(gateway, 60_000);
  await cache.refresh();
  assert.equal(cache.hasServer('s1'), true);
  assert.equal(cache.getChannel('c2')?.serverId, 's2');
  assert.equal(cache.getChannel('c1'), undefined);
});
