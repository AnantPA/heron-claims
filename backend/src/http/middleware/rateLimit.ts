import type { NextFunction, Request, Response } from 'express';
import { RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import { getConfig } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { getLogger } from '../../lib/logger.js';
import { getRedis } from '../../lib/redis.js';

let limiter: RateLimiterRedis | undefined;
function publicApiLimiter(): RateLimiterRedis {
  limiter ??= new RateLimiterRedis({
    storeClient: getRedis(),
    keyPrefix: 'public-api',
    points: getConfig().publicApiRatePerMinute,
    duration: 60,
  });
  return limiter;
}

function setHeaders(res: Response, limit: number, r: RateLimiterRes) {
  res.setHeader('RateLimit-Limit', String(limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, r.remainingPoints)));
  res.setHeader('RateLimit-Reset', String(Math.ceil(r.msBeforeNext / 1000)));
}

/**
 * PUBLIC_API_RATE_LIMIT_PER_MINUTE requests (default 120) per API key per 60-second window,
 * counted in Redis so the limit holds across both API containers. Past it: 429 with Retry-After.
 */
export async function publicApiRateLimit(req: Request, res: Response, next: NextFunction) {
  if (req.ctx.actor.kind !== 'api_key') return next();
  const limit = getConfig().publicApiRatePerMinute;
  try {
    setHeaders(res, limit, await publicApiLimiter().consume(String(req.ctx.actor.apiKey.id)));
  } catch (err) {
    if (err instanceof RateLimiterRes) {
      setHeaders(res, limit, err);
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(err.msBeforeNext / 1000))));
      throw new AppError(429, 'rate_limited', `This API key is limited to ${limit} requests per minute. Try again shortly.`);
    }
    // Redis trouble: don't turn a counter outage into an API outage.
    getLogger().error({ err }, 'Rate limiter unavailable; request allowed');
  }
  next();
}
