// Vercel serverless function: GET /api/player-matches?id=91262453&days=182
// Short-TTL shared cache for a player's match list, since this changes
// every time someone finishes a new game.

import { getRedis } from './_lib/redis.js';

const TTL_SECONDS = 10 * 60;

export default async function handler(req, res) {
  const id = req.query.id;
  const days = req.query.days || '90';
  if (!id || !/^\d+$/.test(String(id))) {
    return res.status(400).json({ error: 'missing or invalid account id' });
  }
  const key = `player-matches:${id}:${days}`;
  const redis = getRedis();

  if (!redis) {
    console.warn(`[player-matches ${id}] No Redis env vars found — caching disabled`);
  } else {
    try {
      const cached = await redis.get(key);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json(cached);
      }
    } catch (e) {
      console.error(`[player-matches ${id}] Redis read threw:`, e);
    }
  }

  let list;
  try {
    const odRes = await fetch(
      `https://api.opendota.com/api/players/${id}/matches?date=${days}&significant=0`
    );
    if (odRes.status === 429) {
      return res.status(429).json({ error: 'OpenDota rate limited this request' });
    }
    if (!odRes.ok) {
      return res.status(odRes.status).json({ error: 'OpenDota error ' + odRes.status });
    }
    list = await odRes.json();
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach OpenDota: ' + (e.message || e) });
  }

  if (redis && Array.isArray(list)) {
    try {
      await redis.set(key, list, { ex: TTL_SECONDS });
    } catch (e) {
      console.error(`[player-matches ${id}] Redis write threw:`, e);
    }
  }

  res.setHeader('Cache-Control', 'public, max-age=60');
  res.setHeader('X-Cache', 'MISS');
  return res.status(200).json(list);
}
