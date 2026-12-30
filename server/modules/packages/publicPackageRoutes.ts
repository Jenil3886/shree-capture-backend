import type { PackageCategory } from './samplePackageModel.js';
import { isProduction } from '../../config/environment.js';
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  type QuotationRuntime,
  validatePdf,
} from '../../infrastructure/documents/quotationArtifacts.js';
import { checksum } from '../quotations/quotationContent.js';
import { id, invalid } from '../estimates/structuredEstimate.js';
import {
  sampleCollections,
  type Contact,
  type PackageVersion,
  type PackageHead,
} from './samplePackageModel.js';
import {
  quotationPackage,
  publicPackagePage,
  publicPackageTitle,
  publicUrl,
  legacySampleTemplate,
  sampleDocument,
  sampleTemplate,
} from './samplePackageView.js';

import { missing, parse } from './packageRequest.js';

export function mountPublicPackageRoutes(
  publicRoutes: Router,
  {
    packageHeads,
    packageVersions,
    packageCategories,
  }: ReturnType<typeof sampleCollections>,
  siteOrigin: string,
  publicCatalogueEnabled: boolean,
  runtime: QuotationRuntime | undefined,
  {
    head,
    category,
    version,
    contact,
    sharing,
  }: {
    head: (key: string) => Promise<PackageHead>;
    category: (key: string) => Promise<PackageCategory>;
    version: (key: string, number: number) => Promise<PackageVersion>;
    contact: () => Promise<Contact>;
    sharing: (token: string) => string;
  },
  {
    archivePdf,
    storedPdf,
    pdfResponse,
  }: {
    archivePdf: (
      key: string,
      title: string,
      options: Parameters<typeof sampleDocument>[1],
    ) => Promise<Buffer>;
    storedPdf: (key: string) => Promise<Buffer>;
    pdfResponse: (
      res: Response,
      title: string,
      bytes: Buffer,
      download: boolean,
    ) => void;
  },
) {
  async function shared(token: string) {
    const packageHead = await packageHeads.findOne({ token });
    const entry = packageHead
      ? packageHead.current && !packageHead.archived
        ? await version(packageHead._id, packageHead.current)
        : null
      : await packageVersions.findOne({ token });
    if (
      !entry ||
      !entry.publishedAt ||
      entry.withdrawn ||
      entry.data.visibility === 'private' ||
      (entry.data.visibility === 'public' && !publicCatalogueEnabled)
    )
      return missing();
    if (!packageHead && (await head(entry.packageId)).archived)
      return missing();
    return entry;
  }
  async function listing(
    categoryId: string | undefined,
    skip: number,
    limit: number,
  ): Promise<PackageVersion[]> {
    return packageHeads
      .aggregate<PackageVersion>([
        { $match: { archived: false } },
        {
          $lookup: {
            from: packageVersions.collectionName,
            localField: '_id',
            foreignField: 'packageId',
            let: {
              current: {
                $cond: [
                  { $eq: [{ $type: '$websiteVersion' }, 'missing'] },
                  {
                    $cond: [
                      { $eq: ['$currentVisibility', 'public'] },
                      '$current',
                      null,
                    ],
                  },
                  '$websiteVersion',
                ],
              },
            },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$version', '$$current'] },
                  publishedAt: { $exists: true },
                  withdrawn: { $ne: true },
                  'data.visibility': { $in: ['public', 'link'] },
                  ...(categoryId && { 'data.categoryId': categoryId }),
                },
              },
            ],
            as: 'published',
          },
        },
        { $unwind: '$published' },
        { $replaceWith: '$published' },
        { $sort: { 'data.order': 1, 'data.name': 1, _id: 1 } },
        { $skip: skip },
        { $limit: limit },
      ])
      .toArray();
  }
  function summary(entry: PackageVersion, token: string) {
    const item = publicPackagePage(entry, entry.categoryName!);
    return {
      name: item.name,
      description: item.description,
      duration: item.duration,
      coverageDays: item.coverageDays,
      price: item.price,
      coverage: item.coverage.map(({ name, coverage }) => ({ name, coverage })),
      deliverables: item.deliverables.map(({ name, quantity, unit }) => ({
        name,
        quantity,
        unit,
      })),
      coverAlt: item.coverAlt,
      token,
      whatsapp: entry.contact?.whatsapp,
    };
  }
  publicRoutes.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    next();
  });
  publicRoutes.get('/', async (req, res) => {
    const categoryId =
      req.query.category === undefined
        ? undefined
        : parse(id, req.query.category);
    const page = parse(
      z.coerce.number().int().min(1).max(10000),
      req.query.page ?? 1,
    );
    if (!publicCatalogueEnabled) {
      res.json({ categories: [], more: false });
      return;
    }
    if (categoryId && !(await packageCategories.findOne({ _id: categoryId })))
      return missing();
    const rows = await listing(categoryId, (page - 1) * 24, 25);
    const visible = rows.slice(0, 24);
    const groups = await packageCategories
      .find({ _id: { $in: visible.map((row) => row.data.categoryId) } })
      .sort({ order: 1, name: 1 })
      .toArray();
    res.json({
      more: rows.length > 24,
      categories: groups.flatMap((group) => {
        const packages = visible.filter(
          (row) => row.data.categoryId === group._id,
        );
        return packages.length
          ? [
              {
                id: group._id,
                name: publicPackageTitle(group.name, 'Photography'),
                packages: packages.map((row) => summary(row, row.token)),
              },
            ]
          : [];
      }),
    });
  });
  publicRoutes.get('/category/:id/pdf', async (req, res) => {
    if (!publicCatalogueEnabled) return missing();
    const key = parse(id, req.params.id);
    const [group, rows] = await Promise.all([
      category(key),
      listing(key, 0, 41),
    ]);
    if (!rows.length) return missing();
    if (rows.length > 40)
      invalid(
        'This category exceeds the PDF limit. Download individual packages.',
      );
    const title = group.name + ' Packages';
    const options = rows.map((row) => ({
      item: quotationPackage(row, row.categoryName!),
      contact: row.contact!,
      defaults: row.quotationDefaults,
    }));
    const pdfKey = checksum(
      JSON.stringify([
        sampleTemplate,
        runtime?.renderer.version,
        title,
        rows.map((row) => row.pdfKey),
        options,
      ]),
    );
    // Existing combined PDFs remain available for the exact original published set.
    const legacyKey = checksum(
      JSON.stringify([
        legacySampleTemplate,
        runtime?.renderer.version,
        title,
        rows.map((row) => row.pdfKey),
      ]),
    );
    const legacy = rows.every((row) => !row.quotationDefaults)
      ? await runtime?.storage.find(legacyKey)
      : undefined;
    if (legacy) validatePdf(legacy.bytes);
    const bytes = legacy?.bytes ?? (await archivePdf(pdfKey, title, options));
    const latest = await listing(key, 0, 41);
    if (
      latest.length !== rows.length ||
      latest.some((row, index) => row._id !== rows[index]._id)
    )
      return missing();
    pdfResponse(res, title, bytes, req.query.download === '1');
  });
  publicRoutes.get('/shared/:token/cover', async (req, res) => {
    const record = await shared(parse(id, req.params.token));
    const photo = record.data.cover;
    if (!photo) return missing();
    res.type('jpeg').send(Buffer.from(photo.jpeg.split(',')[1], 'base64'));
  });
  publicRoutes.get('/shared/:token/pdf', async (req, res) => {
    const token = parse(id, req.params.token);
    const record = await shared(token);
    if (!record.pdfKey) return missing();
    const bytes = await storedPdf(record.pdfKey);
    if ((await shared(token))._id !== record._id) return missing();
    pdfResponse(
      res,
      publicPackageTitle(record.categoryName ?? '', 'Photography') +
        '-' +
        publicPackageTitle(record.data.name),
      bytes,
      req.query.download === '1',
    );
  });
  publicRoutes.get('/shared/:token', async (req, res) => {
    const token = parse(id, req.params.token);
    const [row, studio] = await Promise.all([shared(token), contact()]);
    res.json({
      category: publicPackageTitle(row.categoryName ?? '', 'Photography'),
      package: {
        ...publicPackagePage(row, row.categoryName!),
        token: row.token,
        quotationUrl:
          !isProduction() || publicUrl(siteOrigin)
            ? sharing(row.token)
            : undefined,
        whatsapp: studio.whatsapp || row.contact?.whatsapp,
      },
    });
  });
}
