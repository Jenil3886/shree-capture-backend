import { issue } from '../server/modules/workspace/workspaceActions.js';

import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudioCollections } from '../server/database/database.js';
import {
  defaultBusinessContact,
  publicBusinessContact,
} from '../server/modules/enquiries/businessContact.js';
import { businessProfileSchema } from '../server/modules/settings/businessProfile.js';
import { blankWorkspace } from '../server/modules/workspace/workspaceCommands.js';

function records(settings: unknown) {
  return {
    findOne: async () => ({ data: { settings } }),
  } as unknown as StudioCollections['workspaceData'];
}

test('centralized public projection excludes withheld and private fields', async () => {
  const fixture = blankWorkspace().settings;
  const payload = await publicBusinessContact(
    records({
      ...fixture,
      name: 'Fixture Photography',
      email: 'private@example.test',
      address: 'Private address',
      businessProfile: {
        legalName: 'Private issuer',
        instagram: 'https://instagram.com/fixture',
        youtube: 'https://youtube.com/@fixture',
        disclosure: { instagram: true, youtube: false },
      },
      businessContact: {
        ...defaultBusinessContact,
        calling: '919000000021',
        email: 'public@example.test',
        disclosure: { whatsapp: false, calling: false },
        backup: {
          calling: '919000000022',
          approved: true,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
      },
    }),
  );
  assert.deepEqual(payload, {
    version: 2,
    name: 'Fixture Photography',
    email: 'public@example.test',
    socials: { instagram: 'https://instagram.com/fixture' },
    backup: { expiresAt: payload.backup?.expiresAt },
  });
  assert.doesNotMatch(
    JSON.stringify(payload),
    /private|Private|template|91900000002/,
  );
});

test('expired, retired and invalid contacts do not resurrect backup links', async () => {
  for (const backup of [
    {
      calling: '919000000022',
      approved: true,
      expiresAt: new Date(0).toISOString(),
    },
    {
      calling: '919000000022',
      approved: false,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
  ]) {
    const payload = await publicBusinessContact(
      records({
        businessContact: {
          ...defaultBusinessContact,
          backup,
          useCallingForWhatsApp: true,
        },
      }),
    );
    assert.equal(payload.backup, undefined);
    assert.equal(payload.whatsapp, payload.calling);
  }
  const invalid = await publicBusinessContact(
    records({ businessContact: { calling: 'invalid' } }),
  );
  assert.equal(invalid.calling, undefined);
  assert.equal(invalid.email, undefined);
});

test('business profile rejects unapproved link hosts and arbitrary asset paths', () => {
  assert.equal(
    businessProfileSchema.safeParse({
      instagram: 'https://instagram.com.evil.test/p',
    }).success,
    false,
  );
  assert.equal(
    businessProfileSchema.safeParse({ branding: { logo: '/brand/file.svg' } })
      .success,
    false,
  );
  assert.equal(
    businessProfileSchema.safeParse({
      instagram: '',
      disclosure: { instagram: false },
    }).success,
    true,
  );
});

test('new issuer snapshots use the selected contact without rewriting existing documents', () => {
  const data = blankWorkspace();
  const draft = {
    kind: 'Payment Receipt' as const,
    client: {
      id: 'fixture',
      name: 'Fixture',
      couple: '',
      phone: '',
      address: '',
    },
    date: '2027-01-01',
    events: [],
    deliverables: [],
    total: 100,
    received: 100,
    note: '',
    terms: '',
    rows: [],
  };
  const old = issue(data, draft, 'RCP-001');
  const original = structuredClone(old);
  data.documents.push(old);
  data.settings.name = 'New issuer';
  data.settings.businessProfile = {
    useBusinessContactOnDocuments: true,
    branding: { documentLogo: '/brand/shree-capture-dark.png' },
  };
  data.settings.businessContact = {
    ...defaultBusinessContact,
    calling: '919000000022',
    email: 'fixture@example.test',
  };
  const next = issue(data, draft, 'RCP-002');
  assert.equal(next.studio.name, 'New issuer');
  assert.equal(next.studio.contacts, '+919000000022');
  assert.equal(next.studio.email, 'fixture@example.test');
  assert.equal(next.brand?.logo, '/brand/shree-capture-dark.png');
  assert.equal(next.studio.businessContact, undefined);
  assert.equal(next.total, old.total);
  assert.deepEqual(data.documents[0], original);
});
