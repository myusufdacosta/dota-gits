// Vercel serverless function: GET /api/hero-benchmark?hero_id=1
// Proxies + caches OpenDota's per-hero stat benchmarks (percentile
// distributions across their whole tracked player base), used to estimate
// what medal a player's Turbo performance would correspond to. Changes
// slowly (roughly per patch), so cached hard.

import { getRedis } from './_lib/redis.js';

const TTL_SECONDS = 7 * 24 * 60 * 60;

export default async function handler(req, res) {
  const heroId = req.query.hero_id;
  if (!heroId || !/^\d+$/.test(String(heroId))) {
    return res.status(400).json({ error: 'missing or invalid hero_id' });
  }
  const key = `hero-benchmark:${heroId}`;
  const redis = getRedis();

  if (!redis) {
    console.warn(`[hero-benchmark ${heroId}] No Redis env vars found — caching disabled`);
  } else {
    try {
      const cached = await redis.get(key);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json(cached);
      }
    } catch (e) {
      console.error(`[hero-benchmark ${heroId}] Redis read threw:`, e);
    }
  }

  let data;
  try {
    const odRes = await fetch(`https://api.opendota.com/api/benchmarks?hero_id=${heroId}`);
    if (odRes.status === 429) {
      return res.status(429).json({ error: 'OpenDota rate limited this request' });
    }
    if (!odRes.ok) {
      return res.status(odRes.status).json({ error: 'OpenDota error ' + odRes.status });
    }
    data = await odRes.json();
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach OpenDota: ' + (e.message || e) });
  }

  const result = data?.result || data;

  if (redis && result) {
    try {
      await redis.set(key, result, { ex: TTL_SECONDS });
    } catch (e) {
      console.error(`[hero-benchmark ${heroId}] Redis write threw:`, e);
    }
  }

  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Cache', 'MISS');
  return res.status(200).json(result);
}
