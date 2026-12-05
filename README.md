# GITS Dota 2 Stats Dashboard

A stats and analytics dashboard for a 9-player Dota 2 friend group, pulling live match data from the public OpenDota API.

**Live site:** [dota-gits.vercel.app](https://dota-gits.vercel.app)

## What it does

- **Impact Score leaderboard** — a role-weighted, z-score based performance ranking that doesn't unfairly penalize supports for having more deaths
- **Win rate and stack tracking** — win rates for individual players and every 2-5 player combination that's played together
- **AI Draft Assistant** — powered by the Anthropic API, gives live draft suggestions during a match
- **Estimated Medal tab** — estimates each player's rank per position using Valve's official Turbo economy multiplier, normalized against OpenDota's full population
- **Shade Report** — a fun "superlatives" tab tracking doghouse streaks, late-night performance drop-off, and hero dependency
- **Game Phases breakdown** — laning, mid-game, and late-game performance split from parsed gold/XP/last-hit timelines

## Tech stack

- Vanilla HTML/CSS/JavaScript — no framework
- Vercel serverless functions for all API calls
- Upstash Redis for shared, cross-device caching
- Anthropic API for the draft assistant

## Why it's interesting technically

- Two-layer caching: shared Redis cache (server-side, works across every device) plus browser localStorage (instant repeat loads)
- Smart cache TTL — recent matches cache for 24 hours to allow for parse retries, but matches older than ~9 days cache permanently since Valve's replay files expire and can't be re-parsed
- Auto-refresh that adapts to actual usage patterns (more frequent refresh during peak late-night play hours)
- The scoring maths lives in its own module (`lib/scoring.js`) with a 33-test suite covering the role weights, z-score normalisation and game-phase splits, including regression tests for bugs found in real data
- The paid AI endpoint is cost-capped: a per-visitor hourly limit and a site-wide daily ceiling counted in Redis, trimmed input and a max output size, failing closed if Redis is unreachable

## Project layout

```
index.html          dashboard (static, no build step)
api/                Vercel serverless functions: OpenDota proxy, Redis cache, draft assistant, admin tools
api/_lib/redis.js   Upstash client (handles both env var naming schemes)
lib/scoring.js      Impact Score, medal estimates and phase stats
api/_lib/rate-limit.js  spending guard for the draft assistant
test/               node:test suites for scoring and the rate limiter
```

Run the tests with `npm test` (Node 18+, no dependencies needed). Deployment and Redis setup are in [SETUP.md](SETUP.md).

## Status

Live and actively used by the friend group. Refreshes automatically; no manual maintenance required.

---

Built by [Yusuf Da Costa](https://github.com/myusufdacosta) — open to freelance and contract work.
