import type { StudioData, Shoot } from '../workspace/workspaceModel.js';
import { eventBounds } from '../workspace/workspaceModel.js';
import { type Interval, type Assignment } from './assignmentModel.js';
import { WorkspaceError } from '../workspace/workspaceError.js';

export const fail = (message: string): never => {
  throw new WorkspaceError(422, message);
};


const ist = 'Asia/Kolkata';

export const stamp = (date: Date) =>
  date.toLocaleDateString('en-CA', { timeZone: ist }) +
  'T' +
  date.toLocaleTimeString('en-GB', {
    timeZone: ist,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

export function interval(s: Shoot, lead = 0): Interval {
  const { start, end, allDay } = eventBounds(s);
  if (!s.date || end <= start)
    fail('Set a valid shoot date and schedule first.');
  return {
    eventId: s.id,
    name: s.name,
    venue: s.venue,
    start,
    end,
    ...(allDay && { allDay: true as const }),
    report: allDay
      ? start
      : stamp(new Date(Date.parse(start + ':00+05:30') - lead * 60000)),
  };
}

export function clashes(a: Interval, b: Interval) {
  return a.report < b.end && b.report < a.end;
}

export function schedule(
  data: StudioData,
  scope: Assignment['scope'],
  lead: number,
  remaining?: string[],
) {
  const booking = data.bookings.find(
    (b) => b.id === scope.projectId && scope.kind === 'booking',
  );
  const events =
    scope.kind === 'shoot'
      ? data.shoots.filter((s) => s.id === scope.projectId && !scope.eventId)
      : booking?.events.filter((s) => !scope.eventId || s.id === scope.eventId);
  if (!events?.length || (booking && booking.status !== 'Confirmed'))
    return fail('Choose a confirmed booking or an existing shoot.');
  const project =
    data.clients.find((c) => c.id === (booking?.clientId || events[0].clientId))
      ?.name || events[0].name;
  const intervals = events
    .filter((e) => !remaining || remaining.includes(e.id))
    .map((s) => interval(s, lead))
    .sort((a, b) => a.report.localeCompare(b.report));
  const timed = intervals.filter((slot) => !slot.allDay);
  if (timed.some((a, i) => i > 0 && clashes(a, timed[i - 1])))
    fail('Overlapping functions need separate crew slots.');
  return { project, intervals };
}

export function unavailable(
  blocks: { from: string; to: string }[],
  i: Interval,
) {
  return blocks.some(
    (b) => i.report < b.to + 'T24:00' && b.from + 'T00:00' < i.end,
  );
}
