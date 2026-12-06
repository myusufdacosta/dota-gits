// Vercel serverless function: POST /api/cache-status  { prefix: "hero-benchmark"|"player-profile", ids: [...] }
// Generic version of match-status.js's cache-check pattern — cheap bulk
// check of which ids already have a Redis entry for a given key prefix, so
// the frontend can fetch known-cached ones fast/unthrottled and genuinely
// new ones through the paced, OpenDota-safe path.

import { getRedis } from './_lib/redis.js';

const ALLOWED_PREFIXES = new Set(['hero-benchmark', 'player-profile']);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }

  let prefix, ids;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    prefix = body?.prefix;
    ids = body?.ids;
  } catch (e) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (!ALLOWED_PREFIXES.has(prefix)) {
    return res.status(400).json({ error: 'prefix must be one of: ' + [...ALLOWED_PREFIXES].join(', ') });
  }
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  const redis = getRedis();
  if (!redis) {
    return res.status(200).json({ cached: [], uncached: ids });
  }

  const keys = ids.map((id) => `${prefix}:${id}`);
  let values;
  try {
    values = await redis.mget(...keys);
  } catch (e) {
    console.error(`[cache-status ${prefix}] mget threw:`, e);
    return res.status(200).json({ cached: [], uncached: ids });
  }

  const cached = [];
  const uncached = [];
  ids.forEach((id, i) => {
    (values[i] ? cached : uncached).push(id);
  });

  return res.status(200).json({ cached, uncached });
}
