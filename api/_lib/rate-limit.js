// Spending guard for paid endpoints (the Anthropic draft assistant).
//
// Two fixed-window counters in Upstash Redis:
//   - per visitor (IP): stops one person or script hammering the button
//   - per day, site-wide: a hard ceiling on calls, and so on the bill,
//     no matter how many IPs someone uses
//
// Limits can be tuned with env vars without a code change:
//   DRAFT_LIMIT_PER_IP_HOUR (default 10), DRAFT_LIMIT_PER_DAY (default 60)

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

function intFromEnv(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function draftLimits() {
  return {
    perIpPerHour: intFromEnv('DRAFT_LIMIT_PER_IP_HOUR', 10),
    perDay: intFromEnv('DRAFT_LIMIT_PER_DAY', 60),
  };
}

export function clientIp(req) {
  const h = req.headers || {};
  const fwd = h['x-vercel-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-for'] || '';
  return String(fwd).split(',')[0].trim() || 'unknown';
}

async function bump(redis, key, ttlSeconds) {
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, ttlSeconds);
  return count;
}

// Returns { ok: true } or { ok: false, status, error, retryAfter }.
// Fails closed: if Redis is missing or errors, the paid call is refused,
// because an unenforced limit is exactly how a bill runs away.
export async function checkDraftLimit(redis, ip, now = Date.now(), limits = draftLimits()) {
  if (!redis) {
    return { ok: false, status: 503, error: 'Draft assistant is unavailable right now.', retryAfter: 300 };
  }

  const secs = Math.floor(now / 1000);
  const hourBucket = Math.floor(secs / HOUR);
  const dayBucket = new Date(now).toISOString().slice(0, 10);

  try {
    const ipCount = await bump(redis, `rl:draft:ip:${ip}:${hourBucket}`, HOUR);
    if (ipCount > limits.perIpPerHour) {
      return {
        ok: false, status: 429,
        error: `You've used the draft assistant ${limits.perIpPerHour} times this hour. Try again later.`,
        retryAfter: HOUR - (secs % HOUR),
      };
    }

    const dayCount = await bump(redis, `rl:draft:day:${dayBucket}`, DAY);
    if (dayCount > limits.perDay) {
      return {
        ok: false, status: 429,
        error: 'The draft assistant has hit its daily limit. It resets at 02:00 (midnight UTC).',
        retryAfter: DAY - (secs % DAY),
      };
    }
  } catch (e) {
    console.error('Rate limit check failed', e);
    return { ok: false, status: 503, error: 'Draft assistant is unavailable right now.', retryAfter: 60 };
  }

  return { ok: true };
}
