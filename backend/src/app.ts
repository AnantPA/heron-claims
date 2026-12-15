import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { getConfig } from './config.js';
import { errorHandler, notFoundHandler } from './http/middleware/errors.js';
import { httpMetrics } from './http/middleware/metrics.js';
import { healthRouter } from './http/routes/health.js';
import { publicDocsRouter, publicRouter } from './http/public/router.js';
import { apiRouter } from './http/routes/index.js';
import { metricsText } from './lib/metrics.js';

export function createApp(): Express {
  const app = express();
  const instance = getConfig().instanceName;
  app.disable('x-powered-by');
  // nginx sits in front: trust one proxy hop for the client IP (login throttling, logs).
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-origin' } }));
  // Shows which API container answered, so the load balancing can be seen from outside.
  app.use((_req, res, next) => {
    res.setHeader('X-Served-By', instance);
    next();
  });

  app.use(httpMetrics);

  app.use('/health', healthRouter);
  // Prometheus metrics for this API container (HTTP counts/latency, process stats).
  app.get('/metrics', async (_req, res) => {
    const { contentType, body } = await metricsText();
    res.type(contentType).send(body);
  });
  app.use('/api', express.json({ limit: '1mb' }), cookieParser(), apiRouter);
  app.use('/public/v1', publicRouter);
  app.use('/public/docs', publicDocsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
