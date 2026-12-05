# GITS Turbo Stats

Static page + 4 tiny Vercel serverless functions that proxy OpenDota and cache
results in Upstash Redis (via Vercel's Marketplace Storage), so the whole
guild shares one cache instead of every person's browser re-crawling all your
Turbo history from scratch.

## Setup — Upstash Redis (Vercel's KV product was sunset, this replaced it)

1. Deploy this project to Vercel first (drag-and-drop the folder at
   vercel.com/new, or `vercel --prod` from the CLI).
2. In your project on the Vercel dashboard, go to the **Storage** tab →
   **Browse Storage** → under **Marketplace Database Providers**, pick
   **Upstash** ("Serverless DB: Redis, Vector, Queue, Search").
3. Create a Redis database/cluster and connect it to this project when
   prompted. This automatically injects the required environment variables —
   you don't need to copy/paste anything.
4. Redeploy once (Deployments tab → latest → ⋯ → Redeploy) so the functions
   pick up the new env vars.

No Firebase project, no manual API keys.

### If caching still doesn't seem to stick

The env var names Vercel injects have varied across integration versions
(`KV_REST_API_URL`/`KV_REST_API_TOKEN` vs `UPSTASH_REDIS_REST_URL`/
`UPSTASH_REDIS_REST_TOKEN`). `api/_lib/redis.js` checks both. If it's still
not connecting: go to **Settings → Environment Variables**, find whatever the
Upstash integration actually named them, and either rename them to match one
of the pairs above, or add the exact names to the checks in
`api/_lib/redis.js`.

Check function logs (Vercel dashboard → Logs) for `No Redis env vars found`
(not connected yet) vs `Redis read/write threw` (connected but erroring —
paste that error to debug further).

## How the caching works

- `/api/match?id=` — one Redis entry per match, cached forever (a finished
  match's stats never change). First person to load a given match triggers
  the OpenDota fetch; everyone after that gets it straight from Redis.
- `/api/player-matches?id=&days=` — cached 10 minutes per player, since this
  list changes every time someone finishes a new game.
- `/api/player-profile?id=` — cached 24 hours (names/avatars rarely change).
- `/api/heroes` — cached 7 days (hero role data only changes on patches).

If Redis isn't connected yet, every function still works — it just always
falls through to a live OpenDota call with no shared caching, so the page
won't break, it'll just be slower for everyone.

## Local testing

```bash
vercel env pull .env.local   # pulls the connected Redis credentials down
vercel dev
```

## Cleaning up "unknown parse status" matches

Matches cached before parse-tracking was added don't know whether they were
parsed or not. To clear only those (leaving everything else untouched):

1. Add an env var `ADMIN_SECRET` in Vercel (any random string works) and
   redeploy.
2. Visit `https://<your-domain>/api/admin-clean-unparsed?secret=<that value>`
   in a browser.

It'll return a JSON summary of how many matches were deleted vs kept. Deleted
matches get re-fetched (and correctly parse-tagged) automatically the next
time the page loads — nothing else changes.

## Draft Assistant (AI-powered)

Uses Claude (Anthropic API) to recommend a draft based on each selected
player's actual tracked comfort picks. Needs one more env var:

1. Get an API key from https://console.anthropic.com (API Keys section)
2. In Vercel: Settings → Environment Variables → add `ANTHROPIC_API_KEY`
3. Redeploy

This calls the API directly (not through Vercel KV/Redis), so it's billed
per-request on your Anthropic account — for occasional friend-group use this
is a fraction of a cent per draft, but worth knowing it's a paid API, not
free like OpenDota.

## Tests

The core scoring math (percentile calculations, medal bands, phase-splitting,
position weighting) lives in `lib/scoring.js` as pure, dependency-free
functions — no DOM, no fetch, no mutable state — specifically so they can be
unit tested outside the browser. `index.html` loads this same file via
`<script src="lib/scoring.js">` before its own inline script, so there's one
source of truth, not a copy that can drift out of sync.

Run the test suite:

```bash
npm test
```

Uses Node's built-in test runner (`node --test`), no extra dependencies
needed. Covers percentile interpolation edge cases, medal band boundaries,
rank_tier decoding, the Turbo economy correction, phase-splitting math, and a
couple of direct regression tests for real bugs found earlier (the
`networth`/`net_worth` key mismatch, and the support-death-penalty fix).

## Bulk-requesting parses for recent unparsed matches

Every match load already auto-requests a parse for any unparsed, still-recent
match it encounters — this is just a way to trigger that immediately across
your whole tracked history instead of waiting for the normal refresh cycle.

Visit `https://<your-domain>/api/admin-request-parses?secret=<ADMIN_SECRET>`
(same env var as the cleanup endpoint). Optionally add `&limit=N` (default
30, max 100) to control how many matches it processes per call.

It scans every 2+-GITS-player Turbo match in the full tracked window, and:
- Skips anything already parsed
- Skips (and reports separately) anything older than ~9 days — Valve deletes
  the replay file from their servers by then, so parsing those is
  permanently impossible no matter how many times you ask
- Forces a fresh parse request for everything else unparsed

If `remainingToProcess` is above 0 in the response, just call the same URL
again to keep going. Parsing itself takes OpenDota some time to finish after
being requested — reload the actual page a few minutes later to see richer
data show up.
