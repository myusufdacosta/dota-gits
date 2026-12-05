// Vercel serverless function: GET /api/admin-clean-unparsed?secret=YOUR_SECRET
// One-time cleanup tool: deletes only cached matches whose `parsed` status is
// unknown (cached before parse-tracking was added), leaving all correctly
// labeled matches (parsed or confirmed-unparsed) untouched. Safe to run
// anytime — it never deletes a match with known-good data.
//
// Setup: add an ADMIN_SECRET env var in Vercel (any random string), redeploy,
// then visit this URL with ?secret=<that value> in a browser.

import { getRedis } from './_lib/redis.js';

export default async function handler(req, res) {
  const secret = req.query.secret || req.headers['x-admin-secret'];
  if (!process.env.ADMIN_SECRET) {
    return res.status(500).json({
      error: 'ADMIN_SECRET is not set on this project. Add it as an env var in Vercel (Settings → Environment Variables), redeploy, then retry with ?secret=<that value>.',
    });
  }
  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(401).json({ error: 'Unauthorized — wrong or missing ?secret=' });
  }

  const redis = getRedis();
  if (!redis) {
    return res.status(500).json({ error: 'Redis is not connected on this project yet.' });
  }

  let keys;
  try {
    keys = await redis.keys('match:*');
  } catch (e) {
    return res.status(502).json({ error: 'Failed to list match keys: ' + (e.message || e) });
  }

  if (!keys.length) {
    return res.status(200).json({ totalMatches: 0, deleted: 0, kept: 0 });
  }

  let values;
  try {
    values = await redis.mget(...keys);
  } catch (e) {
    return res.status(502).json({ error: 'Failed to fetch match values: ' + (e.message || e) });
  }

  const toDelete = [];
  keys.forEach((key, i) => {
    const val = values[i];
    if (!val || val.parsed === undefined) toDelete.push(key);
  });

  let deletedCount = 0;
  if (toDelete.length) {
    try {
      deletedCount = await redis.del(...toDelete);
    } catch (e) {
      return res.status(502).json({
        error: 'Failed to delete keys: ' + (e.message || e),
        wouldHaveDeleted: toDelete.length,
      });
    }
  }

  return res.status(200).json({
    totalMatches: keys.length,
    deleted: deletedCount,
    kept: keys.length - deletedCount,
    note: 'Deleted matches will be re-fetched (and re-checked for parse status) the next time the page loads.',
  });
}
