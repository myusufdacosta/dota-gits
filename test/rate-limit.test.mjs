// Tests for api/_lib/rate-limit.js using an in-memory stand-in for Upstash Redis.
// Run with: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDraftLimit, clientIp } from '../api/_lib/rate-limit.js';

function fakeRedis() {
  const store = new Map();
  const ttls = new Map();
  return {
    store, ttls,
    async incr(k) { const v = (store.get(k) || 0) + 1; store.set(k, v); return v; },
    async expire(k, s) { ttls.set(k, s); return 1; },
  };
}

const limits = { perIpPerHour: 3, perDay: 5 };
const NOW = Date.UTC(2026, 11, 6, 20, 15);

test('allows calls up to the per-IP hourly limit, then refuses with 429', async () => {
  const r = fakeRedis();
  for (let i = 0; i < 3; i++) assert.equal((await checkDraftLimit(r, '1.1.1.1', NOW, limits)).ok, true);
  const blocked = await checkDraftLimit(r, '1.1.1.1', NOW, limits);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 429);
  assert.ok(blocked.retryAfter > 0 && blocked.retryAfter <= 3600);
});

test('per-IP limit resets in the next hour', async () => {
  const r = fakeRedis();
  for (let i = 0; i < 4; i++) await checkDraftLimit(r, '1.1.1.1', NOW, limits);
  assert.equal((await checkDraftLimit(r, '1.1.1.1', NOW + 3600_000, limits)).ok, true);
});

test('daily cap holds across many different IPs (the bill ceiling)', async () => {
  const r = fakeRedis();
  let allowed = 0;
  for (let i = 0; i < 50; i++) if ((await checkDraftLimit(r, `10.0.0.${i}`, NOW, limits)).ok) allowed++;
  assert.equal(allowed, limits.perDay);
});

test('blocked per-IP calls do not use up the daily quota', async () => {
  const r = fakeRedis();
  for (let i = 0; i < 10; i++) await checkDraftLimit(r, '1.1.1.1', NOW, limits);
  assert.equal(r.store.get('rl:draft:day:2026-12-06'), 3);
});

test('counters get an expiry so Redis does not fill up', async () => {
  const r = fakeRedis();
  await checkDraftLimit(r, '1.1.1.1', NOW, limits);
  assert.equal(r.ttls.size, 2);
});

test('fails closed when Redis is missing or erroring', async () => {
  assert.equal((await checkDraftLimit(null, '1.1.1.1', NOW, limits)).status, 503);
  const broken = { incr: async () => { throw new Error('down'); }, expire: async () => 1 };
  assert.equal((await checkDraftLimit(broken, '1.1.1.1', NOW, limits)).status, 503);
});

test('clientIp takes the first forwarded address', () => {
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '5.5.5.5, 10.0.0.1' } }), '5.5.5.5');
  assert.equal(clientIp({ headers: { 'x-vercel-forwarded-for': '6.6.6.6' } }), '6.6.6.6');
  assert.equal(clientIp({ headers: {} }), 'unknown');
});
