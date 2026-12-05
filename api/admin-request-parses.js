// Vercel serverless function: GET /api/admin-request-parses?secret=YOUR_SECRET&limit=30
// Scans every tracked Turbo match with 2+ GITS players in it, across the
// full window, and forces a fresh OpenDota parse request for anything
// unparsed that's still within Valve's ~9-day replay-availability window.
//
// Matches older than that window are reported (so you can see how many are
// affected) but never pinged — Valve has already deleted the replay file by
// then, so requesting a parse for those would just fail every time. This is
// not a limitation of this endpoint; it's a hard ceiling on what parsing can
// ever do for old matches, no matter how it's triggered.
//
// `limit` caps how many eligible matches get processed in one call (default
// 30) to stay comfortably inside a serverless function's execution time
// limit. If there's more to do, the response says so — just call it again.

import { getRedis } from './_lib/redis.js';

const FRIEND_IDS = [91262453,103359047,175322242,202328654,313225649,146655393,1411688751,117730952,107039798,885014997];
const DAYS = 182;
const REPLAY_WINDOW_DAYS = 9;
const GAME_MODE_TURBO = 23;

export default async function handler(req, res) {
  const secret = req.query.secret || req.headers['x-admin-secret'];
  if (!process.env.ADMIN_SECRET) {
    return res.status(500).json({
      error: 'ADMIN_SECRET is not set on this project. Add it as an env var in Vercel, redeploy, then retry with ?secret=<that value>.',
    });
  }
  if (secret !== process.env.ADMIN_SECRET) {
    return res.status(401).json({ error: 'Unauthorized — wrong or missing ?secret=' });
  }

  const redis = getRedis();
  if (!redis) {
    return res.status(500).json({ error: 'Redis is not connected on this project yet.' });
  }

  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const base = `${proto}://${req.headers.host}`;

  // 1. gather Turbo matches with 2+ GITS players in them, across the full window
  const matchFriendCount = {};
  const matchStartTime = {};
  const playerListErrors = [];
  for (const id of FRIEND_IDS) {
    try {
      const r = await fetch(`${base}/api/player-matches?id=${id}&days=${DAYS}`);
      if (!r.ok) { playerListErrors.push(`player ${id}: ${r.status}`); continue; }
      const list = await r.json();
      if (!Array.isArray(list)) continue;
      for (const m of list) {
        if (m.game_mode !== GAME_MODE_TURBO) continue;
        matchFriendCount[m.match_id] = (matchFriendCount[m.match_id] || 0) + 1;
        matchStartTime[m.match_id] = m.start_time;
      }
    } catch (e) {
      playerListErrors.push(`player ${id}: ${e.message || e}`);
    }
  }

  const gitsMatchIds = Object.keys(matchFriendCount)
    .filter((id) => matchFriendCount[id] >= 2)
    .map(Number);

  const nowSec = Date.now() / 1000;
  const windowSec = REPLAY_WINDOW_DAYS * 86400;
  const recentIds = [];
  let tooOldToEverParse = 0;
  for (const matchId of gitsMatchIds) {
    const age = nowSec - (matchStartTime[matchId] || 0);
    if (age <= windowSec) recentIds.push(matchId);
    else tooOldToEverParse++;
  }

  // 2. bulk-check which of the recent matches are already confirmed parsed,
  //    OR were already pinged for a parse request recently (a match that was
  //    just requested doesn't become parsed instantly — OpenDota's queue
  //    takes time — so without this second check, a re-run would keep
  //    re-selecting the same "just requested, still pending" matches every
  //    time and never reach the rest of the list).
  let preCheckedParsed = 0, preCheckedRecentlyRequested = 0;
  let unresolvedIds = recentIds;
  if (recentIds.length) {
    try {
      const matchKeys = recentIds.map((id) => `match:v4:${id}`);
      const requestedKeys = recentIds.map((id) => `parse-requested:${id}`);
      const [matchValues, requestedValues] = await Promise.all([
        redis.mget(...matchKeys),
        redis.mget(...requestedKeys),
      ]);
      unresolvedIds = [];
      recentIds.forEach((id, i) => {
        if (matchValues[i] && matchValues[i].parsed) { preCheckedParsed++; return; }
        if (requestedValues[i]) { preCheckedRecentlyRequested++; return; }
        unresolvedIds.push(id);
      });
    } catch (e) {
      unresolvedIds = recentIds;
    }
  }

  // 3. for whatever's genuinely left (never checked, or checked long enough
  //    ago to be worth retrying), force a fresh check: clear any
  //    cached-but-unparsed entry so the next /api/match call is a real cache
  //    miss (a cache HIT would just return the same stale "unparsed" result
  //    without re-checking or re-requesting anything), then re-fetch through
  //    /api/match, which already has the real parse-request + caching logic.
  //    Mark each one as recently-requested afterward so it isn't re-selected
  //    again for the next hour, giving OpenDota's queue time to catch up.
  let alreadyParsed = preCheckedParsed, parseRequestsJustSent = 0, stillUnparsed = 0, errors = 0, processed = 0;
  const toProcess = unresolvedIds.slice(0, limit);

  for (const matchId of toProcess) {
    processed++;
    try {
      let cached = null;
      try { cached = await redis.get(`match:v4:${matchId}`); } catch (e) {}
      if (cached && cached.parsed) { alreadyParsed++; continue; } // shouldn't happen post-precheck, but safe either way
      if (cached && !cached.parsed) {
        try { await redis.del(`match:v4:${matchId}`); } catch (e) {}
      }
      const r = await fetch(`${base}/api/match?id=${matchId}`);
      if (!r.ok) { errors++; continue; }
      const isParsedNow = r.headers.get('x-parsed') === 'true';
      if (isParsedNow) {
        alreadyParsed++;
      } else {
        stillUnparsed++;
        parseRequestsJustSent++;
        try { await redis.set(`parse-requested:${matchId}`, '1', { ex: 3600 }); } catch (e) {}
      }
    } catch (e) {
      errors++;
    }
    await new Promise((resolve) => setTimeout(resolve, 150)); // stay gentle on OpenDota
  }

  return res.status(200).json({
    totalGitsMatchesInWindow: gitsMatchIds.length,
    tooOldToEverParse,
    tooOldNote: tooOldToEverParse > 0
      ? `${tooOldToEverParse} unparsed match(es) are older than Valve's ~${REPLAY_WINDOW_DAYS}-day replay window — the replay file is already gone from their servers, so these can never be parsed no matter how many times this is run.`
      : undefined,
    withinReplayWindow: recentIds.length,
    alreadyParsedBeforeThisCall: preCheckedParsed,
    recentlyRequestedSkipped: preCheckedRecentlyRequested,
    processedThisCall: processed,
    remainingToProcess: Math.max(0, unresolvedIds.length - processed),
    alreadyParsed,
    parseRequestsJustSent,
    errors,
    playerListErrors: playerListErrors.length ? playerListErrors : undefined,
    note: parseRequestsJustSent > 0
      ? 'Parsing takes OpenDota some time to actually finish. Reload the page again in a few minutes to see the results, and re-run this endpoint if remainingToProcess is above 0.'
      : (unresolvedIds.length > processed ? 'Re-run this endpoint (same URL) to continue processing the rest.' : undefined),
  });
}
