// Job handlers that live outside the runner's own imports register themselves here, so the worker
// can load them all without the runner importing every service (and causing import cycles).
import { buildExport } from '../../services/exports.js';
import { registerJobHandler } from '../runner.js';

registerJobHandler('build_export', (payload: { exportId: number }, ctx) => buildExport(payload.exportId, ctx));
