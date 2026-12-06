# GITS Dota 2 Stats Dashboard

A stats and analytics dashboard for a 9-player Dota 2 friend group, pulling live match data from the public OpenDota API.

**Live site:** [dota-gits.vercel.app](https://dota-gits.vercel.app)

## What it does

- **Impact Score leaderboard** — a role-weighted, z-score based performance ranking that doesn't unfairly penalize supports for having more deaths
- **Win rate and stack tracking** — win rates for individual players and every 2-5 player combination that's played together
- **Draft Helper** — pick who is playing and their roles to get each player's best hero from the group's own history, heroes to avoid, and the hero pairings that win or lose together, with no hero suggested twice
- **Estimated Medal tab** — estimates each player's rank per position using Valve's official Turbo economy multiplier, normalized against OpenDota's full population
- **Shade Report** — a fun "superlatives" tab tracking doghouse streaks, late-night performance drop-off, and hero dependency
- **Game Phases breakdown** — laning, mid-game, and late-game performance split from parsed gold/XP/last-hit timelines

## Tech stack

- Vanilla HTML/CSS/JavaScript — no framework
- Vercel serverless functions for all API calls
- Upstash Redis for shared, cross-device caching

## Why it's interesting technically

- Two-layer caching: shared Redis cache (server-side, works across every device) plus browser localStorage (instant repeat loads)
- Smart cache refresh — parsed matches cache permanently; recent unparsed matches retry daily, and older unparsed ones are re-checked every 3 days because OpenDota sometimes parses them late (that's where lane data comes from)
- Auto-refresh that adapts to actual usage patterns (more frequent refresh during peak late-night play hours)
- The scoring maths lives in its own module (`lib/scoring.js`) with a 33-test suite covering the role weights, z-score normalisation and game-phase splits, including regression tests for bugs found in real data
- The Draft Helper replaced an earlier AI version: it suggests proven heroes (10+ games in the role, break-even or better) ranked by smoothed win rate, a rule tuned on the group's real data after 3-0 flukes kept beating 11-7 records, searches for the hero combination that is best for the whole team (no hero twice, nobody left without a pick if avoidable), and finds hero synergies from teammates in the same matches. It runs in the browser, so it costs nothing per use

## Project layout

```
index.html          dashboard (static, no build step)
api/                Vercel serverless functions: OpenDota proxy, Redis cache, admin tools
api/_lib/redis.js   Upstash client (handles both env var naming schemes)
lib/scoring.js      Impact Score, medal estimates and phase stats
lib/draft.js        Draft Helper logic
test/               node:test suites for lib/scoring.js and lib/draft.js
```

Run the tests with `npm test` (Node 18+, no dependencies needed). Deployment and Redis setup are in [SETUP.md](SETUP.md).

## Status

Live and actively used by the friend group. Refreshes automatically; no manual maintenance required.

---

Built by [Yusuf Da Costa](https://github.com/myusufdacosta) — open to freelance and contract work.
