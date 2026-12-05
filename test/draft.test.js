// Unit tests for lib/draft.js — pure logic only.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  suggestDraft, draftHeroPool, draftAvoidList, draftPairs, draftStackRecord, draftSmoothedWinRate,
} = require('../lib/draft.js');

const A = 1, B = 2, C = 3;
let nextMatch = 1;
// Adds `n` matches where each [account, hero, position] row played together.
function games(rows, n, win, out) {
  for (let i = 0; i < n; i++) {
    const match_id = nextMatch++;
    rows.forEach(([account_id, hero_id, position]) => out.push({ account_id, hero_id, position, match_id, win }));
  }
  return out;
}

test('smoothing ranks a big winning sample above a tiny perfect one', () => {
  assert.ok(draftSmoothedWinRate(14, 18) > draftSmoothedWinRate(2, 2));
});

test('hero pool uses the requested position and sorts best first', () => {
  const I = [];
  games([[A, 10, 1]], 6, true, I); games([[A, 10, 1]], 2, false, I);   // hero 10: 6-2
  games([[A, 20, 1]], 3, true, I); games([[A, 20, 1]], 3, false, I);   // hero 20: 3-3
  games([[A, 30, 5]], 9, true, I);                                     // other position
  const { pool, anyPosition } = draftHeroPool(I, A, 1);
  assert.equal(anyPosition, false);
  assert.deepEqual(pool.map((h) => h.hero_id), [10, 20]);
});

test('hero pool falls back to any position with too little role history', () => {
  const I = [];
  games([[A, 30, 5]], 4, true, I); games([[A, 40, 4]], 3, true, I);
  const { pool, anyPosition } = draftHeroPool(I, A, 1);
  assert.equal(anyPosition, true);
  assert.equal(pool.length, 2);
});

test('one-off heroes are ignored', () => {
  const I = games([[A, 10, 1]], 1, true, []);
  assert.equal(draftHeroPool(I, A, 1).pool.length, 0);
});

test('avoid list flags heroes with a clear losing record at that position', () => {
  const I = [];
  games([[A, 50, 2]], 1, true, I); games([[A, 50, 2]], 4, false, I);   // 1-4
  games([[A, 60, 2]], 2, false, I);                                    // too few games
  assert.deepEqual(draftAvoidList(I, A, 2).map((h) => h.hero_id), [50]);
});

test('no hero is suggested twice; the contested hero goes to the better record', () => {
  const I = [];
  games([[A, 10, 1]], 8, true, I);                                     // A: 8-0 on 10
  games([[B, 10, 2]], 3, true, I); games([[B, 10, 2]], 2, false, I);   // B: 3-2 on 10
  games([[B, 20, 2]], 3, true, I); games([[B, 20, 2]], 3, false, I);   // B: 3-3 on 20
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 2 }]);
  assert.equal(d.players[0].pick.hero_id, 10);
  assert.equal(d.players[1].pick.hero_id, 20);
});

test('a player with no usable history gets no pick rather than a crash', () => {
  const I = games([[A, 10, 1]], 3, true, []);
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: C, position: 3 }]);
  assert.equal(d.players[1].pick, null);
  assert.deepEqual(d.players[1].alternatives, []);
});

test('stack record counts only matches with every selected player', () => {
  const I = [];
  games([[A, 10, 1], [B, 20, 5]], 3, true, I);
  games([[A, 10, 1], [B, 20, 5]], 1, false, I);
  games([[A, 10, 1]], 5, false, I);                                    // A solo: not counted
  assert.deepEqual(draftStackRecord(I, [A, B]), { games: 4, wins: 3, winRate: 0.75 });
});

test('pairs only count teammates, and picked pairs are reported', () => {
  const I = [];
  games([[A, 10, 1], [B, 20, 5]], 4, true, I);
  // A and B on opposite teams in one match: must not count as a pairing
  I.push({ account_id: A, hero_id: 10, position: 1, match_id: 999, win: true });
  I.push({ account_id: B, hero_id: 20, position: 5, match_id: 999, win: false });
  const pairs = draftPairs(I, [A, B]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].games, 4);
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 5 }]);
  assert.equal(d.pickedPairs.length, 1);
  assert.equal(d.bestPairs.length, 1);
});

test('worst pairs flag combos that keep losing together', () => {
  const I = [];
  games([[A, 10, 1], [B, 20, 5]], 4, false, I);
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 5 }]);
  assert.equal(d.worstPairs.length, 1);
  assert.equal(d.worstPairs[0].wins, 0);
});

test('never suggests a hero the player keeps losing on, even as an alternative', () => {
  const I = [];
  games([[A, 50, 1]], 1, true, I); games([[A, 50, 1]], 4, false, I);   // 1-4: avoid
  games([[A, 60, 1]], 3, false, I); games([[A, 60, 1]], 2, true, I);   // 2-3: below break-even
  games([[A, 70, 1]], 4, true, I);                                     // 4-0
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 2 }]);
  assert.equal(d.players[0].pick.hero_id, 70);
  assert.deepEqual(d.players[0].alternatives, []);
  assert.deepEqual(d.players[0].avoid.map((h) => h.hero_id), [50]);
});

test('picked pairs are capped at three', () => {
  const I = games([[A, 10, 1], [B, 20, 2], [C, 30, 3], [4, 40, 4]], 5, true, []);
  const sel = [A, B, C, 4].map((account_id, i) => ({ account_id, position: i + 1 }));
  assert.equal(suggestDraft(I, sel).pickedPairs.length, 3);
});

test('assignment works for the whole team, not just the strongest single record', () => {
  // A's best is hero 99 (3-0) but A is also 6-2 on hero 1; B only plays 99 (6-2).
  // Greedy would give 99 to A and leave B with nothing.
  const I = [];
  games([[A, 99, 1]], 3, true, I);
  games([[A, 1, 1]], 6, true, I); games([[A, 1, 1]], 2, false, I);
  games([[B, 99, 3]], 6, true, I); games([[B, 99, 3]], 2, false, I);
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 3 }]);
  assert.equal(d.players[0].pick.hero_id, 1);
  assert.equal(d.players[1].pick.hero_id, 99);
  assert.ok(!d.players[0].alternatives.some((h) => h.hero_id === 99)); // taken by B
});

test('a proven hero beats a short winning streak (real case: 11-7 over 3-0)', () => {
  const I = [];
  games([[A, 1, 1]], 3, true, I);                                      // 3-0 fluke
  games([[A, 2, 1]], 11, true, I); games([[A, 2, 1]], 7, false, I);    // 11-7 proven
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 2 }]);
  assert.equal(d.players[0].pick.hero_id, 2);
  assert.equal(d.players[0].smallSample, false);
  assert.ok(d.players[0].alternatives.some((h) => h.hero_id === 1)); // still shown as an option
});

test('a proven hero must also be break-even; otherwise the small sample is used and flagged', () => {
  const I = [];
  games([[A, 1, 1]], 2, true, I);                                      // 2-0
  games([[A, 2, 1]], 2, true, I); games([[A, 2, 1]], 3, false, I);     // 2-3: 5 games but losing
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 2 }]);
  assert.equal(d.players[0].pick.hero_id, 1);
  assert.equal(d.players[0].smallSample, true);
});

test('picks need 10+ games: a 12-game hero beats a 9-game one with a better record', () => {
  const I = [];
  games([[A, 1, 1]], 7, true, I); games([[A, 1, 1]], 2, false, I);     // 7-2, 9 games
  games([[A, 2, 1]], 7, true, I); games([[A, 2, 1]], 5, false, I);     // 7-5, 12 games
  const d = suggestDraft(I, [{ account_id: A, position: 1 }, { account_id: B, position: 2 }]);
  assert.equal(d.players[0].pick.hero_id, 2);
});
