import { z } from 'zod';
import { slots } from '../editorial-media/model.js';

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) =>
        !/[<>\u007f]/u.test(value) &&
        !Array.from(value).some(
          (char) => char < ' ' && !'\t\n\r'.includes(char),
        ),
      'Use plain text.',
    )
    .refine(
      (value) =>
        !/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[ ().-]*){9,}/i.test(value),
      'Use Business Settings for contact details.',
    );
export const slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const uuid = z.uuid();
export const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const kinds = z.enum([
  'page',
  'home',
  'about',
  'enquiry',
  'packages',
  'portfolio',
  'category',
  'gallery',
  'service',
  'story',
  'navigation',
  'footer',
]);
export type Kind = z.infer<typeof kinds>;

const systemRoutes = {
  home: ['home', '/'],
  about: ['about', '/about'],
  enquiry: ['enquiry', '/enquiry'],
  packages: ['packages', '/packages'],
  navigation: ['navigation', null],
  footer: ['footer', null],
  portfolio: ['work', '/work'],
} as const;
const reserved = new Set([
  'admin',
  'api',
  'auth',
  'edit',
  'login',
  'preview',
  'settings',
  'share',
  'shared',
  'studio',
  'draft',
  'null',
]);
const routePrefixes = {
  page: '/pages/',
  category: '/work/category/',
  gallery: '/work/gallery/',
  service: '/services/',
  story: '/story/',
} as const;
const fixedLinks = new Set([
  '/',
  '/work',
  '/about',
  '/#about',
  '/enquiry',
  '/packages',
  '/stories',
  '/services/wedding-photography',
  '/services/portrait-photography',
  '/work?category=wedding',
  '/work?category=portrait',
  '/work?category=travel',
]);

export function requiredSystem(kind: Kind) {
  return Object.hasOwn(systemRoutes, kind);
}
export function pathFor(kind: Kind, value: string) {
  if (kind === 'page' && value === 'stories') return '/stories';
  if (Object.hasOwn(systemRoutes, kind))
    return systemRoutes[kind as keyof typeof systemRoutes][1];
  return routePrefixes[kind as keyof typeof routePrefixes] + value;
}
export function eligibleSlug(kind: Kind, value: string) {
  if (Object.hasOwn(systemRoutes, kind))
    return systemRoutes[kind as keyof typeof systemRoutes][0] === value;
  return !reserved.has(value);
}
export function approvedRoute(path: string) {
  return (
    fixedLinks.has(path) ||
    /^\/work\?category=[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) ||
    /^\/enquiry\?category=(wedding|portrait|travel)$/i.test(path) ||
    /^\/(?:pages|services|story|work\/(?:category|gallery))\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(
      path,
    )
  );
}
const link = z.strictObject({
  label: text(80),
  hidden: z.boolean().optional(),
  to: z
    .string()
    .max(120)
    .refine(approvedRoute, 'Choose an approved internal route.'),
});
const mediaTarget = slug.optional();
const alt = text(220);
const caption = text(300).optional();
export const mediaReference = z.discriminatedUnion('source', [
  z.strictObject({
    source: z.literal('placement'),
    id: z
      .string()
      .max(160)
      .regex(/^[a-z0-9:-]+$/),
    alt,
    caption,
    target: mediaTarget,
  }),
  z.strictObject({
    source: z.literal('branding'),
    id: uuid,
    alt,
    target: mediaTarget,
  }),
  z
    .strictObject({
      source: z.literal('editorial'),
      id: uuid,
      alt: z.union([alt, z.literal('')]),
      caption,
      decorative: z.boolean().optional(),
      slot: slots.optional(),
      target: mediaTarget,
    })
    .refine(
      ({ alt, decorative }) => !decorative || alt === '',
      'Leave alternative text blank for a decorative photograph.',
    ),
]);
export type MediaReference = z.infer<typeof mediaReference>;

const sectionBase = {
  key: slug,
  order: z.number().int().min(0).max(100),
  visible: z.boolean(),
  eyebrow: text(120).optional(),
  accent: text(120).optional(),
  supporting: text(500).optional(),
  contentIds: z
    .array(uuid)
    .max(24)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
};
const sections = z.discriminatedUnion('type', [
  z.strictObject({
    ...sectionBase,
    type: z.literal('hero'),
    heading: text(160),
    subheading: text(240).optional(),
    media: z.array(mediaReference).max(8),
    links: z.array(link).max(3),
  }),
  z.strictObject({
    ...sectionBase,
    type: z.literal('text'),
    heading: text(160).optional(),
    paragraphs: z.array(text(1800)).min(1).max(10),
    links: z.array(link).max(5),
  }),
  z.strictObject({
    ...sectionBase,
    type: z.literal('gallery'),
    heading: text(160).optional(),
    media: z.array(mediaReference).min(1).max(30),
  }),
  z.strictObject({
    ...sectionBase,
    type: z.literal('founders'),
    heading: text(160).optional(),
    people: z
      .array(
        z.strictObject({
          name: text(80),
          id: z.enum(['prince', 'darshan', 'jenil']).optional(),
          role: text(120),
          experience: text(160).optional(),
          biography: text(600).optional(),
          image: mediaReference.optional(),
        }),
      )
      .min(1)
      .max(8),
  }),
  z.strictObject({
    ...sectionBase,
    type: z.literal('links'),
    heading: text(160).optional(),
    links: z.array(link).min(1).max(20),
  }),
  z.strictObject({
    ...sectionBase,
    type: z.literal('business-contact'),
    heading: text(160),
    description: text(300).optional(),
    channels: z
      .array(z.enum(['call', 'email', 'instagram', 'enquiry']))
      .min(1)
      .max(4)
      .refine((v) => new Set(v).size === v.length),
  }),
]);

export const draftBody = z
  .strictObject({
    title: text(160),
    layoutVersion: z.literal(1).optional(),
    presentation: z
      .strictObject({
        label: text(100).optional(),
        location: text(100).optional(),
        occasion: text(100).optional(),
        category: slug.optional(),
        frame: z.enum(['portrait', 'wide', 'landscape', 'standard']).optional(),
        standalone: z.boolean().optional(),
      })
      .optional(),
    heading: text(160).optional(),
    description: text(500).optional(),
    sections: z.array(sections).max(24),
    enquiryCopy: z
      .strictObject({
        instructions: text(500).optional(),
        button: text(80).optional(),
        successHeading: text(160).optional(),
        successMessage: text(500).optional(),
      })
      .optional(),
    copyright: text(180).optional(),
    seo: z
      .strictObject({
        title: text(100),
        description: text(320),
        image: mediaReference.optional(),
        socialTitle: text(160).optional(),
        socialDescription: text(500).optional(),
        noindex: z.boolean().optional(),
        routeSlug: slug.optional(),
      })
      .optional(),
  })
  .superRefine((content, ctx) => {
    if (
      new Set(content.sections.map((s) => s.key)).size !==
        content.sections.length ||
      new Set(content.sections.map((s) => s.order)).size !==
        content.sections.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['sections'],
        message: 'Section keys and positions must be unique.',
      });
    if (Buffer.byteLength(JSON.stringify(content)) > 32 * 1024)
      ctx.addIssue({ code: 'custom', message: 'Content exceeds 32 KiB.' });
    for (const section of content.sections) {
      if ('media' in section) {
        const placements = section.media.flatMap((ref) =>
          ref.target
            ? [
                ref.target +
                  ':' +
                  (ref.source === 'editorial' ? (ref.slot ?? '') : ''),
              ]
            : [],
        );
        if (new Set(placements).size !== placements.length)
          ctx.addIssue({
            code: 'custom',
            path: ['sections'],
            message: 'Image placement and crop pairs must be unique.',
          });
      }
      if (section.type === 'founders') {
        const ids = section.people.flatMap(({ id }) => (id ? [id] : []));
        if (new Set(ids).size !== ids.length)
          ctx.addIssue({
            code: 'custom',
            path: ['sections'],
            message: 'Founder identifiers must be unique.',
          });
      }
    }
  });
export type DraftBody = z.infer<typeof draftBody>;

const normalizedContent = (value: DraftBody) => ({
  ...value,
  sections: [...value.sections].sort((a, b) => a.order - b.order),
});

export function publishable(kind: Kind, value: DraftBody) {
  const body = normalizedContent(value);
  if (
    (body.enquiryCopy && kind !== 'enquiry') ||
    (body.copyright && kind !== 'footer')
  )
    return false;
  const visible = body.sections.filter((section) => section.visible);
  const permitted =
    kind === 'navigation'
      ? ['links']
      : kind === 'footer'
        ? ['links', 'text', 'business-contact']
        : [
            'hero',
            'text',
            'gallery',
            'links',
            ...(kind === 'about' ? ['founders'] : []),
            ...(kind === 'enquiry' || kind === 'about'
              ? ['business-contact']
              : []),
          ];
  const menu = visible.flatMap((section) =>
    section.type === 'links'
      ? section.links.filter(({ hidden }) => !hidden).map(({ to }) => to)
      : [],
  );
  if (
    (kind === 'navigation' || kind === 'footer') &&
    new Set(menu).size !== menu.length
  )
    return false;
  return (
    visible.length > 0 &&
    visible.every((section) => permitted.includes(section.type)) &&
    (!pathFor(kind, 'example') || Boolean(body.heading && body.seo))
  );
}

export function publicBody(value: DraftBody): DraftBody {
  // Reparse explicit structured fields to guard against legacy or stray database fields.
  return draftBody.parse({
    title: value.title,
    ...(value.layoutVersion && { layoutVersion: value.layoutVersion }),
    ...(value.presentation && { presentation: value.presentation }),
    ...(value.heading && { heading: value.heading }),
    ...(value.description && { description: value.description }),
    ...(value.seo && { seo: value.seo }),
    ...(value.enquiryCopy && { enquiryCopy: value.enquiryCopy }),
    ...(value.copyright && { copyright: value.copyright }),
    sections: normalizedContent(value)
      .sections.filter((section) => section.visible)
      .flatMap<DraftBody['sections'][number]>((section) => {
        if (!('links' in section)) return [section];
        const links = section.links.filter(({ hidden }) => !hidden);
        return section.type === 'links' && !links.length
          ? []
          : [{ ...section, links }];
      }),
  });
}
export function mediaOf(value: DraftBody) {
  const items = value.sections.flatMap((section): MediaReference[] => {
    if ('media' in section) return section.media;
    if ('people' in section)
      return section.people.flatMap(({ image }) => (image ? [image] : []));
    return [];
  });
  return value.seo?.image ? [...items, value.seo.image] : items;
}
export function linksOf(value: DraftBody) {
  return value.sections.flatMap((section) =>
    'links' in section ? section.links.map(({ to }) => to) : [],
  );
}
export function knownLink(path: string, routes: Set<string>) {
  const category = /^\/work\?category=([a-z0-9-]+)$/.exec(path);
  return (
    fixedLinks.has(path) ||
    routes.has(path) ||
    (routes.has(path.split('?')[0]) &&
      (/^\/enquiry\?category=(wedding|portrait|travel)$/i.test(path) ||
        (!!category && routes.has('/work/category/' + category[1]))))
  );
}
export const recordInput = z.strictObject({
  kind: kinds,
  slug,
  name: text(120),
  body: draftBody,
});
export type RecordInput = z.infer<typeof recordInput>;
