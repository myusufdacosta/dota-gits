// Vercel serverless function: GET /api/match?id=12345
// Shared cache for one match's trimmed detail, backed by Upstash Redis.
// Any GITS member who's already loaded a given match saves everyone else
// from re-pulling it from OpenDota. Match data is immutable once the game
// is finished, so this is cached forever (no TTL).

import { getRedis } from './_lib/redis.js';

export default async function handler(req, res) {
  const id = req.query.id;
  if (!id || !/^\d+$/.test(String(id))) {
    return res.status(400).json({ error: 'missing or invalid match id' });
  }
  const key = `match:v4:${id}`;
  const redis = getRedis();

  if (!redis) {
    console.warn(`[match ${id}] No Redis env vars found — caching disabled`);
  } else {
    try {
      const cached = await redis.get(key);
      if (cached) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json(cached);
      }
    } catch (e) {
      console.error(`[match ${id}] Redis read threw:`, e);
    }
  }

  // not cached — pull fresh from OpenDota
  let full;
  try {
    const odRes = await fetch(`https://api.opendota.com/api/matches/${id}`);
    if (odRes.status === 429) {
      return res.status(429).json({ error: 'OpenDota rate limited this request' });
    }
    if (!odRes.ok) {
      return res.status(odRes.status).json({ error: 'OpenDota error ' + odRes.status });
    }
    full = await odRes.json();
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach OpenDota: ' + (e.message || e) });
  }
  if (!full || !Array.isArray(full.players)) {
    return res.status(502).json({ error: 'Malformed OpenDota response for match ' + id });
  }

  // OpenDota only fills in wards/healing/net worth/buybacks/phase data once a
  // match has been through their replay parser. `version` is null until that
  // happens. But Dota 2 replays expire from Valve's servers after roughly a
  // week — so parsing is only ever possible for genuinely recent matches.
  // Anything older than that can never parse successfully no matter how many
  // times we ask, so there's no point requesting a parse or retrying it —
  // that data is cached permanently as-is, same as a confirmed-parsed match.
  const REPLAY_WINDOW_DAYS = 9; // conservative buffer under Valve's ~7-10 day expiry
  const isParsed = full.version != null;
  const ageDays = full.start_time ? (Date.now() / 1000 - full.start_time) / 86400 : Infinity;
  const mightStillParse = !isParsed && ageDays <= REPLAY_WINDOW_DAYS;

  if (mightStillParse) {
    fetch(`https://api.opendota.com/api/request/${id}`, { method: 'POST' }).catch((e) => {
      console.error(`[match ${id}] parse request failed:`, e);
    });
  }

  const trimmed = {
    match_id: full.match_id,
    radiant_win: full.radiant_win,
    duration: full.duration,
    start_time: full.start_time,
    game_mode: full.game_mode,
    parsed: isParsed,
    players: full.players.map((p) => ({
      account_id: p.account_id ?? null,
      player_slot: p.player_slot,
      hero_id: p.hero_id,
      kills: p.kills || 0,
      deaths: p.deaths || 0,
      assists: p.assists || 0,
      last_hits: p.last_hits || 0,
      denies: p.denies || 0,
      gold_per_min: p.gold_per_min || 0,
      xp_per_min: p.xp_per_min || 0,
      hero_damage: p.hero_damage || 0,
      hero_healing: p.hero_healing || 0,
      tower_damage: p.tower_damage || 0,
      net_worth: p.net_worth ?? p.total_gold ?? 0,
      obs_placed: p.obs_placed || 0,
      sen_placed: p.sen_placed || 0,
      buyback_count: Array.isArray(p.buyback_log) ? p.buyback_log.length : 0,
      party_id: p.party_id ?? null,
      is_roaming: p.is_roaming ?? null,
      lane_role: p.lane_role ?? null,
      // per-minute snapshots (only present on parsed matches) — used to break
      // a game into laning/mid/late phases instead of just the final total
      gold_t: Array.isArray(p.gold_t) ? p.gold_t : null,
      xp_t: Array.isArray(p.xp_t) ? p.xp_t : null,
      lh_t: Array.isArray(p.lh_t) ? p.lh_t : null,
    })),
  };

  if (redis) {
    try {
      if (mightStillParse) {
        await redis.set(key, trimmed, { ex: 24 * 60 * 60 }); // retry in ~1 day, replay might still be there
      } else {
        await redis.set(key, trimmed); // permanent — either parsed, or too old to ever parse now
      }
    } catch (e) {
      console.error(`[match ${id}] Redis write threw:`, e);
    }
  }

  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('X-Cache', 'MISS');
  res.setHeader('X-Parsed', String(isParsed));
  return res.status(200).json(trimmed);
}
