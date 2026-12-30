import { randomUUID as uid,createHash } from 'node:crypto';
import { z } from 'zod';
import type { Booking,StudioData } from '../workspace/workspaceModel.js';
import { spec,qty } from './editingValidation.js';
import { type Output,type EditingJob } from './editingModel.js';

const studioDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
});

export const day = () => studioDate.format(new Date());

export const ref = (key: string) =>
  'ED-' + key.replaceAll('-', '').slice(0, 12).toUpperCase();

export const newOutput = (s: z.infer<typeof spec>): Output => ({
  ...s,
  id: uid(),
  files: [
    ...(s.source
      ? [
          {
            kind: 'Source',
            url: s.source,
            label: 'Source files',
            received: day(),
            by: '',
          },
        ]
      : []),
    ...(s.reference
      ? [
          {
            kind: 'Reference',
            url: s.reference,
            label: 'Reference',
            received: day(),
            by: '',
          },
        ]
      : []),
  ],
  batches: [],
});

export function jobLookups(data: StudioData) {
  return {
    quotes: new Map(data.quotes.map((q) => [q.id, q])),
    names: new Map(data.clients.map((c) => [c.id, c.name])),
    orders: new Map(data.documents.map((d) => [d.id, d.number])),
  };
}

export function linkedJob(
  data: StudioData,
  b: Booking,
  index = jobLookups(data),
): EditingJob {
  const quote = index.quotes
    .get(b.estimateId)
    ?.versions.find((v) => v.number === b.version);
  const key = createHash('sha256')
    .update('editing/' + b.id)
    .digest('hex')
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-5$3-8$4-$5');
  return {
    _id: key,
    ref: ref(key),
    clientId: b.clientId,
    bookingId: b.id,
    name:
      (index.names.get(b.clientId) || 'Booking') +
      ' · ' +
      (index.orders.get(b.orderId) || b.events[0]?.name || 'Booking'),
    brief: '',
    priority: 'Normal',
    external: '',
    created: b.date,
    due: '',
    revision: 0,
    state: b.status === 'Cancelled' ? 'Cancelled' : 'Active',
    history: [],
    outputs: b.deliverables.map((d) => {
      const s = quote?.deliverableSelections?.find((s) => s.id === d.id);
      // Photo estimates use a separate, sometimes descriptive, count field.
      // Preserve ranges for manual confirmation instead of guessing a quantity.
      const count = s?.kind === 'Edited Photos' && s.photoCount?.trim();
      const quantity = count
        ? /^\d+$/.test(count) && qty.safeParse(Number(count)).success
          ? Number(count)
          : 0
        : Number(s?.quantity);
      return {
        id: d.id,
        legacy: { ...d },
        name: d.name,
        service: s?.kind || 'Custom',
        quantity: Number.isInteger(quantity) && quantity > 0 ? quantity : 0,
        unit: s?.kind === 'Edited Photos' ? 'photos' : 'items',
        duration: s?.duration,
        size: s?.size,
        pages: Number(s?.pages) || undefined,
        start: '',
        due: d.due,
        instructions: '',
        files: [],
        batches: [],
      };
    }),
  };
}
