import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  businessContactSchema,
  defaultBusinessContact,
} from '../server/modules/enquiries/businessContact.js';
import {
  applyCommand,
  blankWorkspace,
  commandSchema,
} from '../server/modules/workspace/workspaceCommands.js';

test('public contacts validate, require Owner and survive legacy saves', () => {
  const data = blankWorkspace();
  const businessContact = {
    ...defaultBusinessContact,
    whatsapp: '+91 63511 95084',
  };
  const input = {
    type: 'settings.save',
    settings: { ...data.settings, businessContact },
  };
  for (const invalid of [
    { email: 'x' },
    { calling: '123' },
    { whatsapp: 'javascript:alert(1)' },
    { template: '{password}' },
    { template: ' ' },
    { credentials: 'secret' },
  ]) {
    assert.equal(
      businessContactSchema.safeParse({ ...businessContact, ...invalid })
        .success,
      false,
    );
    assert.equal(
      commandSchema.safeParse({
        ...input,
        settings: {
          ...input.settings,
          businessContact: { ...businessContact, ...invalid },
        },
      }).success,
      false,
    );
  }
  const command = commandSchema.parse(input);
  assert.throws(
    () => applyCommand(data, command, { role: 'manager' }),
    /Owner/,
  );
  const saved = applyCommand(data, command, { role: 'owner' }).data;
  assert.deepEqual(saved.settings.businessContact, defaultBusinessContact);
  const legacy = applyCommand(
    saved,
    { type: 'settings.save', settings: data.settings },
    { role: 'owner' },
  );
  assert.deepEqual(
    legacy.data.settings.businessContact,
    defaultBusinessContact,
  );
});

const uri = process.env.IAM_TEST_MONGODB_URI;
test(
  'contact updates are audited once and the public projection omits workspace details',
  { skip: !uri },
  async (t) => {
    const { MongoClient } = await import('mongodb');
    const { studioCollections } =
      await import('../server/database/database.js');
    const { commitWorkspaceCommand } =
      await import('../server/modules/workspace/workspaceCommit.js');
    const { publicBusinessContact } =
      await import('../server/modules/enquiries/businessContact.js');
    const client = await MongoClient.connect(uri!);
    const db = client.db(
      'business_contact_test_' + crypto.randomUUID().replaceAll('-', ''),
    );
    t.after(async () => {
      try {
        await db.dropDatabase();
      } finally {
        await client.close();
      }
    });
    const collections = studioCollections(db);
    const records = collections.workspaceData;
    const requestId = crypto.randomUUID();
    const actor = { role: 'owner' as const, email: 'owner@example.test' };
    const contact = {
      ...defaultBusinessContact,
      calling: '919000000022',
      email: 'studio@example.test',
      followUp: false,
    };
    const body = {
      revision: 0,
      requestId,
      command: commandSchema.parse({
        type: 'settings.save',
        settings: {
          ...blankWorkspace().settings,
          terms: 'private',
          businessContact: contact,
        },
      }),
    };
    const commit = () =>
      commitWorkspaceCommand({ client, collections }, records, body, actor);
    await commit();
    await commit();
    assert.deepEqual(await publicBusinessContact(records), {
      calling: contact.calling,
      email: contact.email,
      whatsapp: contact.whatsapp,
    });
    const rows = await collections.workspaceAudit
      .find({ operationId: requestId })
      .toArray();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'settings.businessContact.updated');
    assert.equal(rows[0].actor, actor.email);
    assert.doesNotMatch(
      JSON.stringify(rows),
      /studio@example|private|919000000022/,
    );
  },
);
