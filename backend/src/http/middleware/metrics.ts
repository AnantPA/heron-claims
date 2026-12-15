import type { NextFunction, Request, Response } from 'express';
import { httpDuration, httpRequests } from '../../lib/metrics.js';

/** Counts and times every request, labelled by the matched route pattern (not the raw URL). */
export function httpMetrics(req: Request, res: Response, next: NextFunction) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.baseUrl || 'unmatched';
    const labels = { method: req.method, route };
    httpRequests.inc({ ...labels, status: String(res.statusCode) });
    httpDuration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9);
  });
  next();
}
