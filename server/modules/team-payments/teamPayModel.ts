import { z } from 'zod';
import type { Settings } from '../workspace/workspaceModel.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';

export const units = [
  'Assignment',
  'Booking',
  'Function',
  'Day',
  'Shift',
  'Hour',
  'Edited photo',
  'Retouched photo',
  'Video',
  'Reel',
  'Film',
  'Album',
  'Album page',
  'Custom',
  'Editing job',
] as const;

export const arrangements = [
  'Freelancer',
  'Internal per assignment',
  'Fixed salary',
  'Core partner',
  'External collaborator',
] as const;

export const categories = [
  'Extra hours',
  'Event coverage',
  'Editing',
  'Revision',
  'Travel',
  'Food',
  'Equipment',
  'Other',
] as const;

export const kinds = [
  'Member statement',
  'Settlement summary',
  'Payment acknowledgement',
  'Salary slip',
] as const;

const key = z.uuid(),
  text = z.string().trim().min(1).max(300),
  date = z.iso.date(),
  amount = z.int().min(1).max(100000000000),
  optional = z.string().trim().max(300).default('');

const line = z.strictObject({ assignment: key, amount });

const splits = z.array(line).max(100);

export type Split = z.infer<typeof line>;

const operations = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('basis'),
    basis: z.enum(arrangements),
    reason: text,
  }),
  z.strictObject({
    type: z.literal('rate'),
    role: text,
    service: optional,
    unit: z.enum(units),
    rate: amount,
    effective: date,
  }),
  z.strictObject({ type: z.literal('retire'), source: key, reason: text }),
  z.strictObject({
    type: z.literal('terms'),
    assignment: key,
    unit: z.enum(units),
    quantity: z.number().positive().max(1000000),
    rate: amount,
    service: optional,
    due: date.optional(),
    extra: z.boolean().default(false),
    reason: text,
    propose: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('exclude'),
    assignment: key,
    coverage: z.enum([
      'Salary covered',
      'Partner covered',
      'Unpaid by agreement',
    ]),
    reason: text,
  }),
  z.strictObject({ type: z.literal('approve'), assignment: key }),
  z.strictObject({
    type: z.literal('adjust'),
    assignment: key,
    amount,
    category: z.enum(categories),
    kind: z.enum(['Extra', 'Reimbursement', 'Reduction']),
    proof: optional,
    reason: text,
    checked: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('close'),
    assignment: key,
    fee: z.int().min(0).max(100000000000),
    reason: text,
  }),
  z.strictObject({
    type: z.literal('pay'),
    date,
    amount,
    mode: z.enum(['Cash', 'UPI', 'Bank Transfer']),
    reference: optional,
    note: optional,
    lines: splits,
    advance: z.boolean().default(false),
    repeat: optional,
  }),
  z.strictObject({
    type: z.literal('apply'),
    source: key,
    lines: splits.min(1),
  }),
  z.strictObject({
    type: z.literal('reverse'),
    source: key,
    assignment: key.optional(),
    amount,
    reason: text,
    kind: z.enum(['Correction', 'Refund', 'Release to advance']),
  }),
  z.strictObject({
    type: z.literal('issue'),
    kind: z.enum(kinds),
    source: key.optional(),
    month: z
      .string()
      .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
      .optional(),
  }),
]);

export const request = z.strictObject({
  requestId: key,
  version: text,
  member: key,
  operation: operations,
});

export type Operation = z.infer<typeof operations>;

export type Terms = Extract<Operation, { type: 'terms' }>;

export type Snapshot = {
  project: string;
  role: string;
  projectId: string;
  bookingId?: string;
  eventId?: string;
  label: string;
  events: string[];
  basis: string;
  memberName: string;
  tasks: string[];
  pagesPerUnit?: number;
};

export type Paper = {
  number: string;
  title: string;
  issuedOn?: string;
  period?: string;
  references?: string[];
  studio: Pick<Settings, 'name' | 'address' | 'email' | 'contacts'>;
  brand?: {
    logo?: string;
    watermark?: string;
    watermarkEnabled?: boolean;
    watermarkOpacity?: number;
    watermarkSize?: number;
  };
  member: string;
  phone: string;
  date: string;
  method: string;
  rows: {
    label: string;
    amount: number;
    detail?: string;
    allocation?: boolean;
  }[];
  paid: number;
  outstanding: number;
  credit: number;
  approved: number;
  earned: number;
  amount?: number;
};

export type TeamEntry = {
  claim?: string;
  _id: string;
  seq: number;
  actor: string;
  at: string;
  member: string;
  digest: string;
  op: Operation | { type: 'earn'; assignment: string; quantity: number };
  snapshot?: Snapshot;
  earned?: number;
  approved?: number;
  paper?: Paper;
  settled?: string[];
};

export type Entry = TeamEntry;

export const fail = (msg: string, status = 422): never => {
  throw new WorkspaceError(status, msg);
};

export function must<T>(value: T | null | undefined): T {
  return value ?? fail('Team record not found.', 404);
}

export const today = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export function total(ns: number[]) {
  const value = ns.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(value)) fail('Amount outside the supported range.');
  return value;
}

export function product(quantity: number, rate: number) {
  const value = quantity * rate;
  if (!Number.isSafeInteger(value) || value > 100000000000)
    fail('Use an exact amount in paise within the supported range.');
  return value;
}

export const taskKey = (e: Entry) =>
  'assignment' in e.op ? e.op.assignment : undefined;

export const norm = (s: string) => s.trim().toLowerCase();

export const piece = (u: string) =>
  units.slice(6, 13).includes(u as (typeof units)[number]);

export const money = (p: number) =>
  (p / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

export const sumLine = (lines: Split[], id: string) =>
  total(lines.filter((l) => l.assignment === id).map((l) => l.amount));
