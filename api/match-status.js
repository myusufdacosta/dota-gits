// Vercel serverless function: POST /api/match-status  { ids: [123, 456, ...] }
// Cheap bulk check of which match ids are already in the shared Redis cache.
// Lets the frontend split "already cached, fetch fast" from "genuinely new,
// fetch paced" instead of throttling every single match request the same way
// regardless of whether it actually needs to hit OpenDota.

import { getRedis } from './_lib/redis.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }

  let ids;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    ids = body?.ids;
  } catch (e) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: 'ids must be a non-empty array' });
  }

  const redis = getRedis();
  if (!redis) {
    // no shared cache connected — tell the client to treat everything as
    // uncached so it falls back to the safe, OpenDota-paced path
    return res.status(200).json({ cached: [], uncached: ids });
  }

  const keys = ids.map((id) => `match:v4:${id}`);
  let values;
  try {
    values = await redis.mget(...keys);
  } catch (e) {
    console.error('[match-status] mget threw:', e);
    return res.status(200).json({ cached: [], uncached: ids });
  }

  const cached = [];
  const uncached = [];
  ids.forEach((id, i) => {
    (values[i] ? cached : uncached).push(id);
  });

  return res.status(200).json({ cached, uncached });
}
