import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const webLink = (hosts: readonly string[]) =>
  z
    .union([
      z.literal(''),
      z
        .string()
        .max(512)
        .refine((value) => {
          try {
            const url = new URL(value);
            return (
              url.protocol === 'https:' &&
              !url.username &&
              !url.password &&
              !url.port &&
              hosts.includes(url.hostname)
            );
          } catch {
            return false;
          }
        }, 'Use a supported HTTPS link.'),
    ])
    .optional();

const uploadedAsset = z
  .string()
  .regex(/^\/api\/branding\/assets\/[0-9a-f-]{36}$/);
const brandAsset = z
  .union([
    uploadedAsset,
    z.enum([
      '/brand/header-wordmark.webp',
      '/brand/footer-wordmark.webp',
      '/brand/wordmark-light.webp',
      '/brand/wordmark-dark.webp',
      '/brand/favicon.png',
    ]),
  ])
  .optional();
const documentAsset = z
  .union([
    uploadedAsset,
    z.enum(['/brand/shree-capture-dark.png', '/brand/shree-capture-light.png']),
  ])
  .optional();

export const businessProfileSchema = z.strictObject({
  legalName: text(120).optional(),
  tagline: text(160).optional(),
  description: text(600).optional(),
  foundingYear: z
    .number()
    .int()
    .min(1800)
    .max(new Date().getUTCFullYear())
    .optional(),
  city: text(100).optional(),
  serviceLocations: text(480)
    .refine(
      (value) =>
        !/[<>@]/.test(value) &&
        value.split(',').every((item) => item.trim().length <= 100),
      'Use comma-separated public place names.',
    )
    .optional(),
  state: text(100).optional(),
  country: text(100).optional(),
  postalCode: text(24).optional(),
  maps: webLink(['maps.google.com', 'maps.app.goo.gl', 'www.google.com']),
  instagram: webLink(['instagram.com', 'www.instagram.com']),
  facebook: webLink(['facebook.com', 'www.facebook.com']),
  youtube: webLink(['youtube.com', 'www.youtube.com', 'youtu.be']),
  branding: z
    .strictObject({
      logo: brandAsset,
      alternateLogo: brandAsset,
      favicon: brandAsset,
      icon: brandAsset,
      socialImage: brandAsset,
      documentLogo: documentAsset,
      watermark: documentAsset,
      watermarkEnabled: z.boolean().optional(),
      watermarkOpacity: z.number().min(0.02).max(0.2).optional(),
      watermarkSize: z.number().int().min(20).max(70).optional(),
    })
    .optional(),
  disclosure: z
    .strictObject({
      address: z.boolean().optional(),
      serviceLocations: z.boolean().optional(),
      maps: z.boolean().optional(),
      instagram: z.boolean().optional(),
      facebook: z.boolean().optional(),
      youtube: z.boolean().optional(),
      tagline: z.boolean().optional(),
      description: z.boolean().optional(),
      foundingYear: z.boolean().optional(),
    })
    .optional(),
  useBusinessContactOnDocuments: z.boolean().optional(),
});

export type BusinessProfile = z.infer<typeof businessProfileSchema>;
