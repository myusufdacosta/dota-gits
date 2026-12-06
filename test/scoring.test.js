// Unit tests for lib/scoring.js — pure logic only, no DOM/fetch/network.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mean, stdev, heroPositionHint, laneRoleHint, benchmarkPercentile, instanceSkillPercentile,
  percentileToMedal, rankTierToPercentile, rankTierToLabel, computePhaseStats,
  MEDAL_BANDS, WEIGHTS, TURBO_ECONOMY_FACTOR,
} = require('../lib/scoring.js');

test('mean', () => {
  assert.equal(mean([1,2,3]), 2);
  assert.equal(mean([]), 0); // empty array must not throw or return NaN
  assert.equal(mean([5]), 5);
});

test('stdev', () => {
  assert.equal(stdev([1], 1), 0);       // single value has no spread
  assert.equal(stdev([], 0), 0);        // empty array must not throw
  assert.equal(stdev([2,2,2], 2), 0);   // no variance
  assert.ok(stdev([1,2,3,4,5], 3) > 0); // real spread produces a positive number
});

test('heroPositionHint: pure carry hero pulls toward P1', () => {
  const heroMeta = { 1: { roles: ['Carry', 'Escape'] } };
  assert.equal(heroPositionHint(heroMeta, 1), 1.3);
});

test('heroPositionHint: pure support hero pulls toward P5', () => {
  const heroMeta = { 2: { roles: ['Support', 'Disabler'] } };
  assert.equal(heroPositionHint(heroMeta, 2), 4.6);
});

test('heroPositionHint: flexible hero (both Carry and Support tags) has no strong pull', () => {
  const heroMeta = { 3: { roles: ['Carry', 'Support'] } };
  assert.equal(heroPositionHint(heroMeta, 3), 3);
});

test('heroPositionHint: unknown hero or missing roles defaults to neutral', () => {
  assert.equal(heroPositionHint({}, 999), 3);
  assert.equal(heroPositionHint({ 5: {} }, 5), 3);
});

test('laneRoleHint: Jungle (4) pulls toward support', () => {
  const hint = laneRoleHint(4);
  assert.ok(hint > 3, `expected jungle to pull above neutral (3), got ${hint}`);
});

test('laneRoleHint: Safe/Mid/Off/unknown are all neutral (can\'t disambiguate carry vs support in the same lane)', () => {
  assert.equal(laneRoleHint(1), 3); // Safe
  assert.equal(laneRoleHint(2), 3); // Mid
  assert.equal(laneRoleHint(3), 3); // Off
  assert.equal(laneRoleHint(null), 3);
  assert.equal(laneRoleHint(undefined), 3);
});

test('benchmarkPercentile: exact match on a curve point', () => {
  const curve = [{percentile:0.1,value:100},{percentile:0.5,value:300},{percentile:0.9,value:600}];
  assert.equal(benchmarkPercentile(curve, 300), 50);
});

test('benchmarkPercentile: interpolates between two points', () => {
  const curve = [{percentile:0.1,value:100},{percentile:0.5,value:300}];
  // halfway between value 100 and 300 -> halfway between percentile 0.1 and 0.5
  const result = benchmarkPercentile(curve, 200);
  assert.ok(Math.abs(result - 30) < 1e-9, `expected ~30, got ${result}`);
});

test('benchmarkPercentile: below the lowest known point still returns a low, non-zero estimate', () => {
  const curve = [{percentile:0.1,value:100},{percentile:0.9,value:600}];
  const result = benchmarkPercentile(curve, 10);
  assert.ok(result > 0 && result < 10);
});

test('benchmarkPercentile: above the highest known point returns a high estimate below 100', () => {
  const curve = [{percentile:0.1,value:100},{percentile:0.9,value:600}];
  const result = benchmarkPercentile(curve, 9999);
  assert.ok(result > 90 && result < 100);
});

test('benchmarkPercentile: missing/empty curve or null value returns null, never throws', () => {
  assert.equal(benchmarkPercentile(null, 100), null);
  assert.equal(benchmarkPercentile([], 100), null);
  assert.equal(benchmarkPercentile([{percentile:0.5,value:100}], null), null);
  assert.equal(benchmarkPercentile([{percentile:0.5,value:100}], NaN), null);
});

test('instanceSkillPercentile: applies the Turbo 2x economy correction to GPM/XPM but not hero damage', () => {
  const heroBenchmarks = {
    1: {
      gold_per_min: [{percentile:0.1,value:100},{percentile:0.5,value:400},{percentile:0.9,value:800}],
      xp_per_min: [{percentile:0.1,value:100},{percentile:0.5,value:500},{percentile:0.9,value:900}],
      hero_damage_per_min: [{percentile:0.1,value:50},{percentile:0.5,value:300},{percentile:0.9,value:600}],
    },
  };
  // raw 800 GPM / 2 = 400 -> exactly the 50th-percentile point; same for XPM;
  // hero damage is NOT divided, so 300/min raw should also land at ~50th
  const inst = { hero_id:1, gpm:800, xpm:1000, hero_damage:300*10, duration:600 }; // 10 min game
  const pct = instanceSkillPercentile(heroBenchmarks, inst);
  assert.ok(pct !== null);
  assert.ok(Math.abs(pct - 50) < 1, `expected ~50th percentile, got ${pct}`);
});

test('instanceSkillPercentile: unknown hero (no benchmark data) returns null', () => {
  assert.equal(instanceSkillPercentile({}, { hero_id:999, gpm:500, xpm:500, hero_damage:1000, duration:600 }), null);
});

test('TURBO_ECONOMY_FACTOR is exactly 2 (Valve\'s published Turbo gold/XP multiplier)', () => {
  assert.equal(TURBO_ECONOMY_FACTOR, 2);
});

test('MEDAL_BANDS: covers 0-100 with no gaps and no overlaps, in ascending order', () => {
  for(let i=0;i<MEDAL_BANDS.length;i++){
    assert.ok(MEDAL_BANDS[i].hi > MEDAL_BANDS[i].lo, `band ${MEDAL_BANDS[i].name} has hi <= lo`);
    if(i>0) assert.equal(MEDAL_BANDS[i].lo, MEDAL_BANDS[i-1].hi, `gap/overlap between ${MEDAL_BANDS[i-1].name} and ${MEDAL_BANDS[i].name}`);
  }
  assert.equal(MEDAL_BANDS[0].lo, 0);
  assert.equal(MEDAL_BANDS[MEDAL_BANDS.length-1].hi, 100.01);
});

test('percentileToMedal: low percentile is Herald, near-100 is Immortal', () => {
  assert.equal(percentileToMedal(1).medal, 'Herald');
  assert.equal(percentileToMedal(99.5).medal, 'Immortal');
  assert.equal(percentileToMedal(99.5).star, null); // Immortal has no star
});

test('percentileToMedal: star is always 1-5 for non-Immortal bands', () => {
  for(const pct of [1, 10, 25, 50, 70, 90, 95]){
    const {star, medal} = percentileToMedal(pct);
    if(medal !== 'Immortal'){
      assert.ok(star >= 1 && star <= 5, `pct ${pct} -> ${medal} ${star} out of 1-5 range`);
    }
  }
});

test('percentileToMedal: out-of-range input is clamped, never throws', () => {
  assert.doesNotThrow(() => percentileToMedal(-50));
  assert.doesNotThrow(() => percentileToMedal(500));
  assert.equal(percentileToMedal(-50).medal, 'Herald');
  assert.equal(percentileToMedal(500).medal, 'Immortal');
});

test('rankTierToLabel: decodes tens digit as medal, ones digit as star', () => {
  assert.equal(rankTierToLabel(42), 'Archon 2');   // matches the known ranktier package example
  assert.equal(rankTierToLabel(11), 'Herald 1');
  assert.equal(rankTierToLabel(75), 'Divine 5');
});

test('rankTierToLabel: Immortal (medal 8) ignores the star digit in the label', () => {
  assert.equal(rankTierToLabel(83), 'Immortal');
  assert.equal(rankTierToLabel(80), 'Immortal');
});

test('rankTierToLabel: null/zero/undefined rank_tier returns null, never throws', () => {
  assert.equal(rankTierToLabel(null), null);
  assert.equal(rankTierToLabel(0), null);
  assert.equal(rankTierToLabel(undefined), null);
});

test('rankTierToPercentile: matches the medal band that percentileToMedal would independently produce', () => {
  // round-trip consistency: decoding a rank_tier should land in the band
  // whose name matches what rankTierToLabel says, when fed back through
  // percentileToMedal
  const pct = rankTierToPercentile(42, null); // Archon 2
  const {medal} = percentileToMedal(pct);
  assert.equal(medal, 'Archon');
});

test('rankTierToPercentile: Immortal with a leaderboard rank scores higher than Immortal without one', () => {
  const withRank = rankTierToPercentile(81, 500);   // top-500 leaderboard immortal
  const withoutRank = rankTierToPercentile(81, null);
  assert.ok(withRank > withoutRank);
});

test('rankTierToPercentile: null rank_tier returns null', () => {
  assert.equal(rankTierToPercentile(null, null), null);
  assert.equal(rankTierToPercentile(0, null), null);
});

test('computePhaseStats: games under 9 minutes return null (too short to split meaningfully)', () => {
  const goldT = Array.from({length:8}, (_,i)=>i*500);
  assert.equal(computePhaseStats(8*60, goldT, goldT, goldT), null);
});

test('computePhaseStats: missing gold_t/xp_t arrays return null', () => {
  assert.equal(computePhaseStats(1200, null, null, null), null);
  assert.equal(computePhaseStats(1200, [], [], []), null);
});

test('computePhaseStats: splits a 30-minute game into three roughly-equal thirds', () => {
  // linear gold gain of 500/min for 30 minutes
  const goldT = Array.from({length:31}, (_,i)=>i*500);
  const xpT = Array.from({length:31}, (_,i)=>i*400);
  const result = computePhaseStats(30*60, goldT, xpT, null);
  assert.ok(result !== null);
  // linear gain means GPM should be ~identical across all three phases
  assert.ok(Math.abs(result.laning.gpm - 500) < 1);
  assert.ok(Math.abs(result.mid.gpm - 500) < 1);
  assert.ok(Math.abs(result.late.gpm - 500) < 1);
  assert.ok(Math.abs(result.laning.xpm - 400) < 1);
});

test('computePhaseStats: detects a real early-game vs late-game swing', () => {
  // fast early gold (1000/min for first 10 min), slow late gold (200/min after)
  const goldT = [];
  for(let m=0; m<=10; m++) goldT.push(m*1000);
  for(let m=11; m<=30; m++) goldT.push(goldT[10] + (m-10)*200);
  const xpT = goldT.slice(); // reuse shape, doesn't matter for this test
  const result = computePhaseStats(30*60, goldT, xpT, null);
  assert.ok(result.laning.gpm > result.late.gpm, 'expected laning GPM to exceed late-game GPM given the input shape');
});

test('WEIGHTS: every position\'s weights sum to 1 (keeps the 0-100 Impact Score scale meaningful)', () => {
  for(const pos in WEIGHTS){
    const total = Object.values(WEIGHTS[pos]).reduce((a,b)=>a+b, 0);
    assert.ok(Math.abs(total - 1) < 0.001, `position ${pos} weights sum to ${total}, expected 1`);
  }
});

test('WEIGHTS: neither support position (4, 5) penalizes deaths directly', () => {
  // regression test for the "aggressive support shouldn't be double-punished
  // for productive deaths" fix — deaths10 must not appear in either support's
  // weight table at all
  assert.ok(!('deaths10' in WEIGHTS[4]), 'Position 4 (Soft Support) should not weight deaths10');
  assert.ok(!('deaths10' in WEIGHTS[5]), 'Position 5 (Hard Support) should not weight deaths10');
});

test('WEIGHTS: Offlane\'s stat keys match the pool keys computed elsewhere (regression: was "networth" vs "net_worth")', () => {
  // this is a direct regression test for the real bug found earlier where
  // WEIGHTS[3] used the key "networth" but the stat pool only ever
  // populated "net_worth", silently crashing Offlane scoring
  assert.ok('net_worth' in WEIGHTS[3]);
  assert.ok(!('networth' in WEIGHTS[3]));
});
