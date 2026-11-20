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
