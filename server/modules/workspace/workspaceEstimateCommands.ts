import type { CommandResult } from './workspaceCommands.js';

import { nextDocumentNumber } from '../documents/documentNumbers.js';
import {
  calculateMilestones,
  unique,
} from '../estimates/structuredEstimate.js';
import {
  deliverableSummaries,
  legacyQuotationLine,
  quotationSelection,
} from '../packages/deliverables.js';
import { crewTotal } from '../bookings/crew.js';
import { acceptQuote, issue } from './workspaceActions.js';
import {
  quoteTotal,
  today,
  toPaise,
  uid,
  type Client,
  type StudioData,
} from './workspaceModel.js';
import { WorkspaceError } from './workspaceError.js';
import { type WorkspaceCommand } from './workspaceCommandSchema.js';
import {
  clientFor,
  phoneKey,
  reject,
  existing,
  timingCheck,
} from './workspaceCommandChecks.js';

type EstimateCommand = Extract<
  WorkspaceCommand,
  { type: 'quote.save' | 'quote.accept' | 'quote.issue' }
>;

export function applyEstimateCommand(
  next: StudioData,
  command: EstimateCommand,
): CommandResult {
  switch (command.type) {
    case 'quote.save': {
      const q = command.id
        ? existing(
            next.quotes.find((q) => q.id === command.id),
            'Estimate not found.',
          )
        : undefined;
      if (
        q &&
        command.baseVersion !== undefined &&
        command.baseVersion !== q.versions.at(-1)?.number
      )
        throw new WorkspaceError(
          409,
          'This estimate has a newer revision. Reopen the latest revision.',
        );
      if (q?.format === 'structured')
        reject('Open structured estimate authoring.');
      if (q?.bookingId) reject('An accepted estimate is locked.');
      if (
        crewTotal(q?.versions.at(-1)?.events ?? []) &&
        command.version.events.some((e) => !e.crewRequirements)
      )
        reject(
          'Refresh the estimate to review crew requirements before saving a revision.',
        );
      const lead = command.leadId
        ? existing(
            next.leads.find((l) => l.id === command.leadId),
            'Enquiry not found.',
          )
        : undefined;
      if (lead?.estimateId && lead.estimateId !== q?.id)
        reject('This enquiry already has an estimate.');
      if (lead && command.clientId && lead.clientId !== command.clientId)
        reject('Use the client linked to this enquiry.');
      const clientId =
        q?.clientId ?? lead?.clientId ?? command.clientId ?? uid();
      const c: Client = { id: clientId, ...command.client };
      const phone = phoneKey(c.phone);
      if (
        !q &&
        !lead &&
        !command.clientId &&
        phone &&
        next.clients.some((other) => phoneKey(other.phone) === phone)
      )
        reject(
          'This mobile number belongs to an existing client. Select that client.',
        );
      if (
        (command.version.chargeableExtras ?? []).reduce(
          (total, row) => total + toPaise(row.value),
          0,
        ) > toPaise(command.version.extras)
      )
        reject('Chargeable services exceed the saved extras total.');
      if (q || lead || command.clientId) clientFor(next, clientId);
      next.clients = [...next.clients.filter((x) => x.id !== clientId), c];
      const selections =
        command.version.deliverableSelections?.map(quotationSelection);
      const v = {
        ...command.version,
        ...(selections && { deliverableSelections: selections }),
        deliverables: selections
          ? deliverableSummaries(selections)
          : command.version.deliverables.map(legacyQuotationLine),
        number: (q?.versions.at(-1)?.number ?? 0) + 1,
        date: today(),
        events: command.version.events.map((e) => ({
          ...e,
          id: uid(),
          clientId,
          crew: [],
        })),
      };
      v.events.forEach((event) => timingCheck(event));
      if (quoteTotal(v) < 0)
        reject('Discount cannot exceed the price and extras.');
      if (q && !v.change) reject('Explain what changed in this revision.');
      const quote = q ?? {
        id: uid(),
        clientId,
        versions: [],
      };
      quote.versions.push(v);
      if (!q) next.quotes.push(quote);
      if (lead) lead.estimateId = quote.id;
      return { id: quote.id };
    }
    case 'quote.accept': {
      const quote = existing(
        next.quotes.find((q) => q.id === command.id),
        'Estimate not found.',
      );
      if (quote.format === 'structured')
        reject(
          'Structured booking conversion will require the agreed payment schedule integration.',
        );
      if (quote.bookingId) {
        if (quote.accepted !== command.version)
          reject('A different version has already been accepted.');
        return { id: quote.bookingId };
      }
      const version = existing(
        quote.versions.find((item) => item.number === command.version),
        'Choose a valid estimate version to accept.',
      );
      const issued = next.documents.find(
        (doc) =>
          doc.kind === 'Estimate / Quotation' &&
          doc.estimateId === quote.id &&
          doc.note.startsWith(`Version ${version.number} · `),
      );
      if (!issued)
        reject(
          'Issue this estimate version before recording client acceptance.',
        );
      if (!command.clientAccepted)
        reject('Confirm the client accepted this issued version.');
      if (!issued.paymentSchedule)
        reject(
          'This issued revision has no saved payment schedule. Issue a new revision and confirm the client accepted it.',
        );
      if (command.recordOnly) {
        quote.accepted = version.number;
        return { id: quote.id };
      }
      if (
        (issued.separateBookingConfirmation || quote.accepted !== undefined) &&
        quote.accepted !== version.number
      )
        reject('Record client acceptance for this revision first.');
      issued.events.forEach(timingCheck);
      const accepted = acceptQuote(
        next,
        quote,
        version.number,
        issued,
        issued.paymentSchedule,
        version.deliverableSelections,
      );
      Object.assign(next, accepted.next);
      return { id: accepted.booking.id };
    }
    case 'quote.issue': {
      const quote = existing(
        next.quotes.find((q) => q.id === command.id),
        'Estimate not found.',
      );
      if (quote.format === 'structured')
        reject('Structured estimates are available as staff previews only.');
      const v = existing(
        quote.versions.find((v) => v.number === command.version),
        'Estimate version not found.',
      );
      const prefix = `Version ${v.number} · `;
      const snapshot = next.documents.find(
        (d) =>
          d.kind === 'Estimate / Quotation' &&
          d.estimateId === quote.id &&
          d.note.startsWith(prefix),
      );
      if (snapshot) return { id: snapshot.id };
      v.events.forEach(timingCheck);
      const total = quoteTotal(v);
      const terms = v.paymentTerms ?? [];
      if (total > 0 && !terms.length)
        reject('Add payment milestones to a new revision before issuing.');
      unique(
        terms.map((term) => term.id),
        'payment milestones',
      );
      if (
        terms.some(
          (term) =>
            !term.paymentTrigger ||
            (term.mode === 'remaining' ? term.value !== 0 : !term.value),
        )
      )
        reject(
          'Choose a trigger and a positive value for each payment milestone.',
        );
      if (
        terms.length &&
        terms.every((term) => term.mode === 'percentage') &&
        terms.reduce((sum, term) => sum + term.value, 0) !== 10000
      )
        reject('Percentage payment milestones must total 100%.');
      const amounts = calculateMilestones(toPaise(total), terms);
      const paymentSchedule = terms.map((term, index) => ({
        id: term.id,
        label: term.name,
        paymentTrigger: term.paymentTrigger,
        amount: amounts[index].amountPaise / 100,
        ...(term.mode === 'percentage' && { percentage: term.value / 100 }),
      }));
      const validityDays = next.settings.quotationValidityDays;
      const validUntil = validityDays
        ? (() => {
            const date = new Date(v.date + 'T00:00:00Z');
            date.setUTCDate(date.getUTCDate() + validityDays);
            return date.toISOString().slice(0, 10);
          })()
        : undefined;
      quote.number ||=
        next.documents.find(
          (doc) =>
            doc.kind === 'Estimate / Quotation' &&
            doc.estimateId === quote.id &&
            doc.number,
        )?.number || nextDocumentNumber(next, 'Estimate / Quotation');
      const doc = issue(
        next,
        {
          kind: 'Estimate / Quotation',
          client: clientFor(next, quote.clientId),
          date: v.date,
          events: v.events,
          ...(crewTotal(v.events) > 0 && { crewLayout: 1 as const }),
          deliverables: v.deliverables,
          total,
          paymentSchedule,
          ...(command.separateBookingConfirmation && {
            separateBookingConfirmation: true as const,
          }),
          received: 0,
          ...(validUntil && { validUntil }),
          rows: [
            { label: 'Package', value: v.price },
            ...(v.chargeableExtras ?? []),
            {
              label: 'Extras',
              value:
                (toPaise(v.extras) -
                  (v.chargeableExtras ?? []).reduce(
                    (sum, row) => sum + toPaise(row.value),
                    0,
                  )) /
                100,
            },
            ...(v.discount > 0
              ? [{ label: 'Discount', value: -v.discount }]
              : []),
          ],
          note: prefix + v.terms,
          terms: v.terms,
          estimateId: quote.id,
        },
        quote.number,
      );
      next.documents.push(doc);
      return { id: doc.id };
    }
  }
}
