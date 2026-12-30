import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { draft, event, fixture } from './crewFixture.js';
import { sampleDefaults } from './estimateDefaultsFixture.js';

const {
  STUDIO_TEST_ROOT: root,
  STUDIO_TEST_DIST: dist,
  STUDIO_TEST_CHROME: chrome,
  IAM_TEST_MONGODB_URI: mongo,
  IAM_TEMPLATE_ARTIFACTS: artifacts,
} = process.env;

test(
  'Personal responsibilities and independent approval in production Studio',
  {
    skip: !root || !chrome || !mongo,
  },
  async (t) => {
    const mailbox = new Map<string, string>();

    const { c, origin, password } = await fixture(
      t,
      dist || join(root!, 'dist'),
      undefined,
      undefined,
      {
        workspaceAccess: {
          adminEmails: new Set(),
          mail: {
            async send(email, _subject, body) {
              const token = body.match(/#token=([\w-]+)/)?.[1];
              if (token) mailbox.set(email, token);
            },
          },
        },
      },
    );
    await sampleDefaults(c);
    const { chromium } = await import(
      join(root!, 'node_modules/playwright-core/index.mjs')
    );
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());

    async function pageFor(width: number, theme: 'light' | 'dark') {
      const page = await browser.newPage({
        viewport: { width, height: 940 },
        colorScheme: theme,
        hasTouch: true,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(12_000);
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort(),
      );
      await page.addInitScript(
        (theme: string) => localStorage.setItem('studio-appearance', theme),
        theme,
      );
      return page;
    }

    async function screenshot(
      page: Awaited<ReturnType<typeof pageFor>>,
      name: string,
    ) {
      if (artifacts)
        await page.screenshot({
          path: join(artifacts, name + '.png'),
          animations: 'disabled',
        });
    }

    async function signIn(
      page: Awaited<ReturnType<typeof pageFor>>,
      email: string,
      path: string,
    ) {
      await page.goto(origin + path);
      await page.locator('input[name=email]').fill(email);
      await page.locator('input[name=password]').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }

    const api = origin + '/api/workspace/';
    const people = new Map<
      string,
      { id: string; page: Awaited<ReturnType<typeof pageFor>>; email: string }
    >();
    const date = new Date(Date.now() + 35 * 86400_000)
      .toISOString()
      .slice(0, 10);
    async function person(name: string, email: string) {
      const id = randomUUID();
      await c.teamMembers.insertOne({
        _id: id,
        name,
        type: 'Internal',
        phone: '',
        email,
        studioRole: name,
        joined: '',
        roles: ['Video Editor'],
        skills: [],
        notes: '',
        unavailable: [],
        active: true,
        revision: 1,
      });
      await c.workspaceData.updateOne(
        { _id: 'studio' },
        { $push: { 'data.settings.team': { id, name, role: 'Freelancer' } } },
      );
      return id;
    }
    const ownerId = await person('Jenil', 'owner@example.test');
    await c.users.updateOne(
      { _id: 'owner@example.test' },
      { $set: { name: 'Jenil', memberId: ownerId } },
    );
    const owner = await pageFor(1440, 'light');
    await signIn(owner, 'owner@example.test', '/team-members');
    await owner.getByRole('heading', { name: 'Team Members' }).waitFor();
    people.set('Jenil', {
      page: owner,
      id: ownerId,
      email: 'owner@example.test',
    });
    async function confirm() {
      const dialog = owner
        .getByRole('form', { name: 'Review changes' })
        .or(owner.getByRole('dialog', { name: 'Enable Studio access' }));
      await dialog.getByLabel('Current password').fill(password);
      await dialog
        .getByRole('button', { name: 'Confirm', exact: true })
        .click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await t.test(
      'Role plans survive ordinary edits and require separate Owner confirmation for access',
      async () => {
        const email = 'planned@combined.example.test';
        await owner.getByRole('button', { name: 'Add Team Member' }).click();
        const form = owner.getByRole('dialog', {
          name: /Add Team Member|Edit team member|Invite User/,
        });
        await form.locator('input[name=name]').fill('Planned crew');
        await form.locator('input[name=email]').fill(email);
        await owner.getByRole('button', { name: 'Choose roles' }).click();
        for (const name of ['Photographer', 'Video Editor'])
          await form.getByRole('checkbox', { name, exact: true }).check();
        await owner.keyboard.press('Escape');
        assert.equal(
          await form
            .getByRole('checkbox', { name: 'Enable Studio access' })
            .isChecked(),
          false,
        );
        await screenshot(owner, 'create-profile');
        await form.getByRole('button', { name: 'Save member' }).click();
        await owner.getByText('Profile only', { exact: true }).waitFor();
        const id = owner.url().split('/').pop()!;
        assert.equal(await c.users.countDocuments({ memberId: id }), 0);
        assert.equal(
          await c.workspaceInvitations.countDocuments({ memberId: id }),
          0,
        );
        await owner.getByRole('button', { name: 'Edit Profile' }).click();
        assert.equal(
          await form.getByText('Studio Role', { exact: true }).count(),
          0,
        );
        await form.locator('input[name=phone]').fill('1234567890');
        await form.getByRole('button', { name: 'Save changes' }).click();
        await form.waitFor({ state: 'hidden' });
        await owner.reload();
        await owner.getByText('Video Editor', { exact: true }).waitFor();
        await owner.getByText('Manage Roles & Access', { exact: true }).click();
        await owner
          .getByRole('button', { name: 'Remove role Video Editor' })
          .click();
        await owner
          .getByRole('button', { name: 'Save without access' })
          .click();
        await owner.getByText('Assigned Roles', { exact: true }).waitFor();
        await owner.reload();
        await owner.getByText('Manage Roles & Access', { exact: true }).click();
        await owner.getByRole('button', { name: 'Choose roles' }).click();
        assert.ok(
          await owner
            .getByRole('checkbox', { name: 'Photographer', exact: true })
            .isChecked(),
        );
        assert.ok(
          !(await owner
            .getByRole('checkbox', { name: 'Video Editor', exact: true })
            .isChecked()),
        );
        await owner.keyboard.press('Escape');
        assert.ok(!mailbox.has(email));
        await owner.getByRole('button', { name: 'Review Changes' }).click();
        await confirm();
        await owner.getByText('Invitation pending', { exact: true }).waitFor();
        assert.ok(mailbox.get(email));
        await owner.goto(origin + '/team');
        await owner.getByRole('button', { name: 'Invite User' }).click();
        await form.locator('input[name=name]').fill('New crew');
        await form
          .locator('input[name=email]')
          .fill('new@combined.example.test');
        assert.ok(
          await form
            .getByRole('checkbox', { name: 'Enable Studio access' })
            .isChecked(),
        );
        await owner.getByRole('button', { name: 'Choose roles' }).click();
        await owner
          .getByRole('checkbox', { name: 'Cinematographer', exact: true })
          .check();
        await owner.keyboard.press('Escape');
        await form.getByRole('region', { name: 'Sidebar preview' }).waitFor();

        await form.getByRole('button', { name: 'Review & Save' }).click();
        await confirm();
        await owner.getByText('Invitation pending', { exact: true }).waitFor();
        assert.ok(mailbox.has('new@combined.example.test'));
      },
    );
    for (const [name, base, ...extras] of [
      ['Prince', 'Co-owner', 'Cinematographer', 'Video Editor'],
      ['Darshan', 'Co-owner', 'Photographer'],
      ['Hybrid', 'Photographer', 'Video Editor'],
      ['Accountant', 'Accountant'],
      ['Freelancer', 'Freelancer'],
    ]) {
      const email = name.toLowerCase() + '@combined.example.test';
      const id = await person(name, email);
      await owner.goto(origin + '/team-members/' + id);
      await owner.getByText('Manage Roles & Access', { exact: true }).click();
      await owner.getByRole('button', { name: 'Choose roles' }).click();
      await owner.getByRole('checkbox', { name: base, exact: true }).check();
      for (const extra of extras)
        await owner.getByRole('checkbox', { name: extra, exact: true }).check();
      await owner.keyboard.press('Escape');
      const preview = owner.getByRole('region', { name: 'Sidebar preview' });
      await preview.scrollIntoViewIfNeeded();
      await preview.getByText('Studio sidebar preview').click();
      const links = await preview.locator('li').allTextContents();
      if (name === 'Prince') {
        await owner
          .getByText('Roles & Responsibilities', { exact: true })
          .scrollIntoViewIfNeeded();
        for (const width of [390, 768, 1440]) {
          await owner.setViewportSize({ width, height: 940 });
          await owner
            .getByText('Roles & Responsibilities', { exact: true })
            .evaluate((e) => e.scrollIntoView());
          assert.ok(
            await owner.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          );
          await screenshot(owner, 'prince-preview-' + width);
        }
      }
      await owner.getByRole('button', { name: 'Review Changes' }).click();
      await confirm();
      await owner.getByText('Invitation pending', { exact: true }).waitFor();
      const page = await pageFor(1440, name === 'Darshan' ? 'dark' : 'light');
      await page.goto(
        origin + '/studio/invitations/accept#token=' + mailbox.get(email),
      );
      await page.getByLabel('New password', { exact: true }).fill(password);
      await page.getByLabel('Confirm password', { exact: true }).fill(password);
      const activated = page.waitForResponse((r) =>
        r.url().endsWith('/access/invite/accept'),
      );
      await page.getByRole('button', { name: 'Activate Account' }).click();
      assert.equal((await activated).status(), 201);
      await signIn(page, email, '/dashboard');
      const nav = page.getByRole('navigation', { name: 'Studio navigation' });
      await nav.waitFor();
      assert.deepEqual(await nav.getByRole('link').allTextContents(), links);
      await page.getByRole('heading', { name: 'My work' }).waitFor();
      assert.equal(
        (await page.request.get(api + 'team/access-roles')).status(),
        403,
      );
      assert.equal(
        (
          await page.request.put(api + 'members/' + id + '/responsibilities', {
            headers: { origin },
            data: {
              revision: 1,
              responsibilities: { templates: ['co-owner'] },
            },
          })
        ).status(),
        403,
      );
      const dashboard = await page.request.get(api + 'my-work');
      assert.equal(dashboard.status(), 200);
      const work = await dashboard.json();
      assert.deepEqual(work.tasks, []);
      assert.deepEqual(work.payments, name === 'Freelancer' ? null : []);
      people.set(name, { page, id, email });
    }
    for (const theme of ['light', 'dark'] as const) {
      const view = await pageFor(1440, theme);
      await signIn(
        view,
        'owner@example.test',
        '/team-members/' + people.get('Prince')!.id,
      );
      const manage = view.getByRole('button', {
        name: 'Manage Roles & Access',
      });
      await manage.waitFor();
      for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await view.setViewportSize({ width, height: 940 });
        await view
          .getByText('Assigned Roles', { exact: true })
          .evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await screenshot(view, 'overview-' + theme + '-' + width);
        await manage.click();
        await view
          .getByText('Roles & Responsibilities', { exact: true })
          .evaluate((e) => e.scrollIntoView({ block: 'center' }));
        assert.ok(
          await view.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        assert.equal(await view.getByRole('dialog').count(), 0);
        const editor = view.getByRole('region', {
          name: 'Manage Roles & Access',
        });
        assert.ok(
          await editor.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        );
        await editor
          .getByRole('button', { name: 'Choose roles' })
          .press('ArrowDown');
        await view.getByLabel('Search roles').fill('video');
        assert.ok(
          await view
            .getByRole('checkbox', { name: 'Video Editor', exact: true })
            .isChecked(),
        );
        await screenshot(view, 'picker-' + theme + '-' + width);
        await view.keyboard.press('Escape');
        await editor.evaluate((e) => e.scrollIntoView({ block: 'center' }));
        await screenshot(view, 'editor-' + theme + '-' + width);
        if (width === 390 || width === 1440) {
          await editor
            .getByRole('button', { name: 'Remove role Video Editor' })
            .click();
          await editor.getByRole('button', { name: 'Review Changes' }).click();
          await editor.getByLabel('Current password').waitFor();
          assert.equal(await view.getByRole('dialog').count(), 0);
          await screenshot(view, 'review-' + theme + '-' + width);
          await editor.getByRole('button', { name: 'Back to editing' }).click();
          await editor.getByRole('button', { name: 'Choose roles' }).click();
          await view
            .getByRole('checkbox', { name: 'Video Editor', exact: true })
            .check();
          await view.keyboard.press('Escape');
        }
        {
          const metrics = async () =>
            view.evaluate(() => {
              const title = Array.from(
                document.querySelectorAll('strong'),
              ).find((e) => e.textContent === 'Roles & Responsibilities')!;

              const box = title.closest('.iam-editor')!;
              return {
                height: Math.round(box!.scrollHeight),
                scroll: Math.max(0, Math.round(box.scrollHeight - innerHeight)),
                visibleChecks: Array.from(
                  document.querySelectorAll('input[type=checkbox]'),
                ).filter((e) => e.checkVisibility()).length,
              };
            });
          const ordinary = await metrics();
          const advanced = view.getByText('Customize individual permissions', {
            exact: true,
          });
          await advanced.click();
          await view
            .getByLabel('Search permissions')
            .evaluate((e) => e.scrollIntoView({ block: 'center' }));
          await editor
            .locator('.iam-advanced')
            .evaluate((e) => e.scrollIntoView({ block: 'start' }));
          await screenshot(view, 'customize-' + theme + '-' + width);
          assert.ok(
            await editor
              .getByRole('checkbox', { name: /View estimate pricing/ })
              .isVisible(),
          );
          assert.ok(
            await editor
              .getByRole('checkbox', { name: /Refund a receipt/ })
              .isVisible(),
          );
          const layout = await editor.evaluate((root) => {
            const cards = Array.from(root.querySelectorAll('.iam-rows')).find(
              (group) => group.childElementCount > 1,
            )!.children;
            const bar = root
              .querySelector('.iam-save')!
              .getBoundingClientRect();
            const nav = document
              .querySelector('.studio-tabs')!
              .getBoundingClientRect();
            return {
              columns:
                cards[0].getBoundingClientRect().top ===
                cards[1].getBoundingClientRect().top
                  ? 2
                  : 1,
              visible:
                bar.top >= 0 && bar.bottom <= innerHeight - nav.height + 1,
              nested: Array.from(root.querySelectorAll('*')).some(
                (el) =>
                  el.clientHeight > 0 &&
                  el.scrollHeight > el.clientHeight + 2 &&
                  ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) &&
                  !el.closest('[popover]'),
              ),
            };
          });
          assert.deepEqual(layout, {
            columns: width >= 1024 ? 2 : 1,
            visible: true,
            nested: false,
          });
          await editor
            .getByRole('group', { name: 'Estimates permissions' })
            .evaluate((e) => e.scrollIntoView({ block: 'center' }));
          await screenshot(view, 'modules-' + theme + '-' + width);
          const scopes = editor.getByRole('radiogroup', {
            name: 'Estimates record scope',
          });
          const radios = scopes.getByRole('radio');
          assert.equal(await radios.count(), 3);
          const allRecords = scopes.getByRole('radio', {
            name: 'All records',
            exact: true,
          });
          await allRecords.focus();
          assert.ok(await allRecords.isChecked());
          assert.equal(await scopes.locator('input:checked').count(), 1);
          assert.ok(
            await scopes.evaluate((e) => e.scrollWidth <= e.clientWidth),
          );
          const expanded = await metrics();
          assert.ok(
            await editor.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
          );
          await editor.getByLabel('Filter permissions').tap();
          const option = editor.getByRole('option', {
            name: 'Sensitive permissions',
          });
          await option.waitFor();
          assert.ok(
            await option.evaluate((e) => {
              const b = e.closest('[popover]')!.getBoundingClientRect();
              return (
                b.x >= 0 &&
                b.right <= innerWidth + 1 &&
                b.top >= 0 &&
                b.bottom <= innerHeight + 1
              );
            }),
          );
          await option.tap();
          await editor
            .getByRole('group', { name: 'Payments permissions', exact: true })
            .waitFor();
          await editor.getByLabel('Filter permissions').click();
          await editor.getByRole('option', { name: 'All modules' }).click();
          if (width === 1440) {
            await editor
              .getByRole('checkbox', { name: /View estimate pricing/ })
              .evaluate((e) => e.scrollIntoView({ block: 'center' }));
            await screenshot(view, 'actions-' + theme);
          }
          if (artifacts)
            await writeFile(
              join(artifacts, 'metrics-' + theme + '-' + width + '.json'),
              JSON.stringify({ ordinary, expanded }),
            );
          await advanced.click();
        }
        if (width === 390) {
          await editor.getByRole('button', { name: 'Choose roles' }).tap();
          await view.getByLabel('Search roles').fill('photo');
          await view
            .getByRole('checkbox', { name: 'Photographer', exact: true })
            .tap();
          await view.getByRole('button', { name: 'Done', exact: true }).tap();
          await editor
            .getByRole('button', { name: 'Remove role Photographer' })
            .waitFor();
          await editor
            .getByRole('button', { name: 'Cancel', exact: true })
            .tap();
          await view
            .getByRole('alert')
            .getByRole('button', { name: /discard/i })
            .tap();
        } else
          await editor
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
      }
      await view.close();
    }
    async function denied(
      page: typeof owner,
      route: string,
      operation: object,
    ) {
      const res = await page.request.post(api + route, {
        headers: { origin },
        data: { requestId: randomUUID(), operation },
      });
      assert.equal(res.status(), 403, await res.text());
    }
    for (const name of ['Prince', 'Darshan']) {
      const { page, id } = people.get(name)!;
      const professional =
        name === 'Prince' ? 'Cinematographer' : 'Traditional Photographer';
      const title = 'Client from ' + name;
      await page.goto(origin + '/clients');
      await page.getByRole('button', { name: 'New Client' }).click();
      const clientDialog = page.getByRole('dialog', { name: 'New Client' });
      await clientDialog.getByLabel('Client name').fill('Client from ' + name);
      await clientDialog.getByRole('button', { name: /save/i }).click();
      await page
        .getByRole('heading', { name: 'Client from ' + name })
        .waitFor();
      const workspace = await c.workspaceData.findOne({ _id: 'studio' });
      const contact = workspace!.data.clients.find(
        ({ name }) => name === title,
      )!;
      const saved = await page.request.post(
        origin + '/api/workspace/commands',
        {
          headers: { origin },
          data: {
            command: {
              ...draft,
              version: { ...draft.version, events: [{ ...event, date }] },
              clientId: contact.id,
              client: {
                name: contact.name,
                phone: contact.phone,
                couple: contact.couple,
                address: contact.address,
              },
            },
            requestId: randomUUID(),
            revision: workspace!.revision,
          },
        },
      );
      assert.equal(saved.status(), 200, await saved.text());
      const estimateId = (await saved.json()).result.id as string;
      await page.goto(origin + '/estimates/' + estimateId);
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      await button('Issue Estimate').click();
      await button('Record Client Acceptance').click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByText('I confirmed that the client accepted this issued revision.')
        .click();
      await dialog
        .getByRole('button', {
          name: 'Record Client Acceptance',
          exact: true,
        })
        .click();
      await button('Confirm Booking').click();
      await dialog
        .getByRole('button', { name: 'Confirm Booking', exact: true })
        .click();
      await page.getByRole('heading', { name: 'Sagai', exact: true }).waitFor();
      await screenshot(page, name + '-booking-confirmed');

      const booking = (await c.workspaceData.findOne({
        _id: 'studio',
      }))!.data.bookings.find(({ estimateId: id }) => id === estimateId)!;
      assert.ok(booking);
      await page.goto(origin + '/assignments');
      await button('New assignment').click();
      await dialog
        .getByRole('button', {
          name: 'Booking or standalone shoot',
          exact: true,
        })
        .click();
      await page
        .getByRole('option', { name: new RegExp(title) })
        .first()
        .click();
      await dialog
        .getByRole('button', { name: 'Professional role', exact: true })
        .click();
      await page
        .getByRole('option', { name: professional, exact: true })
        .click();

      await dialog
        .getByRole('button', { name: 'Team member', exact: true })
        .click();
      await page.getByRole('option', { name, exact: true }).click();
      await dialog
        .getByRole('button', { name: 'Save plan', exact: true })
        .click();
      await dialog.waitFor({ state: 'hidden' });
      const row = await c.workAssignments.findOne({
        memberId: id,
        'scope.projectId': booking.id,
      });
      assert.ok(row);
      await page.goto(origin + '/assignments/' + row._id);
      await button('Confirm assignment').click();
      await dialog
        .getByRole('button', { name: 'Confirm assignment', exact: true })
        .click();
      await button('Start work').waitFor();
      const other = people.get(name === 'Prince' ? 'Darshan' : 'Prince')!.page;
      await denied(other, 'assignments', {
        type: 'advance',
        id: row._id,
        revision: 2,
        status: 'In progress',
      });
      await button('Start work').click();
      await button('Submit work').click();
      await page.getByText('Submitted', { exact: true }).waitFor();
      assert.equal(await button('Mark complete').count(), 0);
      const submitted = await c.workAssignments.findOne({ _id: row._id });
      assert.equal(submitted?.status, 'Submitted');
      await denied(page, 'assignments', {
        type: 'advance',
        id: row._id,
        revision: submitted!.revision,
        status: 'Completed',
      });
      const selfPay = await page.request.post(api + 'team-payments', {
        headers: { origin },
        data: {
          member: id,
          version: 'test',
          requestId: randomUUID(),
          operation: { type: 'approve', assignment: row._id },
        },
      });
      assert.equal(selfPay.status(), 403);
      await screenshot(page, name + '-submitted');
    }
    const clientId = (await c.workspaceData.findOne({ _id: 'studio' }))!.data
      .clients[0].id;
    for (const name of ['Prince', 'Jenil', 'Hybrid']) {
      const { page, id } = people.get(name)!;
      const job = randomUUID(),
        output = randomUUID();
      await c.editingJobs.insertOne({
        _id: job,
        ref: 'ED-' + name,
        name: name + ' film',
        amount: 0,
        clientId,
        brief: '',
        external: '',
        priority: 'Normal',
        due: date,
        created: date,
        revision: 0,
        state: 'Active',
        history: [],
        outputs: [
          {
            id: output,
            name: 'Highlight',
            service: 'Video',
            quantity: 1,
            unit: 'video',
            start: '',
            due: date,
            instructions: '',
            files: [],
            batches: [],
          },
        ],
      });
      const planner = name === 'Hybrid' ? owner : page;
      const route = origin + '/delivery/' + job + '?tab=Assignments';
      await planner.goto(route);
      const plan = planner.getByRole('dialog');
      await planner
        .getByRole('button', { name: 'Assign editor', exact: true })
        .click();
      await plan.getByRole('button', { name: 'Editor', exact: true }).click();
      await planner.getByRole('option', { name, exact: true }).click();
      await plan
        .getByRole('button', { name: 'Assign editor', exact: true })
        .click();
      await plan.waitFor({ state: 'hidden' });
      const task = await c.workAssignments.findOne({
        memberId: id,
        'scope.projectId': job,
      });
      assert.ok(task);
      const op = { id: job, task: task._id, output, revision: 1 };
      await denied(
        people.get(name === 'Prince' ? 'Darshan' : 'Prince')!.page,
        'editing',
        { type: 'start', ...op },
      );
      if (name === 'Prince')
        await denied(owner, 'editing', { type: 'start', ...op });
      if (name === 'Hybrid') {
        await page.goto(origin + '/dashboard');
        const work = page.getByRole('region', { name: 'My work' });
        await work.getByText('Hybrid film', { exact: true }).waitFor();
        await work.getByText(/^Due /).waitFor();
        await screenshot(page, 'hybrid-pending');
      }
      await page.goto(route);
      for (const label of ['Start editing', 'Submit work']) {
        await page.getByRole('button', { name: label, exact: true }).click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: label, exact: true })
          .click();
        await page
          .getByText(label === 'Submit work' ? 'Submitted' : 'In progress', {
            exact: true,
          })
          .first()
          .waitFor();
      }
      assert.equal(
        (await c.workAssignments.findOne({ _id: task._id }))?.status,
        'Submitted',
      );
      await denied(page, 'editing', {
        ...op,
        type: 'accept',
        revision: 3,
        quantity: 1,
      });
      await screenshot(page, name + '-editing');
    }
    // Distinct personal records exercise today, upcoming work and history in IST.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    const hybrid = people.get('Hybrid')!;
    for (const [title, day, status] of [
      ['Garden portrait', today, 'Confirmed'],
      ['Wedding reception', date, 'Confirmed'],
      ['Family session', today, 'Completed'],
    ] as const) {
      const projectId = randomUUID();
      await c.workspaceData.updateOne(
        { _id: 'studio' },
        {
          $push: {
            'data.shoots': {
              ...event,
              id: projectId,
              name: title,
              date: day,
              clientId: '',
              crew: [],
            },
          },
        },
      );
      await c.workAssignments.insertOne({
        _id: randomUUID(),
        scope: { kind: 'shoot', projectId },
        status,
        memberId: hybrid.id,
        project: title,
        role: 'Photographer',
        responsibilities: '',
        notes: 'Private staffing notes',
        revision: 1,
        leadMinutes: 0,
        history: [],
        intervals: [
          {
            eventId: projectId,
            name: title,
            venue: event.venue,
            report: day + 'T08:45',
            start: day + 'T09:00',
            end: day + 'T13:00',
          },
        ],
      });
    }
    for (const [seq, name] of ['Prince', 'Hybrid', 'Freelancer'].entries()) {
      await c.teamLedger.insertOne({
        _id: randomUUID(),
        seq: seq + 1,
        member: people.get(name)!.id,
        actor: 'owner@example.test',
        at: new Date().toISOString(),
        digest: randomUUID(),
        op: {
          type: 'pay',
          date,
          amount: (seq + 1) * 10000,
          mode: 'Cash',
          note: 'Private note',
          reference: 'Private reference',
          lines: [],
          advance: true,
          repeat: '',
        },
      });
    }
    for (const [name, { page }] of people) {
      await page.goto(origin + '/dashboard');
      await page.getByRole('heading', { name: 'My work' }).waitFor();
      const personal = await (await page.request.get(api + 'my-work')).json();
      assert.equal(
        personal.tasks.length,
        { Prince: 2, Darshan: 1, Hybrid: 4, Jenil: 1 }[name] ?? 0,
      );
      assert.ok(!JSON.stringify(personal).includes('memberId'));
      assert.ok(!JSON.stringify(personal).includes('Private staffing notes'));
      const work = page.getByRole('region', { name: 'My work' });
      if (name === 'Hybrid') {
        for (const title of [
          'Garden portrait',
          'Wedding reception',
          'Family session',
          'Booked for a shoot',
        ])
          await work.getByText(title, { exact: true }).waitFor();
      } else assert.equal(await work.getByText('Garden portrait').count(), 0);
      assert.deepEqual(
        personal.payments,
        name === 'Freelancer'
          ? null
          : name === 'Prince'
            ? [{ date, net: 10000 }]
            : name === 'Hybrid'
              ? [{ date, net: 20000 }]
              : [],
      );
      for (const width of [1440, 768, 390]) {
        await page.setViewportSize({ width, height: 880 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        await screenshot(page, name + '-dashboard-' + width);
      }
    }
    const measurements = [];
    for (const [name, { page, id }] of people) {
      const initial = await (await page.request.get(api + 'my-work')).json();
      await c.workAssignments.insertMany(
        Array.from({ length: 1000 }, (_, i) => ({
          _id: randomUUID(),
          scope: { kind: 'shoot' as const, projectId: randomUUID() },
          memberId: id,
          project: name + ' archive ' + i,
          role: 'Photography',
          status: 'Completed' as const,
          revision: 1,
          leadMinutes: 0,
          responsibilities: '',
          notes: 'Private staffing notes',
          history: [
            {
              at: new Date(1700000000000 + i),
              actor: 'private',
              status: 'Completed' as const,
              message: '',
            },
          ],
          intervals: [],
        })),
      );
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const start = Date.now();
        await page.goto(origin + '/dashboard');
        const work = page.getByRole('region', { name: 'My work' });
        await work.waitFor();
        const next = work.getByRole('button', { name: 'Next history page' });
        if (initial.shoots) await next.waitFor();
        const readyMs = Date.now() - start;
        const requestStart = Date.now();
        const response = await page.request.get(api + 'my-work');
        const payload = await response.body();
        const apiMs = Date.now() - requestStart;
        const data = JSON.parse(payload.toString());
        assert.equal(
          data.counts.history,
          initial.counts.history + (initial.shoots ? 1000 : 0),
        );
        assert.ok(
          data.tasks.length <= 20 &&
            !payload.includes('Private staffing notes'),
        );
        for (const task of data.tasks)
          if (task.project.includes(' archive '))
            assert.ok(task.project.startsWith(name + ' archive '));
        let nextMs: number | null = null;
        if (initial.shoots) {
          const second = await (
            await page.request.get(api + 'my-work?history=2')
          ).json();
          const past = second.tasks.filter(
            (r: { status: string }) => r.status === 'Completed',
          );
          assert.equal(past.length, 5);
          assert.ok(
            !past.some((r: { id: string }) =>
              data.tasks.some((a: { id: string }) => a.id === r.id),
            ),
          );
          const started = Date.now();
          await next.click();
          await work.getByText(past[0].project, { exact: true }).waitFor();
          nextMs = Date.now() - started;
          if (name === 'Hybrid') {
            await work
              .getByText(past[0].project, { exact: true })
              .evaluate((el) => el.scrollIntoView({ block: 'center' }));
            await screenshot(page, 'history-' + width);
          }
        } else assert.equal(await next.count(), 0);
        measurements.push({
          name,
          width,
          readyMs,
          apiMs,
          nextMs,
          bytes: payload.length,
          history: data.counts.history,
        });
      }
    }
    if (artifacts)
      await writeFile(
        join(artifacts, 'performance.json'),
        JSON.stringify(measurements, null, 2),
      );
    const prince = people.get('Prince')!;
    await owner.setViewportSize({ width: 1440, height: 940 });
    await owner.addInitScript(() =>
      localStorage.setItem('studio-appearance', 'dark'),
    );
    await owner.goto(origin + '/team-members/' + prince.id);
    await owner.getByText('Manage Roles & Access', { exact: true }).click();
    await owner
      .getByText('Customize individual permissions', { exact: true })
      .click();
    await owner.getByLabel('Search permissions').fill('Website Photos');
    await owner
      .getByLabel('Website Photos record scope')
      .getByRole('radio', { name: 'No access', exact: true })
      .check();
    await owner.getByLabel('Filter permissions').click();
    await owner.getByRole('option', { name: 'Customized' }).click();

    await owner
      .getByRole('button', {
        name: 'Restore Website Photos defaults',
        exact: true,
      })
      .click();
    await owner.getByText('No matching permissions.').waitFor();
    await owner.getByLabel('Filter permissions').click();
    await owner.getByRole('option', { name: 'All modules' }).click();
    await owner
      .getByLabel('Website Photos record scope')
      .getByRole('radio', { name: 'No access', exact: true })
      .check();
    await owner.getByLabel('Search permissions').fill('Payments');

    await owner
      .getByRole('checkbox', { name: /refund/i })
      .first()
      .check();
    await owner
      .getByText('Customize individual permissions', { exact: true })
      .click();
    await owner
      .getByRole('button', { name: 'Remove role Video Editor' })
      .click();
    await owner
      .getByText('Roles & Responsibilities', { exact: true })
      .evaluate((e) => e.scrollIntoView());
    for (const width of [390, 768, 1440]) {
      await owner.setViewportSize({ width, height: 940 });
      await owner
        .getByText('Roles & Responsibilities', { exact: true })
        .evaluate((e) => e.scrollIntoView());
      assert.ok(
        await owner.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      await screenshot(owner, 'prince-individual-' + width);
    }
    await owner.getByRole('button', { name: 'Review Changes' }).click();
    assert.equal(await owner.getByRole('dialog').count(), 0);
    await owner.getByRole('button', { name: 'Back to editing' }).click();
    await owner.getByText('Availability', { exact: true }).click();
    await owner.getByRole('button', { name: 'Keep editing' }).click();
    await owner.getByRole('link', { name: /← Team Members/ }).click();
    await owner.getByRole('button', { name: 'Keep editing' }).click();
    await owner.getByRole('button', { name: 'Review Changes' }).click();
    await owner.getByText(/Permission changes/).waitFor();
    await screenshot(owner, 'review-changes');
    await confirm();
    assert.equal(
      (await prince.page.request.get(api + 'session')).status(),
      401,
    );
    await signIn(prince.page, prince.email, '/dashboard');
    await prince.page.getByRole('heading', { name: 'My work' }).waitFor();
    const changed = await (
      await prince.page.request.get(api + 'session')
    ).json();
    assert.equal(changed.access.media.scope, 'none');
    assert.ok(
      changed.access.payments.refund &&
        !changed.access.delivery.edit &&
        changed.access.assignments.edit,
    );
    const princeTask = await c.workAssignments.findOne({
      memberId: prince.id,
      'scope.kind': 'editing',
    });
    assert.ok(princeTask && princeTask.scope.kind === 'editing');
    await denied(prince.page, 'editing', {
      type: 'start',
      id: princeTask.scope.projectId,
      task: princeTask._id,
      output: princeTask.scope.eventId,
      revision: 3,
    });
    const darshan = await (
      await people.get('Darshan')!.page.request.get(api + 'session')
    ).json();
    assert.equal(darshan.access.media.scope, 'all');
    assert.ok(!darshan.access.payments.refund);
    await owner.goto(origin + '/team-members/' + prince.id);
    await owner.getByText('Manage Roles & Access', { exact: true }).click();
    await owner.getByText(/Individual changes/).click();
    await owner
      .getByRole('button', { name: 'Restore Website Photos defaults' })
      .waitFor();
    await owner.getByRole('button', { name: 'Choose roles' }).click();
    assert.ok(
      !(await owner
        .getByRole('checkbox', { name: 'Video Editor', exact: true })
        .isChecked()),
    );
    await owner.keyboard.press('Escape');
    const target = people.get('Hybrid')!;
    const summaryOnly = await owner.request.post(
      api + 'team/access-roles/assign/' + target.email,
      {
        headers: { origin },
        data: {
          currentPassword: password,
          personal: {
            templates: ['photographer', 'video-editor'],
            overrides: {
              assignments: { scope: 'all', export: false },
              delivery: { scope: 'all', export: false },
              'team-payments': { scope: 'none', export: false },
            },
          },
        },
      },
    );
    assert.equal(summaryOnly.status(), 204, await summaryOnly.text());
    await signIn(target.page, target.email, '/dashboard');
    await target.page.getByRole('heading', { name: 'My work' }).waitFor();
    const redacted = await (
      await target.page.request.get(api + 'my-work')
    ).json();
    assert.deepEqual(redacted.tasks, []);
    assert.equal(redacted.payments, null);
    assert.ok(!redacted.edits && !redacted.shoots);
    await prince.page.route('**/api/workspace/my-work', (route) =>
      route.fulfill({ status: 503, json: { message: 'Offline' } }),
    );
    await prince.page.getByRole('button', { name: 'Refresh my work' }).click();
    await prince.page.getByText(/Could not load your work/).waitFor();
    await screenshot(prince.page, 'unavailable');
    const url = api + 'team/access-roles/';
    const headers = { origin };
    const created = await owner.request.put(url + 'new', {
      headers,
      data: {
        currentPassword: password,
        name: 'Studio production',
        kind: 'role',
        description: 'Shared',
        grants: {
          media: { scope: 'all', export: false },
          expenses: { scope: 'all', export: false },
          clients: { scope: 'all', export: false, create: true, contact: true },
          delivery: { scope: 'assigned', export: false, edit: true },
        },
      },
    });
    assert.equal(created.status(), 201, await created.text());
    const baseId = (await created.json()).id;
    const assigned = await owner.request.post(url + 'assign/' + target.email, {
      headers,
      data: {
        currentPassword: password,
        personal: {
          baseId,
          revision: 1,
          templates: ['video-editor'],
          overrides: { clients: { scope: 'all', export: true, contact: true } },
        },
      },
    });
    assert.equal(assigned.status(), 204, await assigned.text());
    await target.page.setViewportSize({ width: 1440, height: 900 });
    await signIn(target.page, target.email, '/dashboard');
    await target.page
      .getByRole('link', { name: /Website Photos/i })
      .first()
      .waitFor();
    assert.equal(
      (await target.page.request.get(api + 'my-access/expenses')).status(),
      200,
    );
    await owner.goto(origin + '/team');
    await owner
      .getByRole('button', { name: 'Actions for ' + target.email, exact: true })
      .click();
    await owner.getByRole('button', { name: 'Manage Roles & Access' }).click();
    await owner.waitForURL(origin + '/team-members/' + target.id);
    await owner
      .getByRole('region', { name: 'Manage Roles & Access' })
      .waitFor();
    assert.equal(await owner.getByRole('dialog').count(), 0);
    await owner.getByRole('button', { name: 'Choose roles' }).click();
    assert.ok(
      await owner
        .getByRole('checkbox', { name: 'Studio production' })
        .isChecked(),
    );
    assert.ok(
      await owner
        .getByRole('checkbox', { name: 'Video Editor', exact: true })
        .isChecked(),
    );
    await owner.keyboard.press('Escape');
    await owner
      .getByRole('button', { name: 'Remove role Studio production' })
      .click();
    await owner.getByRole('button', { name: 'Choose roles' }).click();
    await owner.getByRole('checkbox', { name: 'Studio production' }).check();
    await owner.keyboard.press('Escape');
    await owner.getByText(/Individual changes/).click();
    await owner
      .getByRole('button', { name: 'Restore Clients defaults' })
      .waitFor();
    await owner.goto(origin + '/team');
    await owner.getByRole('button', { name: 'Roles', exact: true }).click();
    await owner
      .locator('li')
      .filter({ hasText: 'Studio production' })
      .getByRole('button', { name: 'Edit', exact: true })
      .click();
    const editor = owner.getByRole('dialog', { name: 'Edit role' });
    for (const label of ['Website Photos', 'Editing & Delivery', 'Expenses']) {
      await editor.getByLabel('Search permissions').fill(label);
      await editor
        .getByLabel(label + ' record scope')
        .getByRole('radio', { name: 'No access', exact: true })
        .check();
    }
    await editor.getByRole('button', { name: 'Review & Save' }).click();
    const review = owner.getByRole('dialog', {
      name: 'Review shared role changes',
    });
    await review.getByText(/Kept through other access.*Video Editor/).waitFor();
    await review.getByText(/Will be signed out/).waitFor();
    for (const width of [1440, 390]) {
      await owner.setViewportSize({ width, height: 900 });
      await screenshot(owner, 'impact-' + width);
    }
    await review.getByLabel('Current password').fill(password);
    await review.getByRole('button', { name: 'Confirm', exact: true }).click();
    await review.waitFor({ state: 'hidden' });
    assert.equal(
      (await target.page.request.get(api + 'session')).status(),
      401,
    );
    await signIn(target.page, target.email, '/dashboard');
    await target.page.getByRole('heading', { name: 'My work' }).waitFor();
    assert.equal(
      await target.page.getByRole('link', { name: /Website Photos/i }).count(),
      0,
    );
    assert.equal(
      (await target.page.request.get(api + 'my-access/expenses')).status(),
      403,
    );
    const live = (await (await target.page.request.get(api + 'session')).json())
      .access;
    assert.ok(
      !live.clients.create &&
        live.clients.contact &&
        live.clients.export &&
        live.delivery.edit &&
        (live.media?.scope ?? 'none') === 'none',
      JSON.stringify(live),
    );
    const nextRole = {
      kind: 'role',
      name: 'Studio production',
      description: 'Shared',
      revision: 2,
      grants: { clients: { scope: 'all', export: true, create: true } },
    };
    const preview = await (
      await owner.request.post(url + baseId + '/impact', {
        headers,
        data: nextRole,
      })
    ).json();
    assert.ok(
      preview.people[0].lost.some((s: string) => s.includes('contact details')),
    );
    const save = (token: string) =>
      owner.request.put(url + baseId, {
        headers,
        data: { ...nextRole, currentPassword: password, reviewToken: token },
      });
    assert.equal((await save('0'.repeat(64))).status(), 409);
    assert.equal((await save(preview.token)).status(), 200);
    assert.equal(
      (await target.page.request.get(api + 'session')).status(),
      401,
    );
    const finalRole = {
      ...nextRole,
      revision: 3,
      grants: { clients: { scope: 'all', export: false, create: true } },
    };
    const retained = await (
      await owner.request.post(url + baseId + '/impact', {
        headers,
        data: finalRole,
      })
    ).json();
    assert.ok(
      !retained.people[0].changed &&
        retained.people[0].retained.some((s: string) =>
          s.includes('Individual grant'),
        ),
    );
    await signIn(target.page, target.email, '/dashboard');
    await target.page.getByRole('heading', { name: 'My work' }).waitFor();
    assert.equal(
      (
        await owner.request.put(url + baseId, {
          headers,
          data: {
            ...finalRole,
            currentPassword: password,
            reviewToken: retained.token,
          },
        })
      ).status(),
      200,
    );
    const after = await (await target.page.request.get(api + 'session')).json();
    assert.ok(
      !after.access.clients.contact &&
        !after.access.clients.create &&
        after.access.clients.export,
    );
  },
);
