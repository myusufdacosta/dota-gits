// Vercel serverless function: POST /api/draft-assist
// Body: { players: [{ account_id, name, position, heroPool: [{name, games, winRate}] }, ...] }
// Sends each selected player's actual comfort-pick history (from GITS's own
// tracked data) to Claude, asking for a coherent draft recommendation that
// respects assigned positions, individual comfort pools, and normal Dota
// drafting theory (damage type balance, initiation, wave clear, scaling).

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: 'ANTHROPIC_API_KEY is not set on this project. Add it in Vercel (Settings → Environment Variables) with a key from console.anthropic.com, then redeploy.',
    });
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
        max_tokens: 2000,
        thinking: { type: 'disabled' }, // this task doesn't need deep reasoning — without this,
        // Sonnet 5's default adaptive thinking (effort: high) can silently consume the whole
        // max_tokens budget on invisible reasoning, leaving little/nothing for the actual answer
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!anthropicRes.ok) {
      const errBody = await anthropicRes.text().catch(() => '');
      return res.status(anthropicRes.status).json({ error: 'Anthropic API error: ' + errBody });
    }

    const data = await anthropicRes.json();
    const text = (data.content || [])
      .map((block) => (block.type === 'text' ? block.text : ''))
      .filter(Boolean)
      .join('\n');

    if (!text.trim()) {
      return res.status(502).json({
        error: `Claude returned an empty response (stop_reason: ${data.stop_reason || 'unknown'}). If this keeps happening, the token budget may need raising further.`,
      });
    }

    return res.status(200).json({ text });
  } catch (e) {
    return res.status(502).json({ error: 'Failed to reach Anthropic API: ' + (e.message || e) });
  }
}
