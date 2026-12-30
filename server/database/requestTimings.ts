import type { MongoClient } from 'mongodb';
import {
  requestContext,
  serviceLog,
} from '../infrastructure/logging/serviceLog.js';

export function monitorMongoRequests(client: MongoClient) {
  const pending = new Map<
    number,
    {
      requestId: string;
      operation: string;
      context: NonNullable<ReturnType<typeof requestContext.getStore>>;
    }
  >();
  const commands = new Set([
    'find',
    'aggregate',
    'distinct',
    'count',
    'getMore',
    'insert',
    'update',
    'delete',
    'findAndModify',
    'commitTransaction',
    'abortTransaction',
  ]);
  client.on('commandStarted', ({ requestId, commandName }) => {
    const context = requestContext.getStore();
    if (!context || !commands.has(commandName) || pending.size >= 1024) return;
    pending.set(requestId, {
      requestId: context.requestId,
      operation: commandName,
      context,
    });
  });
  function complete(
    { requestId, duration }: { requestId: number; duration: number },
    outcome: 'completed' | 'failed',
  ) {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    entry.context.mongoCommands = (entry.context.mongoCommands ?? 0) + 1;
    entry.context.mongoMs = (entry.context.mongoMs ?? 0) + duration;
    serviceLog('info', 'database.request.command', {
      requestId: entry.requestId,
      operation: entry.operation,
      durationMs: Math.round(duration * 10) / 10,
      outcome,
    });
  }
  client.on('commandSucceeded', (event) => complete(event, 'completed'));
  client.on('commandFailed', (event) => complete(event, 'failed'));
}
