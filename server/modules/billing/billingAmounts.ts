import { type Payment, toPaise, splits } from '../workspace/workspaceModel.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
export function sum(xs: number[]) {
  const n = xs.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(n)) reject('Amount outside supported range.');
  return n;
}

export function reject(message: string, status = 422): never {
  throw new WorkspaceError(status, message);
}

export function must<T>(x: T | undefined | null): T {
  if (!x) return reject('Client or record unavailable.', 404);
  return x;
}

export function available(entries: Payment[], p: Payment) {
  if (p.reservedFor) return 0;
  return sum(
    entries.map((t) => toPaise(t.amount) - sum(splits(t).map((s) => s.paise))),
  );
}
