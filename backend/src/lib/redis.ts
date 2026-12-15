import { Redis } from 'ioredis';
import { getConfig } from '../config.js';

let client: Redis | undefined;

/** Shared Redis connection for commands (rate limits, emitter). Pub/sub uses dedicated duplicates. */
export function getRedis(): Redis {
  client ??= new Redis(getConfig().redisUrl, { maxRetriesPerRequest: 3, lazyConnect: false });
  return client;
}

export function createRedisConnection(): Redis {
  return new Redis(getConfig().redisUrl, { maxRetriesPerRequest: null });
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit().catch(() => client?.disconnect());
    client = undefined;
  }
}
