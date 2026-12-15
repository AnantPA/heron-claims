// Copies non-TypeScript runtime assets (SQL migrations, OpenAPI document) into dist/.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/db/migrations', { recursive: true });
cpSync('src/db/migrations', 'dist/db/migrations', { recursive: true });
mkdirSync('dist/http/public', { recursive: true });
cpSync('src/http/public/openapi.yaml', 'dist/http/public/openapi.yaml');
