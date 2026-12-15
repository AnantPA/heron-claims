import multer from 'multer';
import { MAX_FORM_BYTES } from '../../services/claims/create.js';

/** Single claim-form upload in field "file", held in memory (max 10 MB, enforced while streaming). */
export const formUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FORM_BYTES, files: 1, fields: 10 },
}).single('file');
