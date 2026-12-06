// Tests for assignLanePositions in lib/scoring.js.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const { assignLanePositions } = require('../lib/scoring.js');

const P = (lane_role, farm, is_roaming = false) => ({ lane_role, farm, is_roaming });

test('standard layout: mid P2, safe lane P1+P5, off lane P3+P4', () => {
  assert.deepEqual(
    assignLanePositions([P(1, 40), P(2, 45), P(3, 30), P(3, 8), P(1, 5)]),
    [1, 2, 3, 4, 5]
  );
});

test('lane beats net worth: a richer off-laner is still P3, not P1', () => {
  // the off-laner out-farmed the safe-lane carry — the old net-worth rank called him P1
  assert.deepEqual(
    assignLanePositions([P(3, 60), P(1, 35), P(2, 50), P(1, 4), P(3, 6)]),
    [3, 1, 2, 5, 4]
  );
});

test('within a lane, more early farm is the core', () => {
  const pos = assignLanePositions([P(1, 10), P(1, 50), P(2, 40), P(3, 30), P(3, 5)]);
  assert.equal(pos[0], 5);
  assert.equal(pos[1], 1);
});

test('a roaming player is a support even if listed in a core lane', () => {
  const pos = assignLanePositions([P(1, 40), P(2, 45), P(3, 30), P(3, 8), P(2, 6, true)]);
  assert.equal(pos[1], 2);        // real mid stays mid
  assert.ok([4, 5].includes(pos[4]));
});

test('trilane and jungle layouts still give every position exactly once', () => {
  for (const team of [
    [P(1, 40), P(1, 6), P(1, 4), P(2, 45), P(3, 30)],
    [P(1, 40), P(2, 45), P(3, 30), P(4, 9), P(1, 3)],
  ]) {
    assert.deepEqual([...assignLanePositions(team)].sort(), [1, 2, 3, 4, 5]);
  }
});

test('returns null without lane data, so the caller falls back to net worth', () => {
  assert.equal(assignLanePositions([P(1, 40), P(2, 45), P(null, 30), P(3, 8), P(1, 5)]), null);
  assert.equal(assignLanePositions([P(1, 40)]), null);
});
