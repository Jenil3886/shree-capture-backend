import { applyEstimateCommand } from './workspaceEstimateCommands.js';
import {
  documentPrefix,
  documentSeries,
} from '../documents/documentNumbers.js';
import { issue, recordPayment } from './workspaceActions.js';
import {
  allShoots,
  dateLabel,
  expensesPaid,
  today,
  toPaise,
  uid,
  type StudioData,
} from './workspaceModel.js';
import { WorkspaceError } from './workspaceError.js';
import { type WorkspaceCommand, stages } from './workspaceCommandSchema.js';
import {
  clientFor,
  phoneKey,
  reject,
  existing,
  timingCheck,
  bookingFor,
  editBooking,
  checkCrew,
  issueBill,
} from './workspaceCommandChecks.js';

export type Actor =
  | { role: 'owner' }
  | { role: 'manager' }
  | { role: 'portfolio-editor' }
  | { role: 'editor'; memberId: string };

export type CommandResult = { id?: string; clientId?: string };

export const delegatedLegacyCommands = [
  'client.updateContact',
  'quote.save',
  'quote.issue',
  'quote.accept',
  'booking.change',
  'booking.complete',
  'expense.create',
  'expense.pay',
  'shoot.create',
  'shoot.reschedule',
  'shoot.crew',
] as const;

export function isDelegatedLegacyCommand(type: unknown) {
  return delegatedLegacyCommands.some((operation) => operation === type);
}

export function applyCommand(
  data: StudioData,
  command: WorkspaceCommand,
  actor: Actor | { role: 'custom' },
): { data: StudioData; result: CommandResult } {
  if (
    actor.role === 'custom' &&
    !['client.create', 'lead.create', 'lead.followup'].includes(command.type) &&
    !isDelegatedLegacyCommand(command.type)
  )
    throw new WorkspaceError(403, 'This action requires additional access.');
  if (
    actor.role !== 'owner' &&
    command.type === 'payment.record' &&
    command.kind !== 'Payment'
  )
    throw new WorkspaceError(
      403,
      'Owner approval required for financial reversals.',
    );
  const next = structuredClone(data);
  if (actor.role === 'editor' && command.type !== 'delivery.update')
    throw new WorkspaceError(
      403,
      'Editors can only update their assigned deliveries.',
    );
  if (actor.role === 'portfolio-editor')
    throw new WorkspaceError(
      403,
      'Portfolio Editor accounts cannot access Studio records.',
    );
  if (actor.role !== 'owner' && command.type === 'settings.save')
    throw new WorkspaceError(
      403,
      'Studio settings and team access require Owner permission.',
    );
  function apply(): CommandResult {
    switch (command.type) {
      case 'client.create': {
        const record = { id: uid(), ...command.client };
        next.clients.push(record);
        return { id: record.id };
      }
      case 'client.updateContact': {
        const record = clientFor(next, command.id);
        const phone = phoneKey(command.contact.phone);
        if (
          phone &&
          phone !== phoneKey(record.phone) &&
          next.clients.some(
            (other) =>
              other.id !== record.id && phoneKey(other.phone) === phone,
          )
        )
          reject('This mobile number belongs to an existing client.');
        Object.assign(record, command.contact);
        return { id: record.id };
      }
      case 'lead.create': {
        let clientId = command.clientId;
        if (clientId) clientFor(next, clientId);
        else {
          if (!command.client) reject('Choose or enter a client.');
          const record = { id: uid(), ...command.client };
          next.clients.push(record);
          clientId = record.id;
        }
        const record = {
          id: uid(),
          clientId,
          source: command.source,
          request: command.request,
          city: command.city,
          followup: command.followup,
        };
        next.leads.push(record);
        return { id: record.id, clientId };
      }
      case 'lead.followup': {
        const lead = existing(
          next.leads.find((l) => l.id === command.id),
          'Enquiry not found.',
        );
        lead.followup = command.followup;
        lead.followupNote = command.note;
        return { id: lead.id };
      }
      case 'quote.save':
      case 'quote.accept':
      case 'quote.issue':
        return applyEstimateCommand(next, command);
      case 'booking.change': {
        const booking = bookingFor(next, command.id);
        editBooking(booking);
        if (booking.acceptedOn)
          reject(
            'Use accepted booking operations. Scope changes require an amendment.',
          );
        const change = command.change;
        if (change.kind === 'cancel') booking.status = 'Cancelled';
        else {
          const event = existing(
            booking.events.find((e) => e.id === change.eventId),
            'Booking event not found.',
          );
          if (change.kind === 'schedule') {
            const updated = {
              ...event,
              date: change.date,
              start: change.start,
              end: change.end,
              endDate: change.endDate || undefined,
              venue: change.venue,
            };
            timingCheck(updated);
            checkCrew(next, updated);
            Object.assign(event, updated);
          } else event.coverage = [...new Set(change.coverage)];
        }
        booking.activity.push(
          `${{ schedule: 'Reschedule', coverage: 'Revise coverage', cancel: 'Cancel booking' }[change.kind]} · ${command.reason} · ${dateLabel(today())}`,
        );
        return { id: booking.id };
      }
      case 'booking.complete': {
        const b = bookingFor(next, command.id);
        editBooking(b);
        if (
          !b.deliverables.length ||
          b.deliverables.some((d) => d.stage !== 'Delivered')
        )
          reject(
            'Mark all deliverables delivered before completing this booking.',
          );
        b.status = 'Completed';
        b.completedOn = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
        }).format(new Date());
        b.activity.push('Booking completed');
        return { id: b.id };
      }
      case 'shoot.create': {
        clientFor(next, command.clientId);
        const shoot = {
          ...command.event,
          clientId: command.clientId,
          id: uid(),
          crew: [],
        };
        timingCheck(shoot);
        next.shoots.push(shoot);
        return { id: shoot.id };
      }
      case 'shoot.reschedule': {
        const shoot = existing(
          next.shoots.find((s) => s.id === command.id),
          'Shoot not found.',
        );
        const updated = { ...shoot, ...command.schedule };
        timingCheck(updated);
        checkCrew(next, updated);
        Object.assign(shoot, updated);
        return { id: shoot.id };
      }
      case 'shoot.crew': {
        if (
          next.bookings.some(
            (b) => b.acceptedOn && b.events.some((e) => e.id === command.id),
          )
        )
          reject('Use event work assignments.');
        const shoot = existing(
          allShoots(next).find((s) => s.id === command.id),
          'Shoot not found.',
        );
        if (
          command.crew.some(
            (name) =>
              !next.settings.team.some(
                (t) =>
                  t.name === name && (!t.inactive || shoot.crew.includes(name)),
              ),
          )
        )
          reject('Choose active crew from Team Members.');
        const crew = [...new Set(command.crew)];
        checkCrew(next, { ...shoot, crew });
        shoot.crew = crew;
        next.bookings
          .find((b) => b.events.some((e) => e.id === shoot.id))
          ?.activity.push('Crew updated · ' + shoot.name);
        return { id: shoot.id };
      }
      case 'delivery.update': {
        const b = bookingFor(next, command.bookingId);
        if (b.acceptedOn) reject('Use Editing & Delivery.');
        editBooking(b);
        const item = existing(
          b.deliverables.find((d) => d.id === command.id),
          'Delivery item not found.',
        );
        if (actor.role === 'editor') {
          const member = next.settings.team.find(
            (m) => m.id === actor.memberId && m.role === 'Editor',
          );
          if (
            !member ||
            item.owner !== member.name ||
            command.owner !== item.owner ||
            command.due !== item.due ||
            ['Approved', 'Printing', 'Delivered'].includes(command.stage) ||
            ['Approved', 'Printing', 'Delivered'].includes(item.stage)
          )
            throw new WorkspaceError(
              403,
              'Editors may submit selections and designs for their own assignments. The Owner confirms approval, printing and delivery.',
            );
        }
        if (
          command.owner &&
          !next.settings.team.some(
            (t) =>
              t.name === command.owner &&
              (!t.inactive || item.owner === command.owner),
          )
        )
          reject('Choose an owner from the Studio team.');
        const step = stages.indexOf(command.stage) - stages.indexOf(item.stage);
        if (step < 0 || step > 1)
          reject('Advance through delivery stages one at a time.');
        if (command.stage !== 'In editing' && command.selected < 1)
          reject('Record at least one selection.');
        Object.assign(item, {
          owner: command.owner,
          due: command.due,
          selected: command.selected,
          stage: command.stage,
        });
        b.activity.push(item.name + ' · ' + item.stage);
        return { id: item.id };
      }
      case 'payment.record': {
        const b = bookingFor(next, command.bookingId);
        if (b.acceptedOn) reject('Use Billing to record structured payments.');
        if (
          (command.kind === 'Refund' && command.amount >= 0) ||
          (command.kind === 'Payment' && command.amount <= 0) ||
          (command.kind !== 'Payment' && !command.note)
        )
          reject(
            'Enter a valid amount and a reason for a correction or refund.',
          );
        const tx = recordPayment(next, b, {
          milestoneId: command.milestoneId,
          amount: command.amount,
          date: command.date,
          mode: command.mode,
          note: command.note,
          kind: command.kind,
        });
        if (!tx)
          reject(
            'Amount must be within the milestone’s remaining or previously received amount.',
          );
        Object.assign(next, tx.next);
        return { id: tx.receipt.id };
      }
      case 'expense.create': {
        if (command.jobId && command.bookingId)
          reject('Select one expense project.');
        if (command.bookingId) bookingFor(next, command.bookingId);
        const expense = {
          ...(command.jobId && { jobId: command.jobId }),
          id: uid(),
          bookingId: command.bookingId,
          vendor: command.vendor,
          ...(command.reference && { reference: command.reference }),
          category: command.category,
          total: command.total,
          transactions: [],
          date: command.date,
        };
        next.expenses.push(expense);
        return { id: expense.id };
      }
      case 'expense.pay': {
        const expense = existing(
          next.expenses.find((e) => e.id === command.id),
          'Expense not found.',
        );
        if (
          Math.round((expensesPaid(expense) + command.amount) * 100) >
          Math.round(expense.total * 100)
        )
          reject('Amount exceeds the vendor balance.');
        const voucher = issue(next, {
          kind: 'Expense Voucher',
          client: {
            id: expense.id,
            name: expense.vendor,
            phone: '',
            address: '',
            couple: '',
          },
          bookingId: expense.bookingId || undefined,
          jobId: expense.jobId,
          date: command.date,
          total: expense.total,
          received:
            (toPaise(expensesPaid(expense)) + toPaise(command.amount)) / 100,
          events: [],
          deliverables: [],
          rows: [
            {
              label: expense.category,
              value: command.amount,
              date: command.date,
            },
          ],
          note: expense.reference || '',
        });
        expense.transactions.push({
          date: command.date,
          amount: command.amount,
          voucherId: voucher.id,
        });
        next.documents.push(voucher);
        return { id: expense.id };
      }
      case 'bill.issue':
        return issueBill(next, bookingFor(next, command.id));
      case 'settings.save': {
        const series = ['estimate', 'booking', 'receipt', 'invoice'] as const;
        const prefixes = series.map((key) =>
          documentPrefix(key, command.settings).toUpperCase(),
        );
        if (
          series.some(
            (key) =>
              documentPrefix(key, command.settings) !==
              documentPrefix(key, next.settings),
          ) &&
          (new Set(prefixes).size !== prefixes.length ||
            prefixes.some((prefix) => !/^[A-Z][A-Z _.-]{0,23}$/.test(prefix)) ||
            Object.entries(documentSeries).some(
              ([key, prefix]) =>
                !series.some((configured) => configured === key) &&
                prefixes.includes(prefix),
            ) ||
            prefixes.includes('TM-'))
        )
          reject(
            'Document prefixes must be distinct and use letters, spaces, dots, underscores or hyphens.',
          );

        for (const list of [command.settings.team, command.settings.packages]) {
          if (
            new Set(list.map((x) => x.id)).size !== list.length ||
            new Set(list.map((x) => x.name.toLowerCase())).size !== list.length
          )
            reject('Use unique names and IDs in team and package lists.');
        }
        const original = next.settings.team;
        for (const member of original) {
          const updated = command.settings.team.find((x) => x.id === member.id);
          if (updated?.name !== member.name) {
            const assigned =
              next.bookings.some((b) =>
                b.deliverables.some((d) => d.owner === member.name),
              ) || allShoots(next).some((s) => s.crew.includes(member.name));
            if (assigned)
              reject(
                'Reassign the crew and deliveries before renaming or removing ' +
                  member.name +
                  '.',
              );
          }
        }
        // Older clients omit contact fields when saving documents or packages.
        next.settings = {
          ...command.settings,
          ...(next.settings.businessProfile && !command.settings.businessProfile
            ? { businessProfile: next.settings.businessProfile }
            : {}),
          ...(next.settings.businessContact && {
            businessContact: {
              ...next.settings.businessContact,
              ...command.settings.businessContact,
            },
          }),
        };
        return {};
      }
    }
  }
  const result = apply();
  return { data: next, result };
}

export {
  commandSchema,
  type WorkspaceCommand,
} from './workspaceCommandSchema.js';

export { WorkspaceError } from './workspaceError.js';

export { viewFor, blankWorkspace } from './workspaceView.js';

export { phoneKey } from './workspaceCommandChecks.js';
