// Vercel serverless function: POST /api/draft-assist
// Body: { players: [{ account_id, name, position, heroPool: [{name, games, winRate}] }, ...] }
// Sends each selected player's actual comfort-pick history (from GITS's own
// tracked data) to Claude, asking for a coherent draft recommendation that
// respects assigned positions, individual comfort pools, and normal Dota
// drafting theory (damage type balance, initiation, wave clear, scaling).
//
// Cost controls: every call goes through checkDraftLimit (per-IP hourly and
// site-wide daily caps in Redis), input is trimmed before it reaches the
// prompt, and output is capped by max_tokens.

import { getRedis } from './_lib/redis.js';
import { checkDraftLimit, clientIp } from './_lib/rate-limit.js';

const MAX_HEROES_PER_PLAYER = 10;
const clip = (v, n) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, n);
const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error('draft-assist: ANTHROPIC_API_KEY is not set');
    return res.status(503).json({ error: 'Draft assistant is unavailable right now.' });
  }

  let players;
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    players = body?.players;
  } catch (e) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (!Array.isArray(players) || players.length < 2 || players.length > 5) {
    return res.status(400).json({ error: 'players must be an array of 2-5 selected players' });
  }

  // Check the limit only once the request is valid, so typos don't burn quota.
  const limit = await checkDraftLimit(getRedis(), clientIp(req));
  if (!limit.ok) {
    if (limit.retryAfter) res.setHeader('Retry-After', String(limit.retryAfter));
    return res.status(limit.status).json({ error: limit.error });
  }

  // Trim whatever the client sent so a crafted body can't inflate the prompt.
  players = players.map((p) => ({
    name: clip(p?.name, 32) || 'Player',
    position: num(p?.position),
    heroPool: (Array.isArray(p?.heroPool) ? p.heroPool : []).slice(0, MAX_HEROES_PER_PLAYER).map((h) => ({
      name: clip(h?.name, 32), games: num(h?.games), winRate: num(h?.winRate),
    })),
  }));

  const posLabel = { 1: 'Carry (Position 1)', 2: 'Mid (Position 2)', 3: 'Offlane (Position 3)', 4: 'Soft Support (Position 4)', 5: 'Hard Support (Position 5)' };

  const playerBlocks = players.map((p) => {
    const pool = (p.heroPool || [])
      .map((h) => `${h.name} (${h.games} games, ${h.winRate}% win rate)`)
      .join(', ') || 'no meaningful history yet';
    return `- ${p.name}, assigned ${posLabel[p.position] || 'Position ' + p.position}. Comfort picks: ${pool}`;
  }).join('\n');

  const prompt = `You're drafting a 5-stack Dota 2 Turbo lineup for a casual friend group called GITS. Here are the players, their assigned positions, and their actual comfort-pick history from tracked games:

${playerBlocks}

Recommend one hero per player that:
1. Fits their assigned position
2. Strongly prefers heroes from their own comfort pool above, unless there's a clear reason not to (e.g. a bad team-composition fit)
3. Forms a coherent team: reasonable balance of physical/magical damage, at least one real initiation/disable, some wave clear, and a sensible win condition

Keep it tight — for each player give: hero name, one-line reason. Then a 2-3 sentence overall gameplan for the draft. No long preamble, no markdown headers, just the picks and reasoning.`;

  try {
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 1000, // a full answer is ~300 tokens; this caps the cost of any one call
        thinking: { type: 'disabled' }, // this task doesn't need deep reasoning — without this,
        // Sonnet 5's default adaptive thinking (effort: high) can silently consume the whole
        // max_tokens budget on invisible reasoning, leaving little/nothing for the actual answer
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!anthropicRes.ok) {
      const errBody = await anthropicRes.text().catch(() => '');
      console.error('draft-assist: Anthropic API error', anthropicRes.status, errBody);
      return res.status(502).json({ error: 'The draft assistant failed. Try again in a moment.' });
    }

    const data = await anthropicRes.json();
    const text = (data.content || [])
      .map((block) => (block.type === 'text' ? block.text : ''))
      .filter(Boolean)
      .join('\n');

    if (!text.trim()) {
      console.error('draft-assist: empty response, stop_reason', data.stop_reason);
      return res.status(502).json({ error: 'The draft assistant returned nothing. Try again.' });
    }

    return res.status(200).json({ text });
  } catch (e) {
    console.error('draft-assist: request failed', e);
    return res.status(502).json({ error: 'The draft assistant failed. Try again in a moment.' });
  }
}
