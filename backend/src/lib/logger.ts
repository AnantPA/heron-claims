import { pino, type Logger } from 'pino';
import { getConfig } from '../config.js';

let logger: Logger | undefined;

export function getLogger(): Logger {
  logger ??= pino({
    level: process.env.LOG_LEVEL ?? getConfig().logLevel,
    base: { instance: getConfig().instanceName },
    redact: ['req.headers.authorization', 'req.headers.cookie', 'password', 'dateOfBirth'],
  });
  return logger;
}
