import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { parse as parseCookies } from 'cookie';
import { Server, type Socket } from 'socket.io';
import { getDb } from '../db/db.js';
import { SESSION_COOKIE } from '../http/middleware/session.js';
import { getLogger } from '../lib/logger.js';
import { createRedisConnection } from '../lib/redis.js';
import { getSessionUser } from '../services/auth.js';
import { canViewClaim, getClaimRow } from '../services/claims/visibility.js';
import { userCtx, type SessionUser } from '../services/context.js';
import { realtimeChannel } from './publish.js';

interface SocketData {
  user: SessionUser;
}

type AppSocket = Socket<any, any, any, SocketData>;

const claimRoom = (id: number) => `claim:${id}`;

/**
 * Socket.IO on the API's HTTP server. Rooms: `org:{id}` (claim list viewers), `claim:{id}`
 * (detail viewers, joined only after an access check) and `user:{id}` (personal notices such as
 * finished exports). The Redis adapter links the API containers, so presence and events span them.
 */
export async function attachRealtime(server: HttpServer) {
  const pub = createRedisConnection();
  const sub = pub.duplicate();
  const io = new Server<any, any, any, SocketData>(server, {
    path: '/socket.io',
    transports: ['websocket'],
    serveClient: false,
  });
  io.adapter(createAdapter(pub, sub, { key: realtimeChannel(), requestsTimeout: 3000 }));

  // Same session cookie as the REST API.
  io.use(async (socket, next) => {
    try {
      const token = parseCookies(socket.handshake.headers.cookie ?? '')[SESSION_COOKIE];
      const user = token ? await getSessionUser(token) : null;
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = user;
      next();
    } catch (err) {
      getLogger().error({ err }, 'Socket authentication failed');
      next(new Error('unauthorized'));
    }
  });

  /** Tells everyone in the claim room who is in it (deduplicated by user). */
  async function broadcastPresence(claimId: number) {
    try {
      const sockets = await io.in(claimRoom(claimId)).fetchSockets();
      const viewers = new Map<number, { id: number; name: string; role: string }>();
      for (const s of sockets) {
        const u = (s.data as SocketData).user;
        if (u) viewers.set(u.id, { id: u.id, name: u.name, role: u.role });
      }
      io.to(claimRoom(claimId)).emit('presence', { claimId, viewers: [...viewers.values()].sort((a, b) => a.name.localeCompare(b.name)) });
    } catch (err) {
      getLogger().warn({ err, claimId }, 'Could not update presence');
    }
  }

  io.on('connection', (socket: AppSocket) => {
    const user = socket.data.user;
    void socket.join([`org:${user.orgId}`, `user:${user.id}`]);

    socket.on('claim:watch', async (payload: { claimId?: unknown }, ack?: (r: { ok?: true; error?: string }) => void) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const claimId = Number(payload?.claimId);
      if (!Number.isInteger(claimId) || claimId <= 0) return reply({ error: 'invalid_claim' });
      try {
        const claim = await getClaimRow(user.orgId, claimId);
        if (!claim || !(await canViewClaim(getDb(), userCtx(user), claim))) return reply({ error: 'not_found' });
        await socket.join(claimRoom(claimId));
        reply({ ok: true });
        await broadcastPresence(claimId);
      } catch (err) {
        getLogger().error({ err, claimId }, 'claim:watch failed');
        reply({ error: 'server_error' });
      }
    });

    socket.on('claim:unwatch', async (payload: { claimId?: unknown }) => {
      const claimId = Number(payload?.claimId);
      if (!Number.isInteger(claimId) || !socket.rooms.has(claimRoom(claimId))) return;
      await socket.leave(claimRoom(claimId));
      await broadcastPresence(claimId);
    });

    socket.on('disconnecting', () => {
      const watched = [...socket.rooms].filter((r) => r.startsWith('claim:')).map((r) => Number(r.slice(6)));
      // After the socket has left its rooms, tell the remaining viewers.
      setImmediate(() => watched.forEach((id) => void broadcastPresence(id)));
    });
  });

  return {
    io,
    async close() {
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}
