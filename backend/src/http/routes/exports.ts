import { Router } from 'express';
import { createExport, listExports, openExportDownload } from '../../services/exports.js';
import { parse, parseId } from '../validate.js';
import { claimFiltersSchema, toFilters } from './claims.js';

/** CSV exports of the claim list: every role, each exporting what they can see. */
export const exportsRouter = Router();

exportsRouter.get('/', async (req, res) => {
  res.json({ items: await listExports(req.ctx) });
});

exportsRouter.post('/', async (req, res) => {
  const filters = toFilters(parse(claimFiltersSchema, req.body ?? {}));
  res.status(201).json(await createExport(req.ctx, filters));
});

exportsRouter.get('/:id/download', async (req, res) => {
  const { stream, contentLength, fileName } = await openExportDownload(req.ctx, parseId(req.params.id));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  if (contentLength) res.setHeader('Content-Length', String(contentLength));
  stream.on('error', () => res.destroy());
  stream.pipe(res);
});
