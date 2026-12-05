// Shared helper: builds an Upstash Redis client from whichever env var
// naming the Vercel Marketplace integration injected. Different connect
// flows have used different prefixes over time, so we check a few.
import { Redis } from '@upstash/redis';

export function getRedis() {
  const url =
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.REDIS_REST_URL;
  const token =
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.REDIS_REST_TOKEN;

  if (!url || !token) return null;
  return new Redis({ url, token });
}
