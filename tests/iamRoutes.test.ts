import assert from 'node:assert/strict';
import test from 'node:test';
import { isDelegatedWorkspaceRoute } from '../server/modules/iam/iamRoutes.js';

test('delegated routing admits native handlers by method and defaults to denial', () => {
  const id = '68bf2abc-4e6c-49a2-901f-c77cfc8b7a60';
  for (const [method, path] of [
    ['GET', '/OPERATIONS/delivery/'],
    ['GET', '/quotations/' + id + '/1/pdf'],
    ['GET', '/structured-estimates/versions/' + id + '/2'],
    ['GET', '/documents/' + id],
    ['GET', '/team-payments/' + id],
    ['GET', '/assignments/project/' + id],
    ['POST', '/billing'],
    ['POST', '/quotations/operations'],
    ['PUT', '/members/' + id],
  ])
    assert.equal(
      isDelegatedWorkspaceRoute(method, path),
      true,
      method + ' ' + path,
    );

  for (const [method, path] of [
    ['GET', '/records'],
    ['GET', '/operations/inventory'],
    ['GET', '/system-health'],
    ['GET', '/backups'],
    ['GET', '/quotations/settings'],
    ['POST', '/quotations/offline'],
    ['POST', '/quotations/action'],
    ['GET', '/structured-estimates/defaults/rate-card'],
    ['POST', '/structured-estimates/defaults'],
    ['PUT', '/members/catalogue'],
    ['POST', '/members/' + id + '/access'],
    ['PATCH', '/team/members/name/role'],
    ['DELETE', '/documents/' + id],
  ])
    assert.equal(
      isDelegatedWorkspaceRoute(method, path),
      false,
      method + ' ' + path,
    );
});
