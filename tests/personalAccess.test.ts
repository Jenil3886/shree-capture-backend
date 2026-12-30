import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolvePersonal,
  personalSelection,
} from '../server/modules/auth/personalAccess.js';
import { templateRole } from '../server/modules/iam/iamTemplates.js';
import { permissionSchema } from '../server/modules/iam/iamRecords.js';

test('Management alone never adds personal performance and composing roles preserves action scope', () => {
  const original = templateRole('co-owner')!.grants;
  const templates = ['co-owner', 'cinematographer', 'video-editor'];
  const { grants } = resolvePersonal({ templates, overrides: {} });
  assert.deepEqual(
    grants,
    resolvePersonal({ templates: templates.toReversed(), overrides: {} })
      .grants,
  );
  for (const key of ['assignments', 'delivery']) {
    assert.ok(grants[key].allocate && grants[key].approve && grants[key].edit);
    assert.ok(
      !original[key].edit && !templateRole('co-owner')!.grants[key].edit,
    );
    assert.equal(
      permissionSchema.safeParse({
        [key]: { scope: 'all', edit: true, export: false },
      }).success,
      false,
    );
  }
  assert.ok(!grants.payments.refund);
});
test('Individual restrictions supersede overlapping grants, without editing other users', () => {
  const templates = ['co-owner', 'photographer', 'freelancer'];
  const { grants } = resolvePersonal({
    templates,
    overrides: {
      assignments: { scope: 'own', edit: false, export: false },
      delivery: { scope: 'none', export: false },
    },
  });
  assert.ok(!grants.assignments.approve && !grants.assignments.edit);
  assert.equal(grants.delivery.scope, 'none');
  assert.ok(templateRole('photographer')!.grants.assignments.edit);
  assert.ok(templateRole('co-owner')!.grants.delivery.approve);
});
test('Protected permissions and invalid dependencies are rejected', () => {
  for (const templates of [['owner'], ['studio-manager', 'studio-manager'], []])
    assert.throws(() => resolvePersonal({ templates, overrides: {} }));
  for (const key of ['team', 'backup', 'security', 'payments']) {
    assert.equal(
      personalSelection.safeParse({
        templates: ['accountant'],
        overrides: { [key]: { scope: 'all', refund: true, export: false } },
      }).success,
      false,
    );
  }
});
