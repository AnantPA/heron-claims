import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { AppError } from '../../lib/errors.js';
import { getLogger } from '../../lib/logger.js';

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } });
};

/** Turns every error into a JSON body `{ error: { code, message, details? } }`. Unknown errors are logged. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    getLogger().error({ err, path: req.path }, 'Error after response started');
    res.end();
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_error',
        message: 'Some fields are invalid.',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: { code: 'file_too_large', message: 'The claim form must be 10 MB or smaller.' } });
    } else {
      res.status(400).json({ error: { code: 'upload_error', message: err.message } });
    }
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'body_too_large', message: 'The request body is too large.' } });
    return;
  }
  getLogger().error({ err, method: req.method, path: req.originalUrl }, 'Unhandled error');
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong. Please try again.' } });
};
