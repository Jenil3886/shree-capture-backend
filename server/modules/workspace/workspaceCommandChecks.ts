import { issue } from './workspaceActions.js';
import {
  allShoots,
  dateLabel,
  paymentRows,
  netReceived,
  outstanding,
  overlap,
  today,
  type Booking,
  type Shoot,
  type StudioData,
} from './workspaceModel.js';
import { WorkspaceError } from './workspaceError.js';
import { date } from './workspaceCommandSchema.js';

export function reject(message: string): never {
  throw new WorkspaceError(422, message);
}

export function existing<T>(value: T | undefined, message: string): T {
  if (!value) throw new WorkspaceError(404, message);
  return value;
}

export function bookingFor(data: StudioData, id: string) {
  return existing(
    data.bookings.find((b) => b.id === id),
    'Booking not found.',
  );
}

export const phoneKey = (phone: string) =>
  phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');

export function clientFor(data: StudioData, id: string) {
  return existing(
    data.clients.find((c) => c.id === id),
    'Client not found.',
  );
}

export function timingCheck(
  shoot: Pick<Shoot, 'date' | 'start' | 'end' | 'endDate'>,
) {
  if (!date.safeParse(shoot.date).success)
    reject('Set a valid date for every event.');
  if (shoot.endDate && (!shoot.date || shoot.endDate < shoot.date))
    reject('Choose an end date on or after the event date.');
  if (
    (!shoot.endDate || shoot.endDate === shoot.date) &&
    shoot.start &&
    shoot.end &&
    shoot.start >= shoot.end
  )
    reject('Choose an end time after the start time, or set a later end date.');
}

export function checkCrew(data: StudioData, next: Shoot) {
  const conflict = allShoots(data).find((event) => overlap(event, next));
  if (conflict)
    reject(
      `Crew conflict with ${conflict.name} on ${dateLabel(conflict.date)}. Choose available crew or change the schedule.`,
    );
}

export function editBooking(b: Booking) {
  if (b.status !== 'Confirmed')
    reject('Only confirmed bookings can be changed.');
}

export function issueBill(data: StudioData, b: Booking) {
  if (b.status === 'Cancelled')
    reject('A cancelled booking cannot issue a final bill.');
  const paid = netReceived(data, b.id);
  const doc = issue(data, {
    kind: 'Final Bill',
    client: clientFor(data, b.clientId),
    date: today(),
    events: b.events,
    deliverables: b.deliverables.map((d) => d.name),
    total: b.total,
    received: paid,
    rows: paymentRows(data, b.id).map((p) => ({
      label: p.kind,
      value: p.amount,
      receiptNumber: data.documents.find((doc) => doc.id === p.receiptId)
        ?.number,
      date: p.date,
      method: p.mode,
    })),
    note: outstanding(data, b) === 0 ? 'Paid in full' : 'Balance due',
    bookingId: b.id,
    estimateId: b.estimateId,
  });
  data.documents.push(doc);
  b.activity.push('Final bill issued · ' + doc.number);
  return { id: doc.id };
}
