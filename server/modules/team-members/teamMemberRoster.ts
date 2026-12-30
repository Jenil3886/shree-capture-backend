import type { Settings, StudioData } from '../workspace/workspaceModel.js';
import { type Profile } from './teamMemberValidation.js';
export const key = (s: string) => s.trim().toLowerCase();

type Legacy = Settings['team'][number];

export function fromRoster(m: Legacy): Profile {
  return {
    _id: m.id,
    name: m.name,
    revision: 0,
    type: m.role === 'Freelancer' ? 'Freelancer' : 'Internal',
    active: !m.inactive,
    roles: [],
    skills: [],
    email: '',
    phone: '',
    joined: '',
    notes: '',
    unavailable: [],
  };
}

export function migrationPlan(team: Legacy[], existing: string[]) {
  const pending: Profile[] = [],
    review: string[] = [];
  for (const m of team) {
    if (
      !m.id ||
      !m.name.trim() ||
      team.some(
        (n) => n !== m && (n.id === m.id || key(n.name) === key(m.name)),
      )
    ) {
      review.push(m.id);
      continue;
    }
    if (!existing.includes(m.id)) pending.push(fromRoster(m));
  }
  return { pending, review };
}

type Work = {
  reserved?: boolean;
  assignmentId?: string;
  id: string;
  title: string;
  kind: string;
  date: string;
  end: string;
  description: string;
  closed: boolean;
};

export function workFor(data: StudioData, member: Legacy) {
  const work: Work[] = [];
  if (
    data.settings.team.filter((m) => key(m.name) === key(member.name))
      .length !== 1
  )
    return work;
  function shoot(s: StudioData['shoots'][number], status = 'Confirmed') {
    if (s.crew.includes(member.name))
      work.push({
        id: s.id,
        title: s.name,
        kind: 'Shoot',
        date: s.date,
        end: s.endDate || s.date,
        description: [status, s.start && s.start + ' – ' + s.end, s.venue]
          .filter(Boolean)
          .join(' · '),
        closed: status !== 'Confirmed',
      });
  }
  for (const s of data.shoots) shoot(s);
  for (const b of data.bookings) {
    for (const s of b.events) shoot(s, b.status);
    for (const d of b.deliverables)
      if (d.owner === member.name)
        work.push({
          id: b.id + '/' + d.id,
          title: d.name,
          kind: 'Delivery',
          date: d.due,
          end: d.due,
          description: b.status === 'Cancelled' ? 'Cancelled' : d.stage,
          closed: b.status !== 'Confirmed' || d.stage === 'Delivered',
        });
  }
  return work.sort((a, b) => a.date.localeCompare(b.date));
}
