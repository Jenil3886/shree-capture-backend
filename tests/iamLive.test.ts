import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './crewFixture.js';
import {
  decisionsFor,
  synchronize,
  type PersonalAccess,
} from '../server/modules/auth/personalAccess.js';

test('Shared access remembers denials across removal, restoration and scope changes', () => {
  const input: PersonalAccess = {
    templates: [],
    base: {
      name: 'Desk',
      grants: {
        clients: { scope: 'all', export: false, contact: true, create: true },
      },
    },
    overrides: { clients: { scope: 'all', export: true, contact: true } },
  };
  input.decisions = decisionsFor(input);
  const removed = synchronize(input, { name: 'Desk', grants: {} });
  assert.equal(removed.grants.clients.scope, 'none');
  const narrowed = synchronize(removed.personal, {
    name: 'Desk',
    grants: { clients: { scope: 'assigned', export: false } },
  });
  assert.equal(narrowed.grants.clients.export, false);
  const restored = synchronize(narrowed.personal, input.base!);
  assert.ok(
    !restored.grants.clients.create &&
      restored.grants.clients.export &&
      restored.grants.clients.contact,
  );
  const blocked: PersonalAccess = {
    ...input,
    overrides: { clients: { scope: 'none', export: false } },
  };
  blocked.decisions = decisionsFor(blocked);
  assert.equal(synchronize(blocked, input.base!).grants.clients.scope, 'none');
});

test(
  'Unlinked administrators cannot review or pay a matching or previously linked identity',
  { skip: !process.env.IAM_TEST_MONGODB_URI },
  async (t) => {
    const { c, call, members } = await fixture(t);
    for (const [i, role] of ['owner', 'manager'].entries()) {
      const member = members[i].id;
      const id = randomUUID();
      const email = role + '@example.test';
      await c.teamMembers.insertOne({
        _id: member,
        name: role,
        type: 'Internal',
        phone: '',
        email: email.toUpperCase(),
        studioRole: role,
        joined: '',
        roles: [],
        skills: [],
        notes: '',
        unavailable: [],
        active: true,
        revision: 1,
      });
      await c.workAssignments.insertOne({
        _id: id,
        scope: { kind: 'shoot', projectId: randomUUID() },
        memberId: member,
        project: 'Archive',
        role: 'Photography',
        status: 'Submitted',
        revision: 1,
        leadMinutes: 0,
        responsibilities: '',
        notes: '',
        history: [],
        intervals: [],
      });
      for (const state of ['email', 'linked', 'unlinked']) {
        if (state === 'linked') {
          await c.teamMembers.updateOne(
            { _id: member },
            { $set: { email: '' } },
          );
          await c.users.updateOne(
            { _id: email },
            { $set: { memberId: member } },
          );
        }
        if (state === 'unlinked')
          await c.users.updateOne(
            { _id: email },
            {
              $unset: { memberId: '' },
              $addToSet: { previousMemberIds: member },
            },
          );
        const approval = await call(
          'assignments',
          {
            requestId: randomUUID(),
            operation: {
              type: 'advance',
              id,
              revision: 1,
              status: 'Completed',
            },
          },
          role,
        );
        assert.equal(
          approval.status,
          403,
          role + ' ' + state + ' ' + (await approval.text()),
        );
        const pay = await call(
          'team-payments',
          {
            requestId: randomUUID(),
            member,
            version: 'test',
            operation: { type: 'approve', assignment: id },
          },
          role,
        );
        assert.equal(
          pay.status,
          403,
          role + ' ' + state + ' ' + (await pay.text()),
        );
        assert.equal(
          (await c.users.findOne({ _id: email }))?.memberId,
          state === 'linked' ? member : undefined,
        );
      }
    }
    assert.equal(await c.teamLedger.countDocuments(), 0);
  },
);

test(
  'Legacy snapshots stay independent even when their original role changes',
  { skip: !process.env.IAM_TEST_MONGODB_URI },
  async (t) => {
    const { c } = await fixture(t);
    const { roleImpact } = await import('../server/modules/iam/roleImpact.js');
    const baseId = randomUUID(),
      snapshotId = randomUUID();
    const role = {
      _id: baseId,
      kind: 'role' as const,
      revision: 1,
      archived: false,
      name: 'Desk',
      description: '',
      grants: { clients: { scope: 'all' as const, export: false } },
    };
    const snapshot = {
      ...role,
      _id: snapshotId,
      personal: {
        baseId,
        revision: 1,
        base: { name: role.name, grants: role.grants },
        templates: [],
        overrides: {},
      },
    };
    await c.accessRoles.insertMany([role, snapshot]);
    await c.users.updateOne(
      { _id: 'editor@example.test' },
      { $set: { role: 'custom', accessRoleId: snapshotId } },
    );
    const impact = await roleImpact(
      c,
      baseId,
      {
        name: 'Desk',
        grants: { ...role.grants, expenses: { scope: 'all', export: true } },
      },
      1,
    );
    assert.deepEqual(impact.updates, []);
    assert.deepEqual(impact.review.people, []);
    assert.deepEqual(
      await c.accessRoles.findOne({ _id: snapshotId }),
      snapshot,
    );
  },
);
