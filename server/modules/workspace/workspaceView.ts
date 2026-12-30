import { emptySettings, type StudioData } from './workspaceModel.js';
import { type Actor } from './workspaceCommands.js';

export function viewFor(data: StudioData, actor: Actor): StudioData {
  if (actor.role === 'owner' || actor.role === 'manager') {
    const {
      clients,
      leads,
      quotes,
      bookings,
      shoots,
      payments,
      expenses,
      documents,
      settings,
      finance,
      documentSequences,
    } = data;
    return {
      clients,
      leads,
      quotes,
      bookings,
      shoots,
      payments,
      expenses,
      documents,
      settings,
      finance,
      documentSequences,
    };
  }
  if (actor.role === 'portfolio-editor') return blankWorkspace();
  const name = data.settings.team.find(
    (member) => member.id === actor.memberId && member.role === 'Editor',
  )?.name;
  return {
    ...blankWorkspace(),
    bookings: data.bookings
      .filter(
        (b) =>
          b.status === 'Confirmed' &&
          name &&
          b.deliverables.some((item) => item.owner === name),
      )
      .map((b) => ({
        id: b.id,
        status: b.status,
        deliverables: b.deliverables.filter((item) => item.owner === name),
        clientId: '',
        estimateId: '',
        version: 0,
        total: 0,
        events: [],
        milestones: [],
        activity: [],
        orderId: '',
        date: '',
      })),
  };
}

export function blankWorkspace(): StudioData {
  return {
    clients: [],
    leads: [],
    quotes: [],
    bookings: [],
    shoots: [],
    payments: [],
    expenses: [],
    documents: [],
    settings: structuredClone(emptySettings),
  };
}
