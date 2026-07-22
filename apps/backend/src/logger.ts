import pino from 'pino';
import { LOG_LEVEL } from './config.js';

/**
 * Structured logger. Pretty-prints in a TTY for local dev; emits JSON otherwise
 * (so it's ready for log aggregation in a real deployment).
 */
export const logger = pino({
  level: LOG_LEVEL,
  ...(process.stdout.isTTY
    ? {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
      }
    : {}),
});

export type Logger = typeof logger;
