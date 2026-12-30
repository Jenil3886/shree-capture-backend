import { setTimeout as delay } from 'node:timers/promises';
import {
  type Collection,
  type CreateIndexesOptions,
  MongoNetworkError,
  MongoServerSelectionError,
} from 'mongodb';
import { errorDetails, serviceLog } from '../infrastructure/logging/serviceLog.js';

export async function startupStep<T>(
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    const result = await run();
    serviceLog('info', 'database.startup.complete', {
      operation,
      durationMs: Math.round(performance.now() - started),
    });
    return result;
  } catch (error) {
    serviceLog('error', 'database.startup.failure', {
      operation,
      durationMs: Math.round(performance.now() - started),
      ...errorDetails(error),
    });
    throw error;
  }
}

export async function startupIndex(
  collection: Pick<Collection, 'collectionName' | 'createIndex'>,
  keys: Record<string, 1 | -1>,
  options?: CreateIndexesOptions,
) {
  // Inputs here are static schema definitions. Never log connection settings,
  // command payloads, document values, or raw driver errors.
  const operation =
    'index.' +
    collection.collectionName +
    '.' +
    Object.entries(keys)
      .map(([key, order]) => key + '_' + order)
      .join('_');
  return startupStep(operation, async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await collection.createIndex(keys, options);
      } catch (error) {
        const details = errorDetails(error);
        const transient =
          error instanceof MongoNetworkError ||
          error instanceof MongoServerSelectionError ||
          details.errorType === 'MongoWaitQueueTimeoutError' ||
          details.errorType === 'MongoPoolClearedError';
        if (!transient || attempt === 3) throw error;
        const backoffMs = attempt * 250;
        serviceLog('warn', 'database.startup.retry', {
          operation,
          attempt,
          backoffMs,
          ...details,
        });
        await delay(backoffMs);
      }
    }
  });
}
