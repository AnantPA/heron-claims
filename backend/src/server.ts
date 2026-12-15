import { createServer } from 'node:http';
import { createApp } from './app.js';
import { getConfig } from './config.js';
import { closeDb } from './db/db.js';
import { markDraining } from './http/routes/health.js';
import { getLogger } from './lib/logger.js';
import { closeRedis } from './lib/redis.js';
import { attachRealtime } from './realtime/socket.js';

const config = getConfig();
const log = getLogger();
const app = createApp();
const server = createServer(app);
const realtime = await attachRealtime(server);

server.listen(config.port, () => {
  log.info({ port: config.port }, 'API listening');
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'Shutting down: draining');
  markDraining();
  // Give the load balancer a moment to see the failing readiness check before closing.
  await new Promise((r) => setTimeout(r, config.nodeEnv === 'production' ? 3000 : 100));
  await realtime.close();
  server.close();
  await Promise.allSettled([closeDb(), closeRedis()]);
  log.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error({ err }, 'Unhandled promise rejection'));
