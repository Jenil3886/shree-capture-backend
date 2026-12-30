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
  'Owner reviews, invites and reassigns business role templates in Studio',
  {
    skip: !root || !chrome || !mongo,
  },
  async (t) => {
    const mailbox = new Map<string, string>();
    let failDelivery = false;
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
              if (failDelivery) throw new Error('Synthetic delivery failure');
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

    const owner = await pageFor(1440, 'light');
    await signIn(owner, 'owner@example.test', '/team-members');
    await owner.getByRole('heading', { name: 'Team Members' }).waitFor();

    const activated = new Map<string, { id: string; email: string }>();
    const crewTasks = new Map<string, string>();
    let receipt: { id: string; client: string } | undefined;
    const date = new Date(Date.now() + 30 * 86400_000)
      .toISOString()
      .slice(0, 10);
    const assignment = {
      status: 'Confirmed' as const,
      revision: 1,
      leadMinutes: 0,
      responsibilities: '',
      notes: '',
      history: [],
    };
    for (const [template, name, pagePath, denied] of [
      ['co-owner', 'Co-owner', '/clients', '/team'],
      ['studio-manager', 'Studio Manager', '/assignments', '/profit-loss'],
      ['photographer', 'Photographer', '/assignments', '/payments'],
      ['cinematographer', 'Cinematographer', '/calendar', '/payments'],
      ['video-editor', 'Video Editor', '/delivery', '/expenses'],
      ['accountant', 'Accountant', '/payments', '/assignments'],
      ['portfolio-editor', 'Portfolio Editor', '/media', '/clients'],
      ['freelancer', 'Freelancer', '/assignments', '/payments'],
      ['custom', 'Calendar Reviewer', '/calendar', '/clients'],
    ] as const) {
      await t.test(name, async () => {
        const id = randomUUID();
        const email = template + '@iam-access-fix.example.test';
        await c.teamMembers.insertOne({
          _id: id,
          name: 'Synthetic ' + name,
          type: 'Internal',
          phone: '',
          email,
          studioRole: name,
          joined: '',
          roles: [],
          skills: [],
          notes: '',
          unavailable: [],
          active: true,
          revision: 1,
        });
        await c.workspaceData.updateOne(
          { _id: 'studio' },
          {
            $push: {
              'data.settings.team': {
                id,
                name: 'Synthetic ' + name,
                role: 'Freelancer',
              },
            },
          },
        );

        let job: string | undefined;
        if (
          ['photographer', 'cinematographer', 'freelancer'].includes(template)
        ) {
          const projectId = randomUUID();
          const task = randomUUID();
          const title = name + ' assigned shoot';
          const shoot = {
            ...event,
            id: projectId,
            name: title,
            date,
            clientId: '',
            crew: [],
          };
          await c.workspaceData.updateOne(
            { _id: 'studio' },
            { $push: { 'data.shoots': shoot } },
          );
          await c.workAssignments.insertOne({
            ...assignment,
            _id: task,
            memberId: id,
            project: title,
            role: name,
            scope: { kind: 'shoot', projectId },
            intervals: [
              {
                eventId: projectId,
                name: title,
                venue: event.venue,
                report: date + 'T09:00',
                start: date + 'T09:00',
                end: date + 'T13:00',
                allDay: false,
              },
            ],
          });
          crewTasks.set(template, task);
        } else if (template === 'video-editor') {
          job = randomUUID();
          const output = randomUUID();
          const task = randomUUID();
          const clientId = (await c.workspaceData.findOne({ _id: 'studio' }))!
            .data.clients[0].id;
          await c.editingJobs.insertOne({
            _id: job,
            ref: 'ED-IAM-FIX',
            name: 'Synthetic editing job',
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
          await c.workAssignments.insertOne({
            ...assignment,
            _id: task,
            memberId: id,
            project: 'Synthetic editing job',
            role: 'Editing',
            scope: { kind: 'editing', projectId: job, eventId: output },
            intervals: [],
            editing: {
              name: 'Highlight',
              unit: 'video',
              quantity: 1,
              due: date,
              submitted: 0,
              accepted: 0,
            },
          });
          crewTasks.set(template, task);
        }

        await owner.goto(origin + '/team-members/' + id);
        await owner.getByText('Manage Roles & Access', { exact: true }).click();

        await owner.getByRole('button', { name: 'Choose roles' }).click();
        await owner
          .getByRole('checkbox', {
            name: template === 'custom' ? 'Custom Role' : name,
            exact: true,
          })
          .check();
        await owner.keyboard.press('Escape');
        if (template === 'co-owner') {
          await owner
            .getByRole('region', { name: 'Sidebar preview' })
            .scrollIntoViewIfNeeded();
          await screenshot(owner, 'co-owner-onboarding-light-1440');
        }
        if (template === 'custom') {
          await owner.getByLabel('Custom role name').fill(name);
          await owner.getByLabel('Search permissions').fill('Calendar');
          await owner
            .getByLabel('Calendar record scope')
            .getByRole('radio', { name: 'Assigned work', exact: true })
            .check();
          await owner.getByRole('button', { name: 'Preview access' }).click();
        }
        await owner
          .getByText('Studio sidebar preview', { exact: true })
          .click();
        const expectedNavigation = await owner
          .getByRole('region', { name: 'Sidebar preview' })
          .locator('li')
          .allTextContents();
        await owner.getByRole('button', { name: 'Review Changes' }).click();
        const confirm = owner.getByRole('form', { name: 'Review changes' });
        await confirm.getByLabel('Current password').fill(password);
        await confirm
          .getByRole('button', { name: 'Confirm', exact: true })
          .click();
        await owner.getByText('Invitation pending', { exact: true }).waitFor();
        await owner.getByText(/Accepted by the email provider/).waitFor();
        assert.equal(
          await owner.getByRole('button', { name: 'Review Changes' }).count(),
          0,
        );
        assert.ok(mailbox.get(email));
        if (template === 'co-owner') {
          await owner
            .getByText('Invitation pending', { exact: true })
            .scrollIntoViewIfNeeded();
          await screenshot(owner, 'co-owner-invitation-pending');
        }

        const setup = await pageFor(1440, 'light');
        await setup.goto(
          origin + '/studio/invitations/accept#token=' + mailbox.get(email),
        );
        await setup
          .getByText('Studio access · ' + name, { exact: true })
          .waitFor();
        await setup.getByLabel('New password', { exact: true }).fill(password);
        await setup
          .getByLabel('Confirm password', { exact: true })
          .fill(password);
        const accepted = setup.waitForResponse((response) =>
          response.url().endsWith('/access/invite/accept'),
        );
        await setup.getByRole('button', { name: 'Activate Account' }).click();
        assert.ok((await accepted).ok());
        await setup.close();
        assert.equal(
          await c.users.countDocuments({
            emailNormalized: email,
            status: 'active',
          }),
          1,
        );
        activated.set(template, { id, email });

        const page = await pageFor(
          1440,
          template === 'cinematographer' ? 'dark' : 'light',
        );
        await signIn(page, email, pagePath);
        const navigation = page.getByRole('navigation', {
          name: 'Studio navigation',
        });
        await navigation.waitFor();
        assert.deepEqual(
          await navigation.getByRole('link').allTextContents(),
          expectedNavigation,
        );
        if (template === 'accountant')
          await page
            .getByRole('heading', { name: 'Payments & Outstanding' })
            .waitFor();
        else await page.locator('main h1').first().waitFor();
        assert.equal(
          await page
            .getByText('This page is unavailable to your access role')
            .count(),
          0,
        );
        await screenshot(page, template + '-native-module');

        if (template === 'co-owner' || template === 'studio-manager') {
          await page.goto(origin + '/clients');
          await page.getByRole('button', { name: 'New Client' }).click();
          const dialog = page.getByRole('dialog', { name: 'New Client' });
          await dialog.getByLabel('Client name').fill('Client from ' + name);
          await dialog.getByRole('button', { name: /save/i }).click();
          await page
            .getByRole('heading', { name: 'Client from ' + name })
            .waitFor();
          await page
            .getByRole('button', { name: 'Edit contact details' })
            .click();
          const edit = page.getByRole('dialog', {
            name: 'Edit contact details',
          });
          await edit.getByLabel('Address').fill('Synthetic address');
          await edit.getByRole('button', { name: 'Save contact' }).click();
          // The textarea also matches this text while the write is in flight.
          // Wait for the save to close the dialog before reading the revision.
          await edit.waitFor({ state: 'hidden' });
          await page.getByText('Synthetic address', { exact: true }).waitFor();
          await screenshot(page, template + '-client-edited');
        }
        if (template === 'studio-manager') {
          const workspace = await c.workspaceData.findOne({ _id: 'studio' });
          const contact = workspace!.data.clients.find(
            ({ name }) => name === 'Client from Studio Manager',
          )!;
          assert.equal(contact.address, 'Synthetic address');
          const saved = await page.request.post(
            origin + '/api/workspace/commands',
            {
              headers: { origin },
              data: {
                command: {
                  ...draft,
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
            .getByText(
              'I confirmed that the client accepted this issued revision.',
            )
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
          await page
            .getByRole('heading', { name: 'Sagai', exact: true })
            .waitFor();
          await screenshot(page, 'studio-manager-booking-confirmed');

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
            .getByRole('option', { name: /Sagai|Client from Studio Manager/ })
            .first()
            .click();
          await dialog
            .getByRole('button', { name: 'Professional role', exact: true })
            .click();
          await page
            .getByRole('option', { name: 'Cinematographer', exact: true })
            .click();
          await dialog
            .getByRole('button', { name: 'Create vacancy', exact: true })
            .click();
          await dialog.waitFor({ state: 'hidden' });
          assert.ok(
            await c.workAssignments.findOne({
              'scope.projectId': booking.id,
              status: 'Vacant',
            }),
          );
          await screenshot(page, 'studio-manager-vacancy-created');
        }

        const task = crewTasks.get(template);
        if (job && task) {
          await page.goto(origin + '/delivery/' + job + '?tab=Assignments');
          const dialog = page.getByRole('dialog');
          await page
            .getByRole('button', { name: 'Start editing', exact: true })
            .click();
          await dialog
            .getByRole('button', { name: 'Start editing', exact: true })
            .click();
          await page.getByText('In progress', { exact: true }).waitFor();
          await page
            .getByRole('button', { name: 'Submit work', exact: true })
            .click();
          await dialog
            .getByRole('button', { name: 'Submit work', exact: true })
            .click();
          await page.getByText('Submitted', { exact: true }).waitFor();
          assert.equal(
            (await c.workAssignments.findOne({ _id: task }))?.status,
            'Submitted',
          );
          await screenshot(page, 'video-editor-submitted');
        } else if (task) {
          await page.goto(origin + '/assignments/' + task);
          await page
            .getByRole('button', { name: 'Start work', exact: true })
            .click();
          await page
            .getByRole('button', { name: 'Submit work', exact: true })
            .click();
          await page.getByText('Submitted', { exact: true }).waitFor();
          assert.equal(
            (await c.workAssignments.findOne({ _id: task }))?.status,
            'Submitted',
          );
          await screenshot(page, template + '-submitted');
          if (template === 'freelancer') {
            const unrelated =
              origin + '/assignments/' + crewTasks.get('photographer');
            await page.goto(unrelated);
            await page
              .getByText(/not found/i)
              .first()
              .waitFor();
            assert.equal(
              (
                await page.request.get(
                  unrelated.replace(
                    '/assignments/',
                    '/api/workspace/assignments/',
                  ),
                )
              ).status(),
              404,
            );
          }
        }
        if (template === 'accountant') {
          await page.getByRole('button', { name: /Record payment/ }).click();
          await page
            .getByRole('dialog')
            .getByRole('button', { name: 'Client', exact: true })
            .click();
          await page.getByText('Client from Co-owner', { exact: true }).click();
          const payment = page.getByRole('dialog');
          await payment.getByLabel('Amount (₹)', { exact: true }).fill('250');
          await payment
            .getByRole('button', { name: 'Record payment', exact: true })
            .click();
          await payment.waitFor({ state: 'hidden' });
          const paymentWorkspace = (await c.workspaceData.findOne({
            _id: 'studio',
          }))!;
          const recorded = paymentWorkspace.data.payments.at(-1);
          assert.ok(recorded?.clientId);
          receipt = { id: recorded.id, client: recorded.clientId };
          const blockedRefund = await page.request.post(
            origin + '/api/workspace/billing',
            {
              headers: { origin },
              data: {
                requestId: randomUUID(),
                client: receipt.client,
                revision: paymentWorkspace.revision,
                operation: {
                  type: 'reverse',
                  kind: 'Refund',
                  payment: receipt.id,
                  paise: 100,
                  reason: 'Synthetic refund',
                },
              },
            },
          );
          assert.equal(blockedRefund.status(), 403);
          const exported = await page.request.get(
            origin + '/api/workspace/billing?view=history&export=1',
          );
          assert.equal(exported.status(), 200);
          await screenshot(page, 'accountant-payment-recorded');
        }

        await page.goto(origin + denied);
        await page
          .getByText('This page is unavailable to your access role', {
            exact: true,
          })
          .waitFor();
        const api =
          denied === '/team'
            ? 'team/access-roles'
            : denied === '/clients'
              ? 'clients'
              : denied === '/expenses'
                ? 'billing?view=expenses'
                : denied === '/assignments'
                  ? 'assignments'
                  : denied === '/profit-loss'
                    ? 'reports'
                    : 'billing?view=history';
        assert.equal(
          (await page.request.get(origin + '/api/workspace/' + api)).status(),
          403,
        );
        await page.close();
      });
    }

    const manager = activated.get('studio-manager');
    assert.ok(manager);
    const live = await pageFor(1440, 'light');
    await signIn(live, manager.email, '/assignments');
    await live.getByRole('navigation', { name: 'Studio navigation' }).waitFor();
    await owner.goto(origin + '/team-members/' + manager.id);
    await owner.getByText('Manage Roles & Access', { exact: true }).click();
    await owner
      .getByRole('button', { name: 'Remove role Studio Manager' })
      .click();
    await owner.getByRole('button', { name: 'Choose roles' }).click();
    await owner
      .getByRole('checkbox', { name: 'Freelancer', exact: true })
      .check();
    await owner.keyboard.press('Escape');
    await owner.getByRole('button', { name: 'Review Changes' }).click();
    const change = owner.getByRole('form', { name: 'Review changes' });
    await change.getByLabel('Current password').fill(password);
    await change.getByRole('button', { name: 'Confirm', exact: true }).click();
    await owner.getByText('Assigned Roles', { exact: true }).waitFor();
    await owner.getByText('Freelancer', { exact: true }).waitFor();
    assert.equal(
      (await live.request.get(origin + '/api/workspace/session')).status(),
      401,
    );
    await live.close();

    await t.test(
      'an explicit refund grant records a refund and still denies corrections',
      async () => {
        const accountant = activated.get('accountant');
        assert.ok(accountant && receipt);
        const accounts = await c.users.findOne({
          emailNormalized: accountant.email,
        });
        const base = await c.accessRoles.findOne({
          _id: accounts!.accessRoleId,
        });
        assert.ok(base && base.grants.payments);
        const created = await owner.request.put(
          origin + '/api/workspace/team/access-roles/new',
          {
            headers: { origin },
            data: {
              name: 'Synthetic Refund Reviewer',
              description: '',
              kind: 'role',
              currentPassword: password,
              grants: {
                ...base.grants,
                payments: { ...base.grants.payments, refund: true },
              },
            },
          },
        );
        assert.equal(created.status(), 201, await created.text());
        const assigned = await owner.request.post(
          origin +
            '/api/workspace/team/access-roles/assign/' +
            accountant.email,
          {
            headers: { origin },
            data: {
              roleId: (await created.json()).id,
              currentPassword: password,
            },
          },
        );
        assert.equal(assigned.status(), 204, await assigned.text());
        const page = await pageFor(1440, 'light');
        await signIn(page, accountant.email, '/payments');
        await page
          .getByRole('button', { name: 'Record refund', exact: true })
          .click();
        const dialog = page.getByRole('dialog', { name: 'Reverse payment' });
        await dialog.getByLabel('Amount (₹)', { exact: true }).fill('50');
        await dialog
          .getByLabel('Reason or agreement reference')
          .fill('Synthetic approved refund');
        await dialog
          .getByRole('button', { name: 'Reverse payment', exact: true })
          .click();
        await dialog.waitFor({ state: 'hidden' });
        const ws = (await c.workspaceData.findOne({ _id: 'studio' }))!;
        assert.ok(
          ws.data.payments.some(
            ({ reverses, kind }) =>
              reverses === receipt!.id && kind === 'Refund',
          ),
        );
        await screenshot(page, 'accountant-refund-recorded');
        const correction = await page.request.post(
          origin + '/api/workspace/billing',
          {
            headers: { origin },
            data: {
              requestId: randomUUID(),
              client: receipt.client,
              revision: ws.revision,
              operation: {
                type: 'reverse',
                kind: 'Correction',
                payment: receipt.id,
                paise: 100,
                reason: 'Synthetic correction',
              },
            },
          },
        );
        assert.equal(correction.status(), 403);
        await page.close();
      },
    );

    const pendingId = randomUUID();
    const pendingEmail = 'delivery-lifecycle@iam-access-fix.example.test';
    await c.teamMembers.insertOne({
      _id: pendingId,
      name: 'Synthetic invitation lifecycle',
      type: 'Internal',
      email: pendingEmail,
      phone: '',
      joined: '',
      roles: [],
      skills: [],
      notes: '',
      active: true,
      unavailable: [],
      revision: 1,
    });
    await c.workspaceData.updateOne(
      { _id: 'studio' },
      {
        $push: {
          'data.settings.team': {
            id: pendingId,
            name: 'Synthetic invitation lifecycle',
            role: 'Freelancer',
          },
        },
      },
    );
    await owner.goto(origin + '/team-members/' + pendingId);
    await owner.getByText('Manage Roles & Access', { exact: true }).click();

    await owner.getByRole('button', { name: 'Choose roles' }).click();
    await owner
      .getByRole('checkbox', { name: 'Team Member', exact: true })
      .check();
    await owner.keyboard.press('Escape');
    failDelivery = true;
    await owner.getByRole('button', { name: 'Review Changes' }).click();
    await owner.getByLabel('Current password', { exact: true }).fill(password);
    await owner.getByRole('button', { name: 'Confirm', exact: true }).click();
    await owner.getByText(/^Delivery failed · Expires/).waitFor();
    failDelivery = false;
    await owner.getByRole('button', { name: 'Resend invitation' }).click();
    await owner
      .getByText(/^Accepted by the email provider · Expires/)
      .waitFor();
    const old = mailbox.get(pendingEmail);
    await owner.getByRole('button', { name: 'Manage Roles & Access' }).click();
    await owner
      .getByRole('button', { name: 'Remove role Team Member' })
      .click();
    await owner.getByRole('button', { name: 'Choose roles' }).click();
    await owner
      .getByRole('checkbox', { name: 'Photographer', exact: true })
      .check();
    await owner.keyboard.press('Escape');
    await owner.getByRole('button', { name: 'Review Changes' }).click();
    await owner.getByLabel('Current password', { exact: true }).fill(password);
    await owner.getByRole('button', { name: 'Confirm', exact: true }).click();
    await owner.getByText('Assigned Roles', { exact: true }).waitFor();
    await owner.getByText('Photographer', { exact: true }).waitFor();
    assert.notEqual(mailbox.get(pendingEmail), old);
    const retired = await owner.request.post(
      origin + '/api/workspace/access/invite/verify',
      {
        headers: { origin },
        data: { token: old },
      },
    );
    assert.equal(retired.status(), 410);
    await c.workspaceInvitations.updateOne(
      { email: pendingEmail, status: 'pending' },
      { $set: { expiresAt: new Date(0) } },
    );
    await owner.reload();
    await owner.getByText('Invitation expired', { exact: true }).waitFor();
  },
);
