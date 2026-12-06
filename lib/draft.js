// Draft helper — pure logic, no DOM/fetch. Loaded by index.html as a classic
// script (functions become globals) and by test/draft.test.js via require().
//
// Everything is computed from the group's own tracked games (INSTANCES rows:
// { account_id, match_id, hero_id, position, win }), so it costs nothing to run
// and reflects what has actually worked for GITS, not generic hero theory.

const DRAFT_MIN_GAMES = 2;      // ignore heroes/pairs with fewer games than this
const DRAFT_PRIOR_GAMES = 10;   // smoothing: pretend every hero starts at 5-5
// A suggested pick needs this many games in the role, with a break-even or
// better record, when the player has any such hero. Tuned on real GITS data:
// without it, 3-0 flukes beat heroes a player is 11-7 or 14-9 on. Set to 10
// at the user's request so suggestions rest on a real track record.
const DRAFT_PICK_MIN_GAMES = 10;
const DRAFT_AVOID_MIN_GAMES = 3;
const DRAFT_AVOID_MAX_WR = 0.35;

// Win rate pulled toward 50% when the sample is small, so a 2-0 hero doesn't
// outrank a 14-4 one.
function draftSmoothedWinRate(wins, games) {
  return (wins + DRAFT_PRIOR_GAMES / 2) / (games + DRAFT_PRIOR_GAMES);
}

function draftTally(rows, keyFn) {
  const byKey = new Map();
  rows.forEach((r) => {
    const k = keyFn(r);
    const t = byKey.get(k) || { key: k, games: 0, wins: 0 };
    t.games += 1;
    if (r.win) t.wins += 1;
    byKey.set(k, t);
  });
  return [...byKey.values()].map((t) => ({
    ...t,
    winRate: t.wins / t.games,
    score: draftSmoothedWinRate(t.wins, t.games),
  }));
}

// A player's heroes at one position, best first. Falls back to every position
// (flagged with anyPosition) when they have too little history in that role.
function draftHeroPool(instances, accountId, position) {
  const mine = instances.filter((r) => r.account_id === accountId);
  const atPos = mine.filter((r) => r.position === position);
  let anyPosition = false;
  let pool = draftTally(atPos, (r) => r.hero_id).filter((h) => h.games >= DRAFT_MIN_GAMES);
  if (pool.length < 2) {
    anyPosition = true;
    pool = draftTally(mine, (r) => r.hero_id).filter((h) => h.games >= DRAFT_MIN_GAMES);
  }
  pool = pool
    .map(({ key, ...rest }) => ({ hero_id: key, ...rest }))
    .sort((a, b) => b.score - a.score || b.games - a.games);
  return { pool, anyPosition };
}

// Heroes the player keeps losing on at this position.
function draftAvoidList(instances, accountId, position) {
  return draftTally(
    instances.filter((r) => r.account_id === accountId && r.position === position),
    (r) => r.hero_id
  )
    .filter((h) => h.games >= DRAFT_AVOID_MIN_GAMES && h.winRate <= DRAFT_AVOID_MAX_WR)
    .map(({ key, ...rest }) => ({ hero_id: key, ...rest }))
    .sort((a, b) => a.winRate - b.winRate || b.games - a.games)
    .slice(0, 3);
}

// Rows grouped by match, keeping only players who were on the same side.
function draftMatchesById(instances, accountIds) {
  const wanted = new Set(accountIds);
  const byMatch = new Map();
  instances.forEach((r) => {
    if (!wanted.has(r.account_id)) return;
    if (!byMatch.has(r.match_id)) byMatch.set(r.match_id, []);
    byMatch.get(r.match_id).push(r);
  });
  return byMatch;
}

// Record of this exact group playing together (all selected players in one match).
function draftStackRecord(instances, accountIds) {
  let games = 0, wins = 0;
  draftMatchesById(instances, accountIds).forEach((rows) => {
    const ids = new Set(rows.map((r) => r.account_id));
    if (accountIds.every((id) => ids.has(id))) {
      games += 1;
      if (rows[0].win) wins += 1;
    }
  });
  return { games, wins, winRate: games ? wins / games : null };
}

// Hero pairings between two selected players that have history together.
function draftPairs(instances, accountIds) {
  const rows = [];
  draftMatchesById(instances, accountIds).forEach((matchRows) => {
    for (let i = 0; i < matchRows.length; i++) {
      for (let j = i + 1; j < matchRows.length; j++) {
        let a = matchRows[i], b = matchRows[j];
        if (a.win !== b.win) continue; // opposite teams
        if (a.account_id > b.account_id) [a, b] = [b, a];
        rows.push({ a, b, win: a.win });
      }
    }
  });
  return draftTally(rows, (r) => `${r.a.account_id}:${r.a.hero_id}|${r.b.account_id}:${r.b.hero_id}`)
    .filter((p) => p.games >= DRAFT_MIN_GAMES)
    .map((p) => {
      const [left, right] = p.key.split('|').map((s) => s.split(':').map(Number));
      return {
        a: { account_id: left[0], hero_id: left[1] },
        b: { account_id: right[0], hero_id: right[1] },
        games: p.games, wins: p.wins, winRate: p.winRate, score: p.score,
      };
    });
}

// Choose one hero per player, no hero twice, maximising first how many
// players get a pick and then the total smoothed win rate. Exhaustive search
// over each player's top few heroes: at most 5 players x 6 heroes, so it's
// instant, and unlike a greedy pass it won't hand one player a hero that
// leaves a teammate with nothing.
const DRAFT_SEARCH_DEPTH = 6;
function draftBestAssignment(pools) {
  const lists = pools.map((pool) => pool.slice(0, DRAFT_SEARCH_DEPTH));
  let best = { count: -1, total: -1, picks: [] };
  const used = new Set();
  const current = [];
  (function search(i, count, total) {
    if (i === lists.length) {
      if (count > best.count || (count === best.count && total > best.total + 1e-9)) {
        best = { count, total, picks: current.slice() };
      }
      return;
    }
    for (const h of lists[i]) {
      if (used.has(h.hero_id)) continue;
      used.add(h.hero_id); current.push(h);
      search(i + 1, count + 1, total + h.score);
      used.delete(h.hero_id); current.pop();
    }
    current.push(null);
    search(i + 1, count, total);
    current.pop();
  })(0, 0, 0);
  return best.picks;
}

// Main entry: selections = [{ account_id, position }]. Returns one suggested
// hero per player (no hero used twice), two alternatives each, heroes to
// avoid, the best and worst hero pairings in the group, and the stack record.
function suggestDraft(instances, selections) {
  const pools = selections.map((s) => ({
    ...s,
    ...draftHeroPool(instances, s.account_id, s.position),
    avoid: draftAvoidList(instances, s.account_id, s.position),
  }));

  // Heroes on a player's avoid list are never suggested to them.
  const usable = pools.map((p) => {
    const avoidIds = new Set(p.avoid.map((h) => h.hero_id));
    return p.pool.filter((h) => !avoidIds.has(h.hero_id));
  });

  // Prefer proven heroes; fall back to small samples only for a player who
  // has no proven hero in this role.
  const pick = draftBestAssignment(usable.map((pool) => {
    const proven = pool.filter((h) => h.games >= DRAFT_PICK_MIN_GAMES && h.winRate >= 0.5);
    return proven.length ? proven : pool;
  }));
  const takenIds = new Set(pick.filter(Boolean).map((h) => h.hero_id));

  const players = pools.map((p, idx) => ({
    account_id: p.account_id,
    position: p.position,
    anyPosition: p.anyPosition,
    pick: pick[idx],
    smallSample: !!pick[idx] && pick[idx].games < DRAFT_PICK_MIN_GAMES,
    // Alternatives: at least break-even after smoothing, and not a hero
    // already suggested to someone else.
    alternatives: usable[idx]
      .filter((h) => h.score >= 0.5 && !takenIds.has(h.hero_id))
      .slice(0, 2),
    avoid: p.avoid,
  }));

  const ids = selections.map((s) => s.account_id);
  const pairs = draftPairs(instances, ids);
  const picked = new Map(players.filter((p) => p.pick).map((p) => [p.account_id, p.pick.hero_id]));
  const isPicked = (side) => picked.get(side.account_id) === side.hero_id;

  return {
    players,
    stack: draftStackRecord(instances, ids),
    // Suggested picks that have already won together, strongest first.
    pickedPairs: pairs.filter((p) => isPicked(p.a) && isPicked(p.b) && p.winRate >= 0.5)
      .sort((x, y) => y.score - x.score).slice(0, 3),
    bestPairs: pairs.filter((p) => p.winRate >= 0.6).sort((x, y) => y.score - x.score).slice(0, 5),
    worstPairs: pairs.filter((p) => p.games >= DRAFT_AVOID_MIN_GAMES && p.winRate <= DRAFT_AVOID_MAX_WR)
      .sort((x, y) => x.score - y.score).slice(0, 3),
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    suggestDraft, draftHeroPool, draftAvoidList, draftPairs, draftStackRecord, draftSmoothedWinRate,
  };
}
