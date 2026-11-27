import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../../src/config.js';

test('loadConfig exige BOT_EMAIL y BOT_PASSWORD', () => {
  assert.throws(() => loadConfig({}), /BOT_EMAIL/);
  assert.throws(() => loadConfig({ BOT_EMAIL: 'x@y.z' }), /BOT_PASSWORD/);
});

test('loadConfig aplica defaults', () => {
  const config = loadConfig({ BOT_EMAIL: 'x@y.z', BOT_PASSWORD: 'pw' });
  assert.equal(config.port, 4055);
  assert.equal(config.gatewayUrl, 'http://localhost:3000');
  assert.equal(config.voiceServiceUrl, 'http://localhost:4040');
  assert.equal(config.bot.commandPrefix, '!');
  assert.equal(config.rabbitmq.messagingExchange, 'discordia.messaging');
  assert.equal(config.voice.enabled, true);
  assert.equal(config.media.maxQueue, 50);
  assert.equal(config.voice.idleTimeoutSeconds, 120);
});

test('loadConfig respeta overrides y quita la barra final', () => {
  const config = loadConfig({
    BOT_EMAIL: 'x@y.z',
    BOT_PASSWORD: 'pw',
    GATEWAY_URL: 'http://gw:3000/',
    COMMAND_PREFIX: '$',
    MUSIC_VOICE_ENABLED: 'false',
    MUSIC_MAX_QUEUE: '10',
    MUSIC_IDLE_TIMEOUT_SECONDS: '0',
  });
  assert.equal(config.gatewayUrl, 'http://gw:3000');
  assert.equal(config.bot.commandPrefix, '$');
  assert.equal(config.voice.enabled, false);
  assert.equal(config.media.maxQueue, 10);
  assert.equal(config.voice.idleTimeoutSeconds, 0);
});

test('loadConfig falla con enteros inválidos', () => {
  assert.throws(
    () => loadConfig({ BOT_EMAIL: 'x@y.z', BOT_PASSWORD: 'pw', PORT: 'no' }),
    /Invalid value for PORT/,
  );
});
