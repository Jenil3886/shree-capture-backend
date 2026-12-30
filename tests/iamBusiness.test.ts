import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { join } from 'node:path';
import { draft, fixture } from './crewFixture.js';
import { sampleDefaults } from './estimateDefaultsFixture.js';
import { hashPassword } from '../server/modules/auth/password.js';
import type { AccessRole } from '../server/modules/iam/iamRoles.js';

const {
  IAM_TEST_MONGODB_URI: mongo,
  STUDIO_TEST_ROOT: studio,
  STUDIO_TEST_DIST: dist,
  STUDIO_TEST_CHROME: chrome,
  IAM_VALIDATION_ARTIFACTS: artifacts,
  IAM_VALIDATION_BASELINE: baseline,
} = process.env;
const ownWork = { scope: 'own', edit: true, export: false } as const;
const assigned = { scope: 'assigned', export: false } as const;

test(
  'eight synthetic roles share one enquiry-to-final-receipt lifecycle',
  { skip: !mongo },
  async (t) => {
    assert.match(mongo!, /^mongodb:\/\/127\.0\.0\.1:\d+\//);
    const f = await fixture(
      t,
      studio && chrome ? dist || join(studio, 'dist') : undefined,
    );
    await sampleDefaults(f.c);
    const passwordHash = await hashPassword(f.password);
    const date = new Date().toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    async function createMember(name: string, grants: AccessRole['grants']) {
      const roleId = randomUUID(),
        memberId = randomUUID(),
        email =
          name.toLowerCase().replaceAll(' ', '-') + '@review.example.test';
      await f.c.accessRoles.insertOne({
        _id: roleId,
        name,
        kind: 'role',
        description: '',
        grants,
        revision: 1,
        archived: false,
      });
      await f.c.teamMembers.insertOne({
        _id: memberId,
        name,
        type: name === 'Freelancer' ? 'Freelancer' : 'Internal',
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
      await f.c.workspaceData.updateOne(
        { _id: 'studio' },
        {
          $push: {
            'data.settings.team': { id: memberId, name, role: 'Freelancer' },
          },
        },
      );
      await f.c.users.insertOne({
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
      const credentials = { email, password: f.password };
      return { memberId, email, roleId, credentials };
    }

    type Requester = (
      path: string,
      data?: object,
      status?: number,
      method?: string,
    ) => Promise<ReturnType<typeof JSON.parse>>;
    async function request(
      method: string,
      path: string,
      body?: object,
      cookie?: string,
    ) {
      return fetch(f.origin + '/api/workspace/' + path, {
        method,
        headers: {
          Origin: f.origin,
          'Content-Type': 'application/json',
          ...(cookie && { Cookie: cookie }),
        },
        body: body && JSON.stringify(body),
      });
    }
    async function session(credentials: {
      email: string;
      password: string;
    }): Promise<Requester> {
      const login = await request('POST', 'login', credentials);
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0];
      return async (
        path,
        data,
        status = 200,
        method = data ? 'POST' : 'GET',
      ) => {
        const response = await request(method, path, data, cookie);
        const body = await response.text();
        assert.equal(
          response.status,
          status,
          method + ' ' + path + ' ' + body.slice(0, 400),
        );
        return body && response.headers.get('content-type')?.includes('json')
          ? JSON.parse(body)
          : body;
      };
    }

    const owner = await session({
      email: 'owner@example.test',
      password: f.password,
    });
    const manager = await session({
      email: 'manager@example.test',
      password: f.password,
    });
    const photo = await createMember('Photographer', {
      assignments: ownWork,
      calendar: assigned,
      documents: { ...assigned, details: true },
    });
    const video = await createMember('Cinematographer', {
      assignments: ownWork,
      calendar: assigned,
    });
    const editor = await createMember('Video Editor', {
      delivery: { ...assigned, edit: true },
    });
    const accounting = await createMember('Accountant', {
      payments: { scope: 'all', details: true, create: true, export: false },
      documents: { scope: 'all', details: true, download: true, export: false },
    });
    const freelancer = await createMember('Freelancer', {
      assignments: ownWork,
      'team-payments': { scope: 'own', details: true, export: false },
    });
    const employee = await createMember('Restricted Employee', {
      calendar: assigned,
    });
    const shoot = await Promise.all(
      [photo, video, freelancer].map((member) => session(member.credentials)),
    );
    const edit = await session(editor.credentials);
    const accounts = await session(accounting.credentials);
    const limited = await session(employee.credentials);

    const incoming = await fetch(f.origin + '/api/enquiries', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5175',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: randomUUID(),
        name: 'Synthetic validation couple',
        phone: '0000000000',
        city: 'Surat',
        date,
        category: 'Wedding',
        requirements: 'Full synthetic lifecycle',
      }),
    });
    assert.equal(incoming.status, 201);
    const lead = (await f.current()).data.leads[0];
    await manager('sales/enquiries?lead=' + lead.id);
    const save = {
      ...draft,
      leadId: lead.id,
      clientId: lead.clientId,
      client: {
        ...draft.client,
        name: 'Synthetic validation couple',
        phone: '0000000000',
      },
      version: {
        ...draft.version,
        events: [{ ...draft.version.events[0], date }],
      },
    };
    const quoteId = await f.send(save, 'manager');
    const quote = (await f.current()).data.quotes.find(
      (row) => row.id === quoteId,
    )!;
    await f.send(
      {
        ...save,
        id: quoteId,
        baseVersion: 1,
        clientId: quote.clientId,
        version: {
          ...save.version,
          change: 'Revised coverage',
          price: 35000.01,
        },
      },
      'manager',
    );
    const original = await f.send(
      { type: 'quote.issue', id: quoteId, version: 1 },
      'manager',
    );
    const originalSnapshot = (await f.current()).data.documents.find(
      (row) => row.id === original,
    );
    const issued = await f.send(
      { type: 'quote.issue', id: quoteId, version: 2 },
      'manager',
    );
    assert.notEqual(issued, original);
    await f.send(
      {
        type: 'quote.accept',
        id: quoteId,
        version: 2,
        recordOnly: true,
        clientAccepted: true,
      },
      'manager',
    );
    const bookingId = await f.send(
      { type: 'quote.accept', id: quoteId, version: 2, clientAccepted: true },
      'manager',
    );
    const booking = (await f.current()).data.bookings.find(
      (row) => row.id === bookingId,
    )!;
    assert.equal(booking.clientId, quote.clientId);
    assert.equal(booking.version, 2);
    assert.equal(booking.total, 35000.01);
    assert.equal(
      (await limited('operations/calendar?month=' + date.slice(0, 7))).data
        .bookings.length,
      0,
    );
    await limited('sales/bookings/' + bookingId, undefined, 403);

    const tasks: string[] = [];
    for (const [i, member] of [photo, video, freelancer].entries()) {
      const created = await manager('assignments', {
        requestId: randomUUID(),
        operation: {
          type: 'create',
          scope: {
            kind: 'booking',
            projectId: bookingId,
            eventId: booking.events[0].id,
          },
          memberId: member.memberId,
          role: ['Photography', 'Video', 'Assistant'][i],
          leadMinutes: 0,
        },
      });
      tasks.push(created.id);
      const change = async (actor: Requester, status: string, code = 200) => {
        const current = await f.c.workAssignments.findOne({ _id: created.id });
        return actor(
          'assignments',
          {
            requestId: randomUUID(),
            operation: {
              type: 'advance',
              id: created.id,
              revision: current!.revision,
              status,
            },
          },
          code,
        );
      };
      await change(manager, 'Confirmed');
      await change(shoot[i], 'In progress');
      await change(shoot[i], 'Completed', 403);
      await change(shoot[i], 'Submitted');
      await change(manager, 'Completed');
    }
    await shoot[0]('assignments/' + tasks[1], undefined, 404);
    await shoot[2]('billing?view=history', undefined, 403);
    await shoot[2]('team-payments?view=list');
    await shoot[2](
      'team-payments?view=list&member=' + photo.memberId,
      undefined,
      404,
    );

    const editingQueue = await manager('editing');
    const job = editingQueue.items.find(
      (row: { bookingId?: string }) => row.bookingId === bookingId,
    );
    assert.ok(job);
    const editable = await manager('editing/' + job.id);
    const output = editable.outputs[0];
    const editing = async (
      actor: Requester,
      operation: object,
      status = 200,
    ) => {
      const view = await manager('editing/' + editable._id);
      return actor(
        'editing',
        {
          requestId: randomUUID(),
          operation: {
            id: editable._id,
            output: output.id,
            revision: view.revision,
            ...operation,
          },
        },
        status,
      );
    };
    await edit('editing/' + editable._id, undefined, 404);
    const quantity = output.quantity || 1;
    if (!output.quantity)
      await editing(manager, {
        type: 'update',
        spec: {
          name: output.name,
          service: output.service,
          unit: output.unit,
          quantity,
        },
      });
    await editing(manager, {
      type: 'assign',
      member: editor.memberId,
      quantity,
      due: date,
    });
    const task = await f.c.workAssignments.findOne({
      memberId: editor.memberId,
      'scope.projectId': editable._id,
      'scope.kind': 'editing',
    });
    assert.ok(task);
    await editing(edit, { type: 'start', task: task._id });
    await editing(edit, {
      type: 'submit',
      task: task._id,
      quantity,
      notes: 'Synthetic edit submitted',
    });
    await editing(edit, { type: 'accept', task: task._id, quantity }, 403);
    await editing(manager, { type: 'accept', task: task._id, quantity });
    const reviewed = await manager('editing/' + editable._id);
    const batch = reviewed.outputs[0].batches[0].id;
    await editing(manager, {
      type: 'approve',
      batch,
      approver: 'Synthetic validation couple',
      approvedOn: date,
      method: 'In person',
    });
    await editing(manager, {
      type: 'deliver',
      batch,
      recipient: 'Synthetic validation couple',
      delivered: date,
      offline: 'Delivered on isolated fixture',
    });
    assert.equal(
      (await manager('editing/' + editable._id)).outputs[0].batches[0].stage,
      'Delivered',
    );
    await f.send({ type: 'booking.complete', id: bookingId }, 'manager');

    const transfer = {
      requestId: randomUUID(),
      client: booking.clientId,
      revision: (await f.current()).revision,
      operation: {
        type: 'collect',
        autoProject: bookingId,
        paise: 3500001,
        date,
        mode: 'UPI',
        note: '',
        reference: 'VALIDATION-FINAL',
        splits: [],
      },
    };
    await limited('billing', transfer, 403);
    const received = await accounts('billing', transfer);
    assert.deepEqual(await accounts('billing', transfer), received);
    const state = (await f.current()).data;
    const payments = state.payments.filter(
      (row) => row.reference === 'VALIDATION-FINAL',
    );
    assert.equal(payments.length, 1);
    assert.equal(payments[0].amount, 35000.01);
    const receipt = state.documents.find(
      (record) => record.id === payments[0].receiptId,
    )!;
    assert.equal(receipt.receiptType, 'FinalReceipt');
    assert.equal((await accounts('documents/' + receipt.id)).total, 35000.01);
    await edit('documents/' + receipt.id, undefined, 403);
    assert.deepEqual(
      state.documents.find((row) => row.id === original),
      originalSnapshot,
    );
    const report = await owner('reports?project=' + bookingId);
    assert.equal(report.projects[0].paid, 3500001);
    assert.equal(report.projects[0].due, 0);
    assert.equal(
      await f.c.workspaceAudit.countDocuments({
        operationId: transfer.requestId,
        action: 'billing.collect',
      }),
      1,
    );

    if (studio && chrome) {
      const { chromium } = await import(
        join(studio, 'node_modules/playwright-core/index.mjs')
      );
      const browser = await chromium.launch({
        executablePath: chrome,
        args: ['--disable-background-networking'],
      });
      t.after(() => browser.close());
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: 'block',
      });
      await context.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(f.origin + '/')
          ? route.continue()
          : route.abort(),
      );
      const page = await context.newPage();
      await page.goto(f.origin + '/payments');
      await page.locator('input[name=email]').fill(accounting.email);
      await page.locator('input[name=password]').fill(f.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const cell = page.getByRole('row').filter({ hasText: receipt.number });
      await cell.waitFor();
      const link = cell.locator('a[href^="/clients/"]');
      assert.equal(await link.count(), baseline ? 1 : 0);
      if (artifacts)
        await page.screenshot({
          path: join(artifacts, 'accountant-receipt-1440.png'),
        });
      await context.close();
    }

    const statusRoute =
      'team/members/' + encodeURIComponent(employee.email) + '/status';
    await limited(
      statusRoute,
      { status: 'deactivated', currentPassword: f.password },
      403,
      'PATCH',
    );
    await owner(
      statusRoute,
      { status: 'deactivated', currentPassword: f.password },
      204,
      'PATCH',
    );
    await limited('session', undefined, 401);
    assert.equal(
      (await request('POST', 'login', employee.credentials)).status,
      401,
    );
    await owner(
      statusRoute,
      { status: 'active', currentPassword: f.password },
      204,
      'PATCH',
    );
    await (
      await session(employee.credentials)
    )('session');
    assert.equal(
      (await f.c.users.findOne({ _id: employee.email }))?.passwordHash,
      passwordHash,
    );
  },
);
