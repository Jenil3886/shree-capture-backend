import sharp from 'sharp';
import { sampleDefaults } from './estimateDefaultsFixture.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, event, draft } from './crewFixture.js';
import { hashPassword } from '../server/modules/auth/password.js';
import type { AccessRole } from '../server/modules/iam/iamRoles.js';

const {
  STUDIO_TEST_ROOT: root,
  STUDIO_TEST_DIST: dist,
  STUDIO_TEST_PORTFOLIO_URL: configuredPortfolio,
  STUDIO_TEST_CHROME: chrome,
  STUDIO_TEST_ARTIFACTS: artifacts,
  IAM_TEST_MONGODB_URI: mongo,
} = process.env;

test(
  'custom users run authorized native Studio workflows',
  {
    skip: !root || !chrome || !mongo,
  },
  async (t) => {
    assert.match(mongo!, /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/);
    const uploads: string[] = [];
    const discarded: string[] = [];
    const mediaFixture: { revokeDuringUpload?: () => Promise<void> } = {};
    const { c, origin, password } = await fixture(
      t,
      dist || join(root!, 'dist'),
      undefined,
      undefined,
      {
        storage: {
          async upload(_bytes, id) {
            uploads.push(id);
            await mediaFixture.revokeDuringUpload?.();
            return {
              src: 'https://cdn.example.test/' + id + '.webp',
              width: 8,
              height: 8,
            };
          },
          async remove(id) {
            discarded.push(id);
          },
        },
      },
    );
    const passwordHash = await hashPassword(password);
    const { chromium } = await import(
      join(root!, 'node_modules/playwright-core/index.mjs')
    );
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());

    async function addUser(name: string, grants: AccessRole['grants']) {
      const memberId = randomUUID();
      const roleId = randomUUID();
      const email = name.toLowerCase() + '@iam.example.test';
      await c.accessRoles.insertOne({
        _id: roleId,
        name,
        grants,
        description: '',
        kind: 'role',
        revision: 1,
        archived: false,
      });
      await c.teamMembers.insertOne({
        _id: memberId,
        name,
        type: 'Internal',
        phone: '',
        email,
        joined: '',
        roles: [],
        skills: [],
        notes: '',
        unavailable: [],
        active: true,
        revision: 1,
      });
      await c.users.insertOne({
        _id: email,
        emailNormalized: email,
        memberId,
        accessRoleId: roleId,
        role: 'custom',
        status: 'active',
        passwordHash,
        revision: 1,
        createdAt: new Date(),
      });
      return { memberId, email };
    }

    const ownShoots = { scope: 'own', edit: true, export: false } as const;
    const assignedCalendar = { scope: 'assigned', export: false } as const;
    const photographer = await addUser('Photographer', {
      assignments: ownShoots,
      calendar: assignedCalendar,
      dashboard: { scope: 'assigned', export: false },
      members: { scope: 'own', details: true, edit: true, export: false },
      'team-payments': { scope: 'own', details: true, export: false },
    });
    const cinematographer = await addUser('Cinematographer', {
      assignments: ownShoots,
      calendar: assignedCalendar,
    });
    const editor = await addUser('Editor', {
      delivery: { scope: 'assigned', edit: true, export: false },
      payments: { scope: 'assigned', details: true, export: false },
    });
    const manager = await addUser('Manager', {
      calendar: { scope: 'all', export: false },
      media: { scope: 'all', export: false },
      estimates: { scope: 'all', list: true, export: false },
      bookings: { scope: 'all', list: true, export: false },
      clients: { scope: 'all', create: true, export: false },
      enquiries: {
        scope: 'all',
        details: true,
        create: true,
        followup: true,
        export: false,
      },
    });
    const coordinator = await addUser('Coordinator', {
      assignments: {
        scope: 'all',
        details: true,
        plan: true,
        allocate: true,
        approve: true,
        cancel: true,
        export: false,
      },
      calendar: {
        scope: 'all',
        create: true,
        schedule: true,
        release: true,
        export: false,
      },
      delivery: {
        scope: 'all',
        details: true,
        create: true,
        plan: true,
        allocate: true,
        approve: true,
        cancel: true,
        deliver: true,
        export: false,
      },
      clients: { scope: 'all', export: false },
      members: {
        scope: 'all',
        details: true,
        create: true,
        edit: true,
        export: false,
      },
    });
    await c.workspaceData.updateOne(
      { _id: 'studio' },
      {
        $push: {
          'data.settings.team': {
            id: photographer.memberId,
            name: 'Photographer',
            role: 'Freelancer',
          },
        },
      },
    );
    const salesManager = await addUser('SalesManager', {
      clients: { scope: 'all', create: true, edit: true, export: false },
      estimates: {
        scope: 'all',
        list: true,
        details: true,
        create: true,
        revise: true,
        issue: true,
        accept: true,
        export: false,
      },
      bookings: {
        scope: 'all',
        list: true,
        details: true,
        convert: true,
        schedule: true,
        cancel: true,
        coverage: true,
        complete: true,
        export: false,
      },
    });
    await sampleDefaults(c);
    const accountant = await addUser('Accountant', {
      expenses: { scope: 'all', export: false },
      'profit-loss': { scope: 'all', export: false },
      'activity-log': { scope: 'own', export: false },
      documents: { scope: 'all', export: false },
    });

    const treasurer = await addUser('Treasurer', {
      payments: { scope: 'all', details: true, create: true, export: false },
      expenses: { scope: 'all', create: true, pay: true, export: false },
      'team-payments': {
        scope: 'all',
        details: true,
        pay: true,
        export: false,
      },
      'profit-loss': { scope: 'all', details: true, export: false },
      documents: { scope: 'all', details: true, export: false },
    });

    const mediaEditor = await addUser('MediaEditor', {
      media: { scope: 'all', edit: true, manage: true, export: false },
    });
    const upcomingDate = new Date(Date.now() + 30 * 86400_000)
      .toISOString()
      .slice(0, 10);
    const contactId = randomUUID();
    const photoShoot = randomUUID();
    const filmShoot = randomUUID();
    const photoTask = randomUUID();
    const filmTask = randomUUID();
    await c.workspaceData.updateOne(
      { _id: 'studio' },
      {
        $push: {
          'data.clients': {
            id: contactId,
            name: 'Synthetic couple',
            phone: '555-0100',
            address: 'Surat',
            couple: '',
          },
          'data.shoots': {
            $each: [
              {
                ...event,
                id: photoShoot,
                name: 'Portrait coverage',
                date: upcomingDate,
                crew: [],
                clientId: '',
              },
              {
                ...event,
                id: filmShoot,
                name: 'Film coverage',
                date: upcomingDate,
                crew: [],
                clientId: '',
              },
            ],
          },
        },
      },
    );
    const jobId = randomUUID();
    const output = randomUUID();
    const editTask = randomUUID();
    await c.editingJobs.insertOne({
      _id: jobId,
      ref: 'ED-NATIVE',
      amount: 3210,
      clientId: contactId,
      name: 'Wedding highlight',
      brief: '',
      external: '',
      priority: 'Normal',
      due: event.date,
      created: event.date,
      revision: 0,
      state: 'Active',
      history: [],
      outputs: [
        {
          id: output,
          name: 'Highlight film',
          service: 'Video',
          quantity: 1,
          unit: 'video',
          start: '',
          due: event.date,
          instructions: '',
          files: [],
          batches: [],
        },
      ],
    });
    const base = {
      revision: 1,
      leadMinutes: 0,
      responsibilities: '',
      notes: 'Private notes',
      status: 'Confirmed' as const,
      history: [],
    };
    const shootWork = (
      task: string,
      project: string,
      name: string,
      memberId: string,
    ) => ({
      ...base,
      _id: task,
      scope: { kind: 'shoot' as const, projectId: project },
      project: name,
      role: name,
      memberId,
      intervals: [
        {
          eventId: project,
          name,
          venue: event.venue,
          start: event.date + 'T09:00',
          end: event.date + 'T13:00',
          report: event.date + 'T09:00',
          allDay: false,
        },
      ],
    });
    await c.workAssignments.insertMany([
      shootWork(
        photoTask,
        photoShoot,
        'Portrait coverage',
        photographer.memberId,
      ),
      shootWork(filmTask, filmShoot, 'Film coverage', cinematographer.memberId),
      {
        ...base,
        _id: editTask,
        scope: { kind: 'editing', projectId: jobId, eventId: output },
        project: 'Wedding highlight',
        role: 'Editing',
        memberId: editor.memberId,
        intervals: [],
        editing: {
          name: 'Highlight film',
          unit: 'video',
          quantity: 1,
          due: event.date,
          submitted: 0,
          accepted: 0,
        },
      },
    ]);

    async function signIn(email: string, path: string, width = 1440) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
      });
      page.setDefaultTimeout(10_000);
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort(),
      );
      await page.addInitScript(
        (dark: boolean) =>
          localStorage.setItem('studio-appearance', dark ? 'dark' : 'light'),
        width < 768,
      );
      await page.goto(origin + path);
      await page.locator('input[name=email]').fill(email);
      await page.locator('input[name=password]').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      return page;
    }
    const shot = (page: Awaited<ReturnType<typeof signIn>>, name: string) =>
      artifacts &&
      page.screenshot({
        path: join(artifacts, name + '.png'),
        animations: 'disabled',
      });

    for (const [actor, task, ownEvent, otherEvent, otherTask, width] of [
      [photographer, photoTask, photoShoot, filmShoot, filmTask, 1440],
      [cinematographer, filmTask, filmShoot, photoShoot, photoTask, 390],
    ] as const) {
      const page = await signIn(actor.email, '/assignments/' + task, width);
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
      assert.equal(
        await page
          .getByRole('button', { name: 'Mark complete', exact: true })
          .count(),
        0,
      );
      assert.equal(
        (
          await page.request.get(
            origin + '/api/workspace/assignments/' + otherTask,
          )
        ).status(),
        404,
      );
      assert.equal(
        (
          await page.request.get(
            origin + '/api/workspace/operations/calendar?id=' + otherEvent,
          )
        ).status(),
        404,
      );
      await page.goto(origin + '/calendar/' + ownEvent);
      await page.getByRole('link', { name: 'Open Directions' }).waitFor();
      await shot(page, 'iam-native-shoot-' + width);
      await page.close();
    }

    const dashboard = await signIn(photographer.email, '/dashboard');
    await dashboard.getByRole('link', { name: 'Portrait coverage' }).waitFor();
    assert.equal(
      await dashboard.getByText('Film coverage', { exact: true }).count(),
      0,
    );
    assert.equal(await dashboard.getByText('Received this month').count(), 0);
    await dashboard.close();

    const editing = await signIn(
      editor.email,
      '/delivery/' + jobId + '?tab=Assignments',
      390,
    );
    await editing
      .getByRole('button', { name: 'Start editing', exact: true })
      .click();
    const dialog = editing.getByRole('dialog');
    await dialog
      .getByRole('button', { name: 'Start editing', exact: true })
      .click();
    await editing.getByText('In progress', { exact: true }).waitFor();
    await editing
      .getByRole('button', { name: 'Submit work', exact: true })
      .click();
    await dialog
      .getByRole('button', { name: 'Submit work', exact: true })
      .click();
    await editing.getByText('Submitted', { exact: true }).waitFor();
    assert.equal(
      (await c.workAssignments.findOne({ _id: editTask }))?.status,
      'Submitted',
    );
    await shot(editing, 'iam-native-editing-390');
    await editing.close();

    const profile = await signIn(
      photographer.email,
      '/team-members/' + photographer.memberId,
      390,
    );
    await profile.getByRole('button', { name: 'Edit Profile' }).click();
    await profile.getByRole('dialog').getByLabel('Phone').fill('555-0112');
    await profile
      .getByRole('dialog')
      .getByRole('button', { name: /save/i })
      .click();
    await profile.getByText('555-0112', { exact: true }).waitFor();
    const memberList = await profile.request.get(
      origin + '/api/workspace/members',
    );
    assert.equal(memberList.status(), 200);
    assert.deepEqual(
      (await memberList.json()).items.map(
        (member: { id: string }) => member.id,
      ),
      [photographer.memberId],
    );
    assert.equal(
      (
        await profile.request.get(
          origin + '/api/workspace/members/' + cinematographer.memberId,
        )
      ).status(),
      403,
    );
    await shot(profile, 'iam-own-profile-390');
    await profile.close();

    const coordinating = await signIn(
      coordinator.email,
      '/delivery/' + jobId + '?tab=Assignments',
      1280,
    );
    await coordinating
      .getByRole('heading', { name: 'Wedding highlight' })
      .waitFor();
    const editingQueue = await coordinating.request.get(
      origin + '/api/workspace/editing',
    );
    assert.equal(editingQueue.status(), 200, await editingQueue.text());
    const queue = await editingQueue.json();
    const queuedJob = queue.items.find(
      (item: { id: string }) => item.id === jobId,
    );
    assert.ok(queuedJob);
    assert.equal(queuedJob.amount, undefined);
    const jobResponse = await coordinating.request.get(
      origin + '/api/workspace/editing/' + jobId,
    );
    assert.equal(jobResponse.status(), 200);
    assert.equal((await jobResponse.json()).amount, undefined);
    await coordinating
      .getByRole('button', { name: 'Accept work', exact: true })
      .click();
    await coordinating
      .getByRole('dialog')
      .getByRole('button', { name: 'Accept work', exact: true })
      .click();
    await coordinating.getByText('Completed', { exact: true }).waitFor();
    await coordinating
      .getByRole('button', { name: 'Reviews & Revisions' })
      .click();
    await coordinating
      .getByRole('button', { name: 'Record client approval' })
      .click();
    await coordinating
      .getByRole('dialog')
      .getByLabel('Approved by')
      .fill('Synthetic approver');
    await coordinating
      .getByRole('dialog')
      .getByLabel('Method')
      .fill('Review call');
    await coordinating
      .getByRole('dialog')
      .getByRole('button', { name: 'Record client approval' })
      .click();
    await coordinating.getByText(/^Approved by Synthetic approver/).waitFor();
    await coordinating
      .getByRole('button', { name: 'Delivery', exact: true })
      .click();
    await coordinating.getByRole('button', { name: 'Record delivery' }).click();
    await coordinating
      .getByRole('dialog')
      .getByLabel('Recipient')
      .fill('Synthetic recipient');
    await coordinating
      .getByRole('dialog')
      .getByLabel('Or document offline handoff')
      .fill('In-person copy');
    await coordinating
      .getByRole('dialog')
      .getByRole('button', { name: 'Record delivery' })
      .click();
    await coordinating.getByText(/^Delivered to Synthetic recipient/).waitFor();
    assert.equal(
      await coordinating
        .getByRole('button', { name: 'Billing', exact: true })
        .count(),
      0,
    );
    await shot(coordinating, 'iam-editing-handoff-1280');

    const asCoordinator = (path: string, body: object) =>
      coordinating.request.post(origin + '/api/workspace/' + path, {
        headers: { origin },
        data: body,
      });
    const assignment = await c.workAssignments.findOne({ _id: photoTask });
    const completed = await asCoordinator('assignments', {
      requestId: randomUUID(),
      operation: {
        type: 'advance',
        id: photoTask,
        revision: assignment?.revision,
        status: 'Completed',
      },
    });
    assert.equal(completed.status(), 200, await completed.text());
    const privateEditing = await coordinating.request.get(
      origin + '/api/workspace/assignments/' + editTask,
    );
    assert.equal(privateEditing.status(), 404);
    await coordinating.goto(origin + '/calendar/' + filmShoot);
    await coordinating.getByRole('button', { name: 'Reschedule' }).click();
    await coordinating
      .getByRole('dialog', { name: 'Reschedule shoot' })
      .waitFor();
    await coordinating.goto(origin + '/calendar');
    await coordinating.getByRole('button', { name: 'Add Shoot' }).click();
    await coordinating.getByRole('dialog', { name: 'Add Shoot' }).waitFor();
    assert.equal(
      (
        await coordinating.request.get(
          origin + '/api/workspace/clients/options',
        )
      ).status(),
      200,
    );
    assert.equal(
      (
        await asCoordinator('members/' + photographer.memberId + '/access', {})
      ).status(),
      403,
    );
    assert.equal(
      (
        await asCoordinator('editing', {
          requestId: randomUUID(),
          operation: { type: 'terms', id: jobId, revision: 0, amount: 1 },
        })
      ).status(),
      403,
    );
    const workspace = await c.workspaceData.findOne({ _id: 'studio' });
    const createShoot = await asCoordinator('commands', {
      requestId: randomUUID(),
      revision: workspace?.revision,
      command: {
        type: 'shoot.create',
        clientId: contactId,
        event: {
          ...event,
          name: 'Delegated calendar event',
          date: upcomingDate,
        },
      },
    });
    assert.equal(createShoot.status(), 200, await createShoot.text());
    const createdShoot = (await createShoot.json()).result.id;
    await coordinating.goto(origin + '/calendar/' + createdShoot);
    await coordinating
      .getByRole('heading', { name: 'Delegated calendar event' })
      .waitFor();
    const vacancy = await asCoordinator('assignments', {
      requestId: randomUUID(),
      operation: {
        type: 'create',
        scope: { kind: 'shoot', projectId: createdShoot },
        role: 'Photography',
        leadMinutes: 0,
      },
    });
    assert.equal(vacancy.status(), 200, await vacancy.text());
    await coordinating.goto(
      origin + '/assignments/' + (await vacancy.json()).id,
    );
    await coordinating.getByText('Vacant', { exact: true }).first().waitFor();
    const addMember = await asCoordinator('members', {
      name: 'Operational collaborator',
      type: 'Freelancer',
      phone: '',
      email: '',
      joined: '',
      roles: [],
      skills: [],
      active: true,
      notes: '',
      unavailable: [],
      revision: 0,
    });
    assert.equal(addMember.status(), 201, await addMember.text());
    const createdMember = (await addMember.json()).id;
    await coordinating.goto(origin + '/team-members/' + createdMember);
    await coordinating
      .getByRole('heading', { name: 'Operational collaborator' })
      .waitFor();
    assert.equal(
      await coordinating
        .getByText('Enable Studio access', { exact: true })
        .count(),
      0,
    );
    await coordinating.close();

    const managing = await signIn(
      manager.email,
      '/calendar/' + filmShoot,
      1440,
    );
    await managing.getByRole('heading', { name: 'Film coverage' }).waitFor();
    await managing.goto(origin + '/media');
    await managing.getByText('29 of 29 placements').waitFor();
    assert.equal(
      await managing
        .getByRole('link', { name: /open portfolio editor/i })
        .count(),
      0,
    );
    await managing.goto(origin + '/clients');
    await managing.getByRole('link', { name: /Synthetic couple/ }).click();
    await managing
      .getByRole('heading', { name: 'Synthetic couple', exact: true })
      .waitFor();
    await managing.getByText('555-0100').waitFor();
    assert.equal(
      await managing.getByRole('heading', { name: /booking history/i }).count(),
      0,
    );
    await managing.goto(origin + '/clients');
    await managing.getByRole('button', { name: 'New Client' }).click();
    await managing
      .getByLabel('Client name', { exact: true })
      .fill('Created through Studio');
    await managing.getByRole('button', { name: 'Save Client' }).click();
    await managing
      .getByRole('heading', { name: 'Created through Studio', exact: true })
      .waitFor();
    await managing.goto(origin + '/enquiries');
    await managing.getByRole('button', { name: /log manual enquiry/i }).click();
    await managing
      .getByLabel('Client name', { exact: true })
      .fill('New enquiry client');
    await managing
      .getByLabel('Mobile number', { exact: true })
      .fill('9876543210');
    await managing
      .getByRole('button', { name: 'Enquiry source', exact: true })
      .click();
    await managing.getByRole('option', { name: 'Phone', exact: true }).click();
    await managing
      .getByLabel('Requested shoot', { exact: true })
      .fill('Synthetic reception enquiry');
    const date = managing.getByLabel('Next follow-up date', { exact: true });
    await date.press('Enter');
    await managing
      .locator('.control-popup:popover-open')
      .getByRole('button', { name: 'Today', exact: true })
      .click();
    await managing
      .getByRole('button', { name: 'Save Enquiry', exact: true })
      .click();
    const leadRow = managing
      .getByRole('row')
      .filter({ hasText: 'Synthetic reception enquiry' });
    await leadRow.waitFor();
    await leadRow.getByRole('button', { name: 'Update Follow-up' }).click();
    await managing.getByLabel('Follow-up note').fill('Confirmed the callback');
    await managing.getByRole('button', { name: 'Save Follow-up' }).click();
    await leadRow.getByText('Confirmed the callback').waitFor();
    assert.equal(
      await leadRow.getByRole('link', { name: 'Create Estimate' }).count(),
      0,
    );
    const lead = (await c.workspaceData.findOne({
      _id: 'studio',
    }))!.data.leads.find(
      (item) => item.request === 'Synthetic reception enquiry',
    );
    assert.equal(lead?.followupNote, 'Confirmed the callback');
    const commandPath = origin + '/api/workspace/commands';
    const followup = {
      requestId: randomUUID(),
      revision: (await c.workspaceData.findOne({ _id: 'studio' }))!.revision,
      command: {
        type: 'lead.followup',
        id: lead!.id,
        followup: '2027-02-01',
        note: 'Replay guarded',
      },
    };
    const post = (data: unknown) =>
      managing.request.post(commandPath, {
        headers: { Origin: origin },
        data,
      });
    const first = await post(followup);
    assert.equal(first.status(), 200);
    const replay = await post(followup);
    assert.equal(replay.status(), 200);
    assert.deepEqual(await replay.json(), await first.json());
    const conflicting = await post({
      ...followup,
      command: { ...followup.command, note: 'Changed receipt' },
    });
    assert.equal(conflicting.status(), 409);
    assert.equal(
      await c.workspaceAudit.countDocuments({
        operationId: followup.requestId,
      }),
      1,
    );
    assert.equal(
      (
        await post({
          ...followup,
          command: { type: 'quote.issue', id: lead!.id, version: 1 },
        })
      ).status(),
      403,
    );
    assert.equal(
      (
        await managing.request.get(
          origin + '/api/workspace/sales/enquiries?lead=' + randomUUID(),
        )
      ).status(),
      404,
    );
    await shot(managing, 'iam-native-enquiries-1440');
    await managing.goto(origin + '/estimates');
    await managing
      .getByRole('heading', { name: 'Estimates', exact: true })
      .waitFor();
    assert.equal(
      await managing.getByRole('link', { name: 'New Estimate' }).count(),
      0,
    );
    await managing.goto(origin + '/bookings');
    await managing
      .getByRole('heading', { name: 'Bookings', exact: true })
      .waitFor();
    assert.equal(
      await managing.getByRole('link', { name: 'New Estimate' }).count(),
      0,
    );
    await managing.goto(origin + '/estimates/new');
    await managing
      .getByText('This page is unavailable to your access role')
      .waitFor();
    await managing.close();

    const sales = await signIn(salesManager.email, '/estimates');
    await sales
      .getByRole('heading', { name: 'Estimates', exact: true })
      .waitFor();
    await sales
      .getByRole('link', { name: 'New Estimate', exact: true })
      .click();
    await sales.getByLabel('Client name', { exact: true }).waitFor();
    async function sale(command: object, expected = 200) {
      const checkpoint = await c.workspaceData.findOne({ _id: 'studio' });
      const response = await sales.request.post(
        origin + '/api/workspace/commands',
        {
          headers: { Origin: origin },
          data: {
            requestId: randomUUID(),
            revision: checkpoint!.revision,
            command,
          },
        },
      );
      const body = await response.json();
      assert.equal(response.status(), expected, JSON.stringify(body));
      return body.result?.id as string | undefined;
    }
    const estimateId = await sale(draft);
    assert.ok(estimateId);
    const before = (await c.workspaceData.findOne({ _id: 'studio' }))!.data;
    const currentQuote = before.quotes.find((row) => row.id === estimateId)!;
    await sale(
      {
        ...draft,
        id: estimateId,
        baseVersion: 1,
        clientId: contactId,
        version: { ...draft.version, change: 'Invalid client swap' },
      },
      422,
    );
    await sale({
      ...draft,
      id: estimateId,
      baseVersion: 1,
      clientId: currentQuote.clientId,
      version: { ...draft.version, change: 'Updated scope' },
    });
    await sale(
      {
        type: 'quote.accept',
        id: estimateId,
        version: 2,
        clientAccepted: true,
      },
      403,
    );
    await sales.goto(origin + '/estimates/' + estimateId);
    await sales
      .getByRole('button', { name: 'Issue Estimate', exact: true })
      .click();
    await sales
      .getByRole('button', { name: 'Record Client Acceptance', exact: true })
      .click();
    await sales
      .getByText('I confirmed that the client accepted this issued revision.')
      .click();
    await sales
      .getByRole('dialog')
      .getByRole('button', { name: 'Record Client Acceptance', exact: true })
      .click();
    await sales
      .getByRole('button', { name: 'Confirm Booking', exact: true })
      .click();
    await sales
      .getByRole('dialog')
      .getByRole('button', { name: 'Confirm Booking', exact: true })
      .click();
    await sales.getByRole('heading', { name: 'Sagai', exact: true }).waitFor();
    assert.equal(
      await sales.getByText('Amount / Balance Due', { exact: true }).count(),
      0,
    );
    const result = (await c.workspaceData.findOne({ _id: 'studio' }))!.data;
    const booking = result.bookings.find(
      (record) => record.estimateId === estimateId,
    );
    assert.ok(booking);
    assert.equal(
      result.documents.filter((record) => record.estimateId === estimateId)
        .length,
      2,
    );
    assert.equal(
      (
        await sales.request.get(
          origin +
            '/api/workspace/sales/bookings/' +
            booking.id +
            '?tab=payments',
        )
      ).status(),
      403,
    );
    await sale({
      type: 'booking.change',
      id: booking.id,
      reason: 'Scope review',
      change: {
        kind: 'coverage',
        eventId: booking.events[0].id,
        coverage: ['Photography'],
      },
    });
    await sale({ type: 'booking.complete', id: booking.id }, 422);
    await sales.goto(origin + '/bookings/' + booking.id);
    await sales
      .getByRole('button', { name: 'Cancel Booking', exact: true })
      .click();
    await sales
      .getByRole('dialog')
      .getByLabel('Reason')
      .fill('Client cancelled the event');
    await sales
      .getByRole('dialog')
      .getByRole('button', { name: /cancel booking/i })
      .click();
    await sales.getByText('Cancelled', { exact: true }).waitFor();
    await shot(sales, 'iam-legacy-booking-1440');
    await sales.close();

    const accounts = await signIn(accountant.email, '/expenses', 1440);
    await accounts
      .getByRole('heading', { name: 'Expenses', exact: true })
      .waitFor();
    assert.equal(
      await accounts.getByRole('button', { name: 'Add Expense' }).count(),
      0,
    );
    await accounts.goto(origin + '/profit-loss');
    await accounts
      .getByRole('heading', { name: 'Profit & Loss', exact: true })
      .waitFor();
    await shot(accounts, 'iam-native-finance-1440');
    await accounts.goto(origin + '/documents');
    await accounts
      .getByRole('heading', { name: 'Document register', exact: true })
      .waitFor();
    await accounts.getByText(/Booking Order Form/).waitFor();
    assert.equal(await accounts.locator('a[href^="/documents/"]').count(), 0);
    await accounts.goto(origin + '/activity-log');
    await accounts
      .getByText('Review security activity for your account.')
      .waitFor();
    assert.equal(
      (
        await accounts.request.get(
          origin + '/api/workspace/billing?view=history',
        )
      ).status(),
      403,
    );
    await accounts.goto(origin + '/payments');
    await accounts
      .getByText('This page is unavailable to your access role')
      .waitFor();
    await accounts.close();

    const finance = await signIn(treasurer.email, '/payments');
    await finance
      .getByRole('heading', { name: 'Payments & Outstanding' })
      .waitFor();
    await finance.getByRole('button', { name: /record payment/i }).click();
    await finance
      .getByRole('dialog')
      .getByRole('button', { name: 'Client', exact: true })
      .click();
    await finance.getByText('Synthetic couple', { exact: true }).waitFor();
    const finGet = (path: string) =>
      finance.request.get(origin + '/api/workspace/' + path);
    const finPost = (path: string, data: object) =>
      finance.request.post(origin + '/api/workspace/' + path, {
        headers: { origin },
        data,
      });
    const today = new Date().toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    async function collect(
      reference: string,
      splits: { project: string; paise: number }[],
    ) {
      const history = await finGet('billing?view=history');
      const result = await finPost('billing', {
        client: contactId,
        requestId: randomUUID(),
        revision: (await history.json()).revision,
        operation: {
          type: 'collect',
          paise: 80000,
          date: today,
          mode: 'Cash',
          note: '',
          reference,
          splits,
        },
      });
      assert.equal(result.status(), 200, await result.text());
    }
    await collect('SC-IAM-ASSIGNED-RECEIPT', [
      { project: jobId, paise: 80000 },
    ]);
    await collect('SC-IAM-UNALLOCATED-RECEIPT', []);
    const ledger = await finGet('billing?view=history');
    const books = await ledger.json();
    assert.equal(
      books.payments.filter((row: { reference: string }) =>
        row.reference?.startsWith('SC-IAM-'),
      ).length,
      2,
    );
    assert.equal(
      (
        await finPost('billing', {
          client: contactId,
          requestId: randomUUID(),
          revision: books.revision,
          operation: {
            type: 'allocate',
            payment: books.payments[0].id,
            splits: [{ project: jobId, paise: 1 }],
          },
        })
      ).status(),
      403,
    );

    await finance.goto(origin + '/expenses');
    await finance.getByRole('button', { name: 'Add Expense' }).click();
    await finance
      .getByRole('dialog')
      .getByLabel('Vendor name')
      .fill('IAM Synthetic vendor');
    await finance.getByRole('dialog').getByLabel('Total cost (₹)').fill('250');
    await finance
      .getByRole('dialog')
      .getByRole('button', { name: 'Save Expense' })
      .click();
    await finance
      .getByRole('row')
      .filter({ hasText: 'IAM Synthetic vendor' })
      .waitFor();
    await finance
      .getByRole('row')
      .filter({ hasText: 'IAM Synthetic vendor' })
      .getByRole('button', { name: 'Pay Vendor' })
      .click();
    await finance.getByRole('dialog').getByLabel('Amount (₹)').fill('250');
    await finance
      .getByRole('dialog')
      .getByRole('button', { name: 'Save Vendor Payment' })
      .click();
    await finance
      .getByRole('row')
      .filter({ hasText: 'IAM Synthetic vendor' })
      .getByRole('button', { name: 'Pay Vendor' })
      .waitFor({ state: 'hidden' });
    const savedExpense = (
      await c.workspaceData.findOne({ _id: 'studio' })
    )?.data.expenses.find(
      (expense) => expense.vendor === 'IAM Synthetic vendor',
    );
    assert.equal(savedExpense?.transactions[0]?.amount, 250);

    await finance.goto(origin + '/team-payments');
    await finance.getByRole('heading', { name: 'Team Payments' }).waitFor();
    const teamLedger = await finGet('team-payments?view=list');
    assert.equal(teamLedger.status(), 200);
    const teamVersion = (await teamLedger.json()).version;
    const disbursement = await finPost('team-payments', {
      member: photographer.memberId,
      requestId: randomUUID(),
      version: teamVersion,
      operation: {
        type: 'pay',
        date: today,
        amount: 11500,
        mode: 'Cash',
        reference: 'SC-IAM-TEAM-ADVANCE',
        lines: [],
        advance: true,
      },
    });
    assert.equal(disbursement.status(), 200, await disbursement.text());
    await finance.goto(origin + '/profit-loss');
    await finance.getByRole('heading', { name: 'Profit & Loss' }).waitFor();
    const reportResult = await finGet('reports?view=summary');
    assert.equal(reportResult.status(), 200);
    assert.equal((await finGet('reports?view=summary&export=1')).status(), 403);
    assert.equal(
      (await finGet('billing?view=expenses&export=1')).status(),
      403,
    );
    await shot(finance, 'iam-finance-integrated-1440');
    await finance.goto(origin + '/documents');
    await finance.locator('a[href^="/documents/"]').first().click();
    await finance
      .locator('.print-hidden')
      .getByRole('link', { name: 'Document register' })
      .waitFor();
    assert.equal(
      await finance.getByRole('button', { name: 'Print / Save PDF' }).count(),
      0,
    );
    const preview = await finance.request.get(
      origin +
        '/api/workspace' +
        new URL(finance.url()).pathname +
        '?view=preview',
    );
    assert.equal(preview.status(), 200);
    await shot(finance, 'iam-document-preview-1440');
    const raw = await finance.request.get(
      origin + '/api/workspace' + new URL(finance.url()).pathname,
    );
    assert.equal(raw.status(), 403);
    await finance.close();

    const assignedFinance = await signIn(editor.email, '/payments', 390);
    await assignedFinance
      .getByRole('heading', { name: 'Payments & Outstanding' })
      .waitFor();
    const assignedHistory = await assignedFinance.request.get(
      origin + '/api/workspace/billing?view=history',
    );
    assert.equal(assignedHistory.status(), 200);
    const selectedReceipts = (await assignedHistory.json()).payments;
    assert.equal(selectedReceipts.length, 1);
    assert.equal(selectedReceipts[0].amount, 800);
    assert.equal(selectedReceipts[0].reference, undefined);
    assert.equal(selectedReceipts[0].available, 0);
    await assignedFinance.close();

    const ownTeamPay = await signIn(photographer.email, '/team-payments', 390);
    await ownTeamPay.getByRole('heading', { name: 'Team Payments' }).waitFor();
    const ownLedger = await ownTeamPay.request.get(
      origin + '/api/workspace/team-payments?view=list&tab=Payment+history',
    );
    assert.equal(ownLedger.status(), 200);
    const ownPayments = (await ownLedger.json()).payments;
    assert.equal(ownPayments.length, 1);
    assert.equal(ownPayments[0].amount, 11500);
    assert.equal(ownPayments[0].reference, '');
    assert.equal(
      (
        await ownTeamPay.request.get(
          origin +
            '/api/workspace/team-payments?view=list&member=' +
            editor.memberId,
        )
      ).status(),
      404,
    );
    await ownTeamPay.close();

    const media = await signIn(mediaEditor.email, '/media');
    await media.getByText('29 of 29 placements').waitFor();
    if (configuredPortfolio) {
      const editorLink = media.getByRole('link', {
        name: /open portfolio editor/i,
      });
      await editorLink.waitFor();
      assert.equal(
        await editorLink.getAttribute('href'),
        new URL('?edit=1', configuredPortfolio).href,
      );
    }
    const portfolio = await media.request.get(origin + '/api/studio/session');
    assert.equal(portfolio.status(), 200);
    assert.equal((await portfolio.json()).role, 'portfolio-editor');
    const studioIdentity = await media.request.get(
      origin + '/api/workspace/session',
    );
    assert.equal((await studioIdentity.json()).role, 'custom');
    const catalogue = await media.request.get(origin + '/api/photos');
    const initial = (await catalogue.json())[0];
    const photo = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#663399' },
    })
      .png()
      .toBuffer();
    const uploadPhoto = (page: typeof media, revision: number) =>
      page.request.put(origin + '/api/photos/' + initial.id, {
        headers: { origin },
        multipart: {
          alt: 'Synthetic IAM replacement',
          crop: 'bottom',
          revision: String(revision),
          photo: {
            name: 'synthetic.png',
            mimeType: 'image/png',
            buffer: photo,
          },
        },
      });
    const replaced = await uploadPhoto(media, initial.revision);
    assert.equal(replaced.status(), 200, await replaced.text());
    assert.equal((await replaced.json()).crop, 'bottom');
    assert.equal((await uploadPhoto(media, initial.revision)).status(), 409);
    assert.equal(uploads.length, 1);
    const observer = await signIn(manager.email, '/media', 390);
    await observer.getByText('29 of 29 placements').waitFor();
    assert.equal(
      (await uploadPhoto(observer, initial.revision + 1)).status(),
      403,
    );
    assert.equal(
      (await observer.request.get(origin + '/api/studio/session')).status(),
      403,
    );
    await observer.close();
    const mediaAccount = await c.users.findOne({ _id: mediaEditor.email });
    mediaFixture.revokeDuringUpload = async () => {
      await c.accessRoles.updateOne(
        { _id: mediaAccount!.accessRoleId },
        {
          $set: { grants: { media: { scope: 'all', export: false } } },
          $inc: { revision: 1 },
        },
      );
    };
    assert.equal(
      (await uploadPhoto(media, initial.revision + 1)).status(),
      403,
    );
    assert.equal(uploads.length, 2);
    assert.ok(discarded.includes(uploads[1]));
    assert.equal(
      (await c.photos.findOne({ _id: initial.id }))?.publicId,
      uploads[0],
    );

    await media.close();

    const owner = await signIn('owner@example.test', '/team', 1440);
    async function confirmRoleSave(page: typeof owner, title: string) {
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await dialog.getByLabel('Current password').fill(password);
      await dialog
        .getByRole('button', { name: 'Confirm', exact: true })
        .click();
      await dialog.waitFor({ state: 'hidden' });
    }
    await owner
      .getByRole('button', { name: 'Permissions', exact: true })
      .click();
    await owner
      .getByRole('button', { name: 'New preset', exact: true })
      .click();
    const preset = owner.getByRole('dialog', {
      name: 'New preset',
      exact: true,
    });
    await preset
      .getByLabel('Name', { exact: true })
      .fill('Assigned Shoot preset');
    await preset.getByText('Bulk actions').click();
    await preset.getByRole('button', { name: 'Select all modules' }).click();
    await preset.getByRole('button', { name: 'Clear all' }).click();
    await preset.getByText('0 permissions selected').waitFor();
    await preset
      .getByLabel('Calendar record scope')
      .getByRole('radio', { name: 'Assigned work', exact: true })
      .check();
    await preset
      .getByLabel('Work Assignments record scope')
      .getByRole('radio', { name: 'Own records', exact: true })
      .check();
    await preset
      .getByRole('button', { name: 'Actions for Work Assignments' })
      .click();
    await preset.getByLabel('Start and submit own shoot work').check();
    await preset.getByRole('button', { name: 'Review & Save' }).click();
    await confirmRoleSave(owner, 'Save access definition');
    await owner.getByText('Assigned Shoot preset', { exact: true }).waitFor();

    await owner.getByRole('button', { name: 'Roles', exact: true }).click();
    await owner.getByRole('button', { name: 'New role', exact: true }).click();
    const roleEditor = owner.getByRole('dialog', {
      name: 'New role',
      exact: true,
    });
    await roleEditor
      .getByLabel('Name', { exact: true })
      .fill('Synthetic operations viewer');
    await roleEditor
      .getByLabel('Description')
      .fill('View assigned shoots and submit own work.');
    await roleEditor.getByLabel('Apply preset').click();
    await roleEditor.getByLabel('Filter options').fill('Assigned Shoot');
    await roleEditor
      .getByRole('option', { name: 'Assigned Shoot preset' })
      .click();
    assert.ok(
      await roleEditor
        .getByLabel('Calendar record scope')
        .getByRole('radio', { name: 'Assigned work', exact: true })
        .isChecked(),
    );
    await roleEditor.getByText('3 permissions selected').waitFor();
    await shot(owner, 'iam-role-editor-desktop-1440');
    await roleEditor.getByRole('button', { name: 'Review & Save' }).click();
    await confirmRoleSave(owner, 'Save access definition');
    await owner
      .getByText('Synthetic operations viewer', { exact: true })
      .waitFor();
    const savedRole = await c.accessRoles.findOne({
      name: 'Synthetic operations viewer',
    });
    assert.equal(savedRole?.grants.calendar.scope, 'assigned');
    assert.equal(savedRole?.grants.assignments.edit, true);
    await owner.close();

    const mobileOwner = await signIn('owner@example.test', '/team', 390);
    await mobileOwner
      .getByRole('button', { name: 'Roles', exact: true })
      .click();
    const sourceRole = mobileOwner
      .getByRole('listitem')
      .filter({ hasText: 'Synthetic operations viewer' });
    await sourceRole
      .getByRole('button', { name: 'Duplicate', exact: true })
      .click();
    const mobileRole = mobileOwner.getByRole('dialog', {
      name: 'New role',
      exact: true,
    });
    await mobileRole.getByLabel('Search permissions').fill('Calendar');
    await mobileRole.getByLabel('Calendar record scope').waitFor();
    assert.equal(
      await mobileRole.getByLabel('Expenses record scope').count(),
      0,
    );
    const mobileBounds = await mobileRole.boundingBox();
    assert.ok(mobileBounds && mobileBounds.width <= 390);
    await shot(mobileOwner, 'iam-role-editor-mobile-dark-390');
    await mobileRole.getByRole('button', { name: 'Review & Save' }).click();
    await confirmRoleSave(mobileOwner, 'Save access definition');
    const copiedRole = mobileOwner
      .getByRole('listitem')
      .filter({ hasText: 'Copy of Synthetic operations viewer' });
    await copiedRole
      .getByRole('button', { name: 'Archive', exact: true })
      .click();
    await confirmRoleSave(
      mobileOwner,
      'Archive Copy of Synthetic operations viewer',
    );
    await copiedRole.getByText('Archived', { exact: true }).waitFor();
    assert.equal(
      (
        await c.accessRoles.findOne({
          name: 'Copy of Synthetic operations viewer',
        })
      )?.archived,
      true,
    );
    await mobileOwner.close();
  },
);
