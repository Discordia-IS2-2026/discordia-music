import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCommand, resolveCommandName } from '../../src/commands/parser.js';

test('parseCommand extrae nombre y args', () => {
  assert.deepEqual(parseCommand('!play algo', '!'), { name: 'play', args: ['algo'] });
  assert.deepEqual(parseCommand('!play', '!'), { name: 'play', args: [] });
  assert.deepEqual(parseCommand('  !PLAY  a   b ', '!'), { name: 'play', args: ['a', 'b'] });
});

test('parseCommand ignora lo que no es comando', () => {
  assert.equal(parseCommand('hola mundo', '!'), null);
  assert.equal(parseCommand('!', '!'), null);
  assert.equal(parseCommand('', '!'), null);
  assert.equal(parseCommand('   ', '!'), null);
});

test('resolveCommandName mapea alias', () => {
  assert.equal(resolveCommandName('p'), 'play');
  assert.equal(resolveCommandName('q'), 'queue');
  assert.equal(resolveCommandName('np'), 'nowplaying');
  assert.equal(resolveCommandName('s'), 'skip');
  assert.equal(resolveCommandName('play'), 'play');
});
