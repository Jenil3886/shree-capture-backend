import { z } from 'zod';
import { businessProfileSchema } from '../settings/businessProfile.js';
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
  alternateCalling: z.union([phone, z.literal('')]).optional(),
  useCallingForWhatsApp: z.boolean().optional(),
  disclosure: z
    .strictObject({
      calling: z.boolean().optional(),
      email: z.boolean().optional(),
      whatsapp: z.boolean().optional(),
      alternateCalling: z.boolean().optional(),
    })
    .optional(),
  backup: z
    .strictObject({
      calling: phone.optional(),
      email: z.string().trim().max(254).pipe(z.email()).optional(),
      expiresAt: z.iso.datetime(),
      approved: z.boolean(),
    })
    .refine(
      (backup) => !backup.approved || !!(backup.calling || backup.email),
      'An approved backup needs a phone number or email address.',
    )
    .optional(),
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
  session?: import('mongodb').ClientSession,
) {
  const row = await records.findOne(
    { _id: 'studio' },
    {
      session,
      projection: {
        _id: 0,
        'data.settings.name': 1,
        'data.settings.address': 1,
        'data.settings.businessProfile': 1,
        'data.settings.businessContact': 1,
      },
    },
  );
  const settings = row?.data?.settings;
  const contact = businessContactSchema.safeParse(
    settings?.businessContact ?? defaultBusinessContact,
  );
  const profile = businessProfileSchema.safeParse(settings?.businessProfile);
  const info = profile.success ? profile.data : undefined;
  const visible = info?.disclosure;
  const socials = {
    ...(visible?.instagram && info?.instagram && { instagram: info.instagram }),
    ...(visible?.facebook && info?.facebook && { facebook: info.facebook }),
    ...(visible?.youtube && info?.youtube && { youtube: info.youtube }),
  };
  if (
    settings?.businessProfile === undefined &&
    settings?.businessContact?.disclosure === undefined &&
    contact.success
  ) {
    const value = contact.data;
    if (
      !value.backup &&
      !value.useCallingForWhatsApp &&
      !value.alternateCalling
    )
      return {
        calling: value.calling,
        email: value.email,
        whatsapp: value.whatsapp,
        ...(value.followUp && { template: value.template }),
      };
  }
  const value = contact.success ? contact.data : undefined;
  const show = value?.disclosure;
  const backup = value?.backup;
  const approvedBackup =
    backup?.approved && Date.parse(backup.expiresAt) > Date.now();
  const allowWhatsApp = value && show?.whatsapp !== false;
  return {
    version: 2,
    ...(settings?.name && { name: settings.name }),
    ...(visible?.tagline && info?.tagline && { tagline: info.tagline }),
    ...(visible?.description &&
      info?.description && { description: info.description }),
    ...(visible?.foundingYear &&
      info?.foundingYear && { foundingYear: info.foundingYear }),
    ...(visible?.serviceLocations &&
      info?.serviceLocations && {
        serviceLocations: info.serviceLocations
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      }),
    ...(visible?.address && {
      ...(info?.city && { locality: info.city }),
      ...(info?.state && { region: info.state }),
      ...(info?.country && { country: info.country }),
      address: [
        settings?.address,
        info?.city,
        info?.state,
        info?.postalCode,
        info?.country,
      ]
        .filter(Boolean)
        .join(', '),
    }),
    ...(visible?.maps && info?.maps && { maps: info.maps }),
    ...(info?.branding?.logo && { logo: info.branding.logo }),
    ...(info?.branding?.alternateLogo && {
      alternateLogo: info.branding.alternateLogo,
    }),
    ...(info?.branding?.favicon && { favicon: info.branding.favicon }),
    ...(info?.branding?.icon && { icon: info.branding.icon }),
    ...(info?.branding?.socialImage && {
      socialImage: info.branding.socialImage,
    }),
    socials,
    ...(value && show?.calling !== false && { calling: value.calling }),
    ...(value && show?.email !== false && { email: value.email }),
    ...(value?.alternateCalling &&
      show?.alternateCalling && { alternateCalling: value.alternateCalling }),
    ...(allowWhatsApp && {
      whatsapp: value.useCallingForWhatsApp ? value.calling : value.whatsapp,
      ...(value.followUp && { template: value.template }),
    }),
    ...(approvedBackup && {
      backup: {
        ...(show?.calling !== false &&
          backup.calling && { calling: backup.calling }),
        ...(show?.email !== false && backup.email && { email: backup.email }),
        expiresAt: backup.expiresAt,
      },
    }),
  };
}
