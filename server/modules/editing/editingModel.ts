import { type Workflow } from '../bookings/commitments.js';
import { z } from 'zod';
import type { Delivery } from '../workspace/workspaceModel.js';
import { spec } from './editingValidation.js';

export const editingProjection = {
  'data.bookings.id': 1,
  'data.bookings.estimateId': 1,
  'data.bookings.version': 1,
  'data.bookings.clientId': 1,
  'data.bookings.orderId': 1,
  'data.bookings.events.name': 1,
  'data.bookings.acceptedOn': 1,
  'data.bookings.date': 1,
  'data.bookings.status': 1,
  'data.bookings.deliverables': 1,
  'data.quotes.id': 1,
  'data.quotes.versions.number': 1,
  'data.quotes.versions.deliverableSelections': 1,
  'data.clients.id': 1,
  'data.clients.name': 1,
  'data.documents.id': 1,
  'data.documents.number': 1,
};

type FileEntry = {
  kind: string;
  url: string;
  label: string;
  received: string;
  expiry?: string;
  by: string;
};

type Batch = {
  id: string;
  task: string;
  quantity: number;
  version: number;
  stage:
    | 'Accepted'
    | 'Client review'
    | 'Revision required'
    | 'Approved'
    | 'Delivered';
  preview?: string;
  approval?: { approver: string; approvedOn: string; method: string };
  delivery?: {
    recipient: string;
    delivered: string;
    final?: string;
    offline?: string;
  };
};

export type Output = z.infer<typeof spec> & {
  workflow?: Workflow;
  id: string;
  legacy?: Delivery;
  selected?: number;
  files: FileEntry[];
  batches: Batch[];
};

export type Log = {
  actor: string;
  at: string;
  message: string;
  output?: string;
  batch?: string;
  version?: number;
  charge?: number;
  agreement?: string;
  details?: object;
};

export type EditingJob = {
  _id: string;
  ref: string;
  clientId: string;
  bookingId?: string;
  name: string;
  brief: string;
  external: string;
  priority: string;
  due: string;
  amount?: number;
  created: string;
  revision: number;
  state: 'Active' | 'On hold' | 'Cancelled';
  outputs: Output[];
  history: Log[];
  repeat?: string;
};
