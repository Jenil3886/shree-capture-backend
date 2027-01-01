import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRoute, planRoutes } from '../server/modules/website/seoRoutes.js';
import type { ReleaseEntry } from '../server/modules/website/storage.js';

const row = (slug: string, contentId = 'service') =>
  ({
    kind: 'service',
    path: '/services/' + slug,
    contentId,
    body: { layoutVersion: 1 },
  }) as ReleaseEntry;
test('SEO history resolves to a single live target or permanent retirement', () => {
  const a = row('first'),
    b = row('second'),
    c = row('third');
  const history = planRoutes([], [a], [b], false);
  const latest = planRoutes(history, [b], [c], false);
  assert.deepEqual(
    latest.map((h) => h.to),
    [c.path, c.path],
  );
  assert.throws(() => planRoutes(latest, [c], [a], false));
  assert.throws(() => planRoutes(latest, [c], [row('second', 'other')], false));
  const gone = planRoutes(latest, [c], [], false);
  assert.equal(gone.length, 3);
  assert.ok(gone.every((h) => h.to === null));
  assert.throws(() => planRoutes(gone, [], [row('new')], true));
});
test('SEO rejects reserved, fixed, duplicated and unsafe rollback paths', () => {
  assert.throws(() => checkRoute('story', 'studio'));
  assert.throws(() => planRoutes([], [row('wedding-photography')], [], false));
  assert.throws(() =>
    planRoutes([], [], [row('same'), row('same', 'other')], false),
  );
  assert.throws(() => planRoutes([], [row('live')], [row('past')], true));
});
