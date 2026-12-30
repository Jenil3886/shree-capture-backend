import { type Reservation } from './equipment.js';

export type RecordState = {
  _id: string;
  version: number;
  bookingId?: string;
  required?: number;
  timing?: Record<string, { start: string; end: string; venue: string }>;
  proof: Record<string, string>;
  equipment: Reservation[];
  advances: { payment: string; verified?: string; evidence: string }[];
  history: string[];
  advance?: number;
  exceptions?: string[];
};

export function workflow(name: string) {
  if (/album/i.test(name))
    return [
      'Selection',
      'Design',
      'Client approval',
      'Printing',
      'Quality check',
    ];
  if (/video|film|reel|teaser/i.test(name))
    return [
      'Footage received',
      'Backup verified',
      'Editing',
      'Colour and sound review',
      'Client revision',
      'Final export',
    ];
  if (/photo|portrait/i.test(name))
    return [
      'Media received',
      'Backup verified',
      'Selection',
      'Editing',
      'Quality review',
      'Client review',
    ];
  return ['Preparation', 'Quality review'];
}
