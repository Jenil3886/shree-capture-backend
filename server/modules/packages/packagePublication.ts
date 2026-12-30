import {
  packageInheritsTax,
  type Contact,
  type PackageVersion,
  type PackageQuotationDefaults,
} from './samplePackageModel.js';
import { packageQuotationReview } from './samplePackageView.js';

export function publicationBlockers(
  record: PackageVersion,
  studio: Contact,
  defaults: {
    approved: PackageQuotationDefaults | undefined;
    issues: string[];
  },
  canRender: boolean,
) {
  const inheritTax = packageInheritsTax(record.data);
  const blockers: {
    message: string;
    target: 'package' | 'defaults' | 'policies' | 'runtime';
    kind?:
      | 'contact'
      | 'tax'
      | 'package-tax'
      | 'service'
      | 'timeline'
      | 'crew'
      | 'coverage'
      | 'price-line';
    label?: string;
    outputId?: string;
    eventId?: string;
    section?: 'details' | 'deliverables' | 'pricing';
  }[] = [];
  if (!canRender)
    blockers.push({
      message: 'Configure the quotation PDF runtime before publishing.',
      target: 'runtime',
    });
  if (!(studio.phone || studio.email || studio.whatsapp))
    blockers.push({
      message:
        'Approve the Studio quotation configuration and a public contact before publishing.',
      target: 'policies',
      kind: 'contact',
    });
  if (
    inheritTax
      ? !studio.taxStatement
      : record.data.scope.tax.treatment === 'pending' ||
        !(record.data.scope.tax.note || studio.taxStatement)
  ) {
    blockers.push({
      message: inheritTax
        ? 'Approve the Studio tax wording in Quotation Policies.'
        : 'Resolve package tax review or choose Studio tax wording in Advanced Settings.',
      target: inheritTax ? 'policies' : 'package',
      kind: inheritTax ? 'tax' : 'package-tax',
    });
  }
  if (!defaults.approved)
    blockers.push(
      ...(defaults.issues.length
        ? defaults.issues
        : ['Approve the Studio payment schedule.']
      ).map((message) => ({ message, target: 'defaults' as const })),
    );
  const review = packageQuotationReview({
    ...record,
    publishedAt: undefined,
  });
  const held = new Set(review.withheldOutputs);
  const pending = new Set(review.pendingDeliveryOutputs);
  for (const item of record.data.scope.deliverables) {
    if (held.has(item) || pending.has(item))
      blockers.push({
        message: held.has(item)
          ? 'Review ' + item.name + ' before offering it to the client.'
          : 'Confirm the delivery timeline for ' + item.name + '.',
        label: item.name,
        target: 'package',
        kind: held.has(item) ? 'service' : 'timeline',
        outputId: item.id,
      });
  }
  blockers.push(
    ...review.issues
      .filter(
        (message) =>
          ![...review.withheldOutputs, ...review.pendingDeliveryOutputs].some(
            ({ name }) => message === name + ' needs confirmation.',
          ) &&
          message !== 'Confirm the client-facing delivery timelines.' &&
          message !== 'Resolve the package tax review before publishing.' &&
          message !==
            'Confirm the proposed Traditional Videographer role for Kanku Pagla.',
      )
      .map((message) => {
        const priceLine = review.withheldServices.find(
          ({ name }) => message === name + ' needs confirmation.',
        );
        const event = record.data.scope.events.find((entry) =>
          message.startsWith('Confirm drone')
            ? entry.coverage.includes('Drone')
            : entry.requirements.some(
                (requirement) =>
                  review.withheldRequirements.includes(requirement) &&
                  message === requirement.name + ' needs confirmation.',
              ),
        );
        return {
          message,
          label:
            priceLine?.name ||
            (message.startsWith('Confirm drone')
              ? 'Drone coverage'
              : message.replace(/ needs confirmation\.$/, '')),
          target: 'package' as const,
          kind: priceLine ? ('price-line' as const) : ('coverage' as const),
          section: priceLine ? ('pricing' as const) : ('details' as const),
          eventId: event?.id,
        };
      }),
  );
  if (review.inferredVideographer)
    blockers.push({
      message:
        'Confirm the proposed Traditional Videographer role for Kanku Pagla.',
      label: 'Traditional videographer for Kanku Pagla',
      kind: 'crew',
      section: 'details',
      target: 'package',
      eventId: record.data.scope.events.find(({ crewRequirements }) =>
        crewRequirements.some(({ label }) =>
          /traditional videographer/i.test(label),
        ),
      )?.id,
    });
  return blockers;
}
