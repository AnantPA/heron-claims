import { Emitter } from '@socket.io/redis-emitter';
import { getConfig } from '../config.js';
import { getLogger } from '../lib/logger.js';
import { getRedis } from '../lib/redis.js';

/**
 * Redis pub/sub channel prefix shared by the Socket.IO adapter (API containers) and the emitter
 * (API containers and the worker). Pub/sub ignores the Redis database number, so the number is
 * part of the prefix: the test database (1) never talks to the running app (0).
 */
export function realtimeChannel(): string {
  const db = Number(new URL(getConfig().redisUrl).pathname.slice(1) || 0);
  return `heron-io-db${db}`;
}

let emitter: Emitter | undefined;
function getEmitter(): Emitter {
  emitter ??= new Emitter(getRedis(), { key: realtimeChannel() });
  return emitter;
}

/**
 * Tells everyone looking at the claim list (org room) or at this claim (claim room) that it changed.
 * Works from any API container or the worker: Socket.IO servers receive it through Redis.
 * Clients refetch through the REST API, so visibility rules always apply to what they see.
 */
export function publishClaimChanged(e: { orgId: number; claimId: number; version: number; actorName: string }): void {
  try {
    const em = getEmitter();
    em.to(`org:${e.orgId}`).emit('claims:changed', { claimId: e.claimId });
    em.to(`claim:${e.claimId}`).emit('claim:changed', { claimId: e.claimId, version: e.version, actorName: e.actorName });
  } catch (err) {
    getLogger().warn({ err, claimId: e.claimId }, 'Could not publish claim change');
  }
}

export function publishToUser(userId: number, event: string, payload: unknown): void {
  try {
    getEmitter().to(`user:${userId}`).emit(event, payload);
  } catch (err) {
    getLogger().warn({ err, userId, event }, 'Could not publish user event');
  }
}
