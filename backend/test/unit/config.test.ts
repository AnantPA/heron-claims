import { describe, expect, test } from 'vitest';
import { parseConfig } from '../../src/config.js';

const validEnv = {
  DATABASE_URL: 'mysql://heron:heron@mysql:3306/heron',
  REDIS_URL: 'redis://redis:6379',
  S3_BUCKET: 'heron-claims',
  SMTP_HOST: 'mailpit',
  DOB_ENCRYPTION_KEY: '0'.repeat(64),
};

describe('parseConfig', () => {
  test('reports a missing DATABASE_URL by name', () => {
    expect(() => parseConfig({})).toThrow(/DATABASE_URL/);
  });

  test('defaults the public API rate limit to 120 requests per minute', () => {
    expect(parseConfig(validEnv).publicApiRatePerMinute).toBe(120);
  });

  test('rejects a DOB encryption key that is not 32 bytes of hex', () => {
    expect(() => parseConfig({ ...validEnv, DOB_ENCRYPTION_KEY: 'short' })).toThrow(/DOB_ENCRYPTION_KEY/);
  });

  test('S3 endpoint is optional so the same code runs on AWS', () => {
    expect(parseConfig(validEnv).s3.endpoint).toBeUndefined();
    expect(parseConfig({ ...validEnv, S3_ENDPOINT: 'http://minio:9000' }).s3.endpoint).toBe('http://minio:9000');
  });
});
