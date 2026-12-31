import { z } from 'zod';
import type { StudioCollections } from '../../database/database.js';

const phone = z
  .string()
  .trim()
  .max(30)
  .regex(/^\+?[0-9 ()-]+$/)
  .transform((value) => value.replace(/\D/g, ''))
  .pipe(z.string().regex(/^[1-9]\d{7,14}$/, 'Include the country code.'));

export const businessContactSchema = z.strictObject({
  whatsapp: phone,
  calling: phone,
  email: z.string().trim().max(254).pipe(z.email()),
  followUp: z.boolean(),
  template: z
    .string()
    .trim()
    .min(1)
    .max(1200)
    .refine(
      (text) =>
        !/[{}]/.test(
          text.replace(/\{(customerName|eventType|location|eventDate)\}/g, ''),
        ),
      'Use only supported message fields.',
    ),
});

export type BusinessContact = z.infer<typeof businessContactSchema>;

export const defaultBusinessContact: BusinessContact = {
  whatsapp: '916351195084',
  calling: '916351195084',
  email: 'shreemukundamcapture@gmail.com',
  followUp: true,
  template: `Hello Shree Capture,

I have submitted an enquiry through your website.

Name: {customerName}
Event: {eventType}
Location: {location}
Event Date: {eventDate}

I would like to discuss the details further.`,
};

export async function publicBusinessContact(
  records: StudioCollections['workspaceData'],
) {
  const row = await records.findOne(
    { _id: 'studio' },
    {
      projection: { _id: 0, 'data.settings.businessContact': 1 },
    },
  );
  const { calling, email, whatsapp, followUp, template } =
    businessContactSchema.parse(
      row?.data?.settings?.businessContact ?? defaultBusinessContact,
    );
  return { calling, email, whatsapp, ...(followUp && { template }) };
}
