import { z } from 'zod';
import { type CrewRequirement } from '../bookings/crew.js';
import type { scope } from './assignmentValidation.js';

export const statuses = [
  'Vacant',
  'Planned',
  'Confirmed',
  'In progress',
  'Submitted',
  'Completed',
  'Cancelled',
  'Replaced',
] as const;

type Status = (typeof statuses)[number];

export const closed: Status[] = ['Completed', 'Cancelled', 'Replaced'];

export const reserved: Status[] = ['Confirmed', 'In progress', 'Submitted'];

export const moves: Record<Status, Status[]> = {
  Vacant: ['Planned'],
  Planned: ['Confirmed'],
  Confirmed: ['In progress'],
  'In progress': ['Submitted'],
  Submitted: ['Completed', 'In progress'],
  Completed: [],
  Cancelled: [],
  Replaced: [],
};

export type Interval = {
  eventId: string;
  name: string;
  venue: string;
  start: string;
  end: string;
  report: string;
  allDay?: true;
};

type Entry = {
  at: Date;
  actor: string;
  status: Status;
  message: string;
  before?: Interval[];
};

export type Assignment = {
  _id: string;
  revision: number;
  crewPositionKey?: string;
  crewSource?: {
    code: CrewRequirement['code'];
    position: number;
    version: number;
    estimateId: string;
  };
  scope:
    | z.infer<typeof scope>
    | { kind: 'editing'; projectId: string; eventId: string };
  editing?: {
    name: string;
    unit: string;
    quantity: number;
    due: string;
    batch?: string;
    submitted: number;
    accepted: number;
    preview?: string;
  };
  project: string;
  role: string;
  leadMinutes: number;
  responsibilities: string;
  notes: string;
  memberId?: string;
  memberName?: string;
  status: Status;
  intervals: Interval[];
  history: Entry[];
  accepted?: string[];
  previousId?: string;
  nextId?: string;
  compatibleWith?: string[];
};
