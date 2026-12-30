import {
  splits,
  toPaise,
  type StudioData,
} from '../workspace/workspaceModel.js';

export function summarizeClients(
  data: Pick<StudioData, 'clients' | 'bookings' | 'payments'>,
) {
  const paid = new Map<string, number>();
  for (const payment of data.payments)
    for (const split of splits(payment))
      paid.set(split.project, (paid.get(split.project) ?? 0) + split.paise);
  const rows = data.clients.map(({ id, name, phone, address }) => ({
    id,
    name,
    phone,
    address,
    bookingCount: 0,
    receivedPaise: 0,
    outstandingPaise: 0,
  }));
  const indexed = new Map(rows.map((row) => [row.id, row]));
  for (const b of data.bookings) {
    const row = indexed.get(b.clientId);
    if (!row) continue;
    const received = paid.get(b.id) ?? 0;
    row.bookingCount++;
    row.receivedPaise += received;
    if (b.status !== 'Cancelled')
      row.outstandingPaise += toPaise(b.total) - received;
  }
  return rows;
}
