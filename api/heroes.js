// Vercel serverless function: GET /api/heroes
// Hero list + role tags barely ever change (only on patches).

import { getRedis } from './_lib/redis.js';

const TTL_SECONDS = 7 * 24 * 60 * 60;

export default async function handler(req, res) {
  const key = 'heroes';
  const redis = getRedis();

  if (!redis) {
    console.warn('[heroes] No Redis env vars found — caching disabled');
  } else {
    try {
      const cached = await redis.get(key);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json(cached);
      }
    } catch (e) {
      console.error('[heroes] Redis read threw:', e);
    }
  }

  let heroes;
  try {
    const odRes = await fetch('https://api.opendota.com/api/heroes');
    if (!odRes.ok) {
      return res.status(odRes.status).json({ error: 'OpenDota error ' + odRes.status });
    }
    heroes = await odRes.json();
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach OpenDota: ' + (e.message || e) });
  }

  if (redis && Array.isArray(heroes)) {
    try {
      await redis.set(key, heroes, { ex: TTL_SECONDS });
    } catch (e) {
      console.error('[heroes] Redis write threw:', e);
    }
  }

  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Cache', 'MISS');
  return res.status(200).json(heroes);
}
