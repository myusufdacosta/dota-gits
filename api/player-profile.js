// Vercel serverless function: GET /api/player-profile?id=91262453
// Long-TTL shared cache for a player's persona name / avatar.

import { getRedis } from './_lib/redis.js';

const TTL_SECONDS = 24 * 60 * 60;

export default async function handler(req, res) {
  const id = req.query.id;
  if (!id || !/^\d+$/.test(String(id))) {
    return res.status(400).json({ error: 'missing or invalid account id' });
  }
  const key = `player-profile:${id}`;
  const redis = getRedis();

  if (!redis) {
    console.warn(`[player-profile ${id}] No Redis env vars found — caching disabled`);
  } else {
    try {
      const cached = await redis.get(key);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json(cached);
      }
    } catch (e) {
      console.error(`[player-profile ${id}] Redis read threw:`, e);
    }
  }

  let profile;
  try {
    const odRes = await fetch(`https://api.opendota.com/api/players/${id}`);
    if (odRes.status === 429) {
      return res.status(429).json({ error: 'OpenDota rate limited this request' });
    }
    if (!odRes.ok) {
      return res.status(odRes.status).json({ error: 'OpenDota error ' + odRes.status });
    }
    profile = await odRes.json();
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach OpenDota: ' + (e.message || e) });
  }

  if (redis && profile) {
    try {
      await redis.set(key, profile, { ex: TTL_SECONDS });
    } catch (e) {
      console.error(`[player-profile ${id}] Redis write threw:`, e);
    }
  }

  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('X-Cache', 'MISS');
  return res.status(200).json(profile);
}
