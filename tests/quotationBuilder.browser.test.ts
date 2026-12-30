import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedRateCard } from '../server/modules/packages/approvedRateCard.js';
import { draft, fixture } from './crewFixture.js';
import { sampleDefaults } from './estimateDefaultsFixture.js';

const {
  STUDIO_TEST_ROOT: root,
  STUDIO_TEST_CHROME: chrome,
  QUOTATION_TEST_ARTIFACTS: output,
  IAM_TEST_MONGODB_URI: mongo,
} = process.env;

test(
  'five-step wedding estimate recovers, revises, issues and converts locally',
  {
    skip: !root || !chrome || !mongo,
  },
  async (t) => {
    assert.match(mongo!, /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/);
    const { chromium } = await import(
      join(root!, 'node_modules/playwright-core/index.mjs')
    );
    const { origin, password, c, current, send, call, db } = await fixture(
      t,
      join(root!, 'dist'),
    );
    assert.match(db.databaseName, /^crew_test_[0-9a-f]{32}$/);
    await sampleDefaults(c);
    await c.estimateCatalog.insertMany(approvedRateCard);
    const terms = [
      { name: 'Booking advance', value: 1000, paymentTrigger: 'booking' },
      {
        name: 'Event completion payment',
        value: 5000,
        paymentTrigger: 'event-end',
      },
      {
        name: 'Final delivery payment',
        value: 4000,
        paymentTrigger: 'delivery',
      },
    ].map((term) => ({ ...term, id: randomUUID() }));
    await c.estimateCatalog.updateOne(
      { 'value.kind': 'proposal' },
      {
        $set: {
          'value.paymentTerms': terms,
          'value.proposal.sections.0.text':
            '20% advance payment is required.\nBooking is subject to date availability.',
        },
      },
    );
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(7500);
    await page.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(origin + '/')
        ? route.continue()
        : route.abort(),
    );
    await page.addInitScript(() =>
      localStorage.setItem('studio-appearance', 'dark'),
    );
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const capture = async (name: string) => {
      if (output)
        await page.screenshot({
          path: join(output, name + '.png'),
          animations: 'disabled',
        });
    };
    await page.goto(origin + '/estimates/new');
    await page.locator('input[name=email]').fill('owner@example.test');
    await page.locator('input[name=password]').fill(password);
    await button('Sign in').click();
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await page
      .getByRole('alert')
      .filter({ hasText: 'Enter the client name.' })
      .first()
      .waitFor();
    await field('Client name').fill('Asha & Kiran');
    await field('Mobile number (optional)').fill('9000000001');
    assert.equal(await field('Client name').inputValue(), 'Asha & Kiran');
    assert.equal(
      await field('Mobile number (optional)').inputValue(),
      '9000000001',
    );
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await button('Add Event').click();
    await field('Event name').fill('Haldi');
    const selectDate = async (
      label: string,
      day: number,
      nextMonth = false,
    ) => {
      await field(label).click();
      if (nextMonth) await button('Next month').click();
      await page
        .getByRole('button', {
          name: new RegExp('^[A-Za-z]+,? ' + day + ' [A-Za-z]+ \\d{4}$'),
        })
        .click();
    };
    await selectDate('Date', 1, true);
    await field('Multi-day event').check();
    await page
      .getByRole('button', { name: /^(Save Event|Save Changes)$/ })
      .click();
    await page
      .getByRole('alert')
      .filter({ hasText: 'Choose an end date' })
      .first()
      .waitFor();
    await selectDate('End date', 2, true);
    await field('Multi-day event').uncheck();
    await field('Venue (optional)').fill('Garden Hall, Surat');
    await field('Add crew role').click();
    await page
      .getByRole('option', { name: 'Candid Photographer', exact: true })
      .click();
    await field('Add crew role').click();
    await page
      .getByRole('option', { name: 'Cinematographer', exact: true })
      .click();
    await page
      .getByRole('button', { name: /^(Save Event|Save Changes)$/ })
      .click();
    for (const [index, name, quantity] of [
      [2, 'Mehndi', 2],
      [3, 'Sangeet', 4],
      [4, 'Wedding', 6],
      [5, 'Reception', 4],
    ] as const) {
      await page
        .locator('article.estimate-event')
        .last()
        .getByLabel(/^More actions for /)
        .click();
      await page
        .locator('.estimate-row-menu[open]')
        .getByRole('button', { name: 'Duplicate', exact: true })
        .click();
      await field('Event name').fill(name);
      await selectDate('Date', index);
      await field('Event ' + index + ' Candid Photographer quantity').fill(
        String(quantity - 1),
      );
      await page
        .getByRole('button', { name: /^(Save Event|Save Changes)$/ })
        .click();
    }
    await page
      .getByLabel('More actions for Reception', { exact: true })
      .click();
    await page
      .locator('.estimate-row-menu[open]')
      .getByRole('button', { name: 'Move up', exact: true })
      .click();
    await page.getByText(/Some events are out of date order/).waitFor();
    assert.deepEqual(
      await page.locator('.builder-event-card strong').allTextContents(),
      ['Haldi', 'Mehndi', 'Sangeet', 'Reception', 'Wedding'],
    );
    await page
      .getByLabel('More actions for Reception', { exact: true })
      .click();
    await page
      .locator('.estimate-row-menu[open]')
      .getByRole('button', { name: 'Move down', exact: true })
      .click();
    await capture('after-desktop-events');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await capture('after-mobile-events');
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    const addDeliverable = async (
      kind: string,
      configure?: () => Promise<void>,
    ) => {
      await button('Add Deliverable').click();
      await button(kind).click();
      await configure?.();
      await button('Save Deliverable').click();
    };
    await addDeliverable('Full Video', async () => {
      await field('Resolution (optional)').selectOption('4K');
    });
    await addDeliverable('Wedding Cinematic Film', async () => {
      await field('Duration (optional)').fill('30 minutes');
      await field('Resolution (optional)').selectOption('4K');
    });
    await addDeliverable('Raw Data');
    await addDeliverable('Highlight Film', async () => {
      await field('Duration (optional)').fill('5 minutes');
    });
    await addDeliverable('Reels', async () => {
      await field('Reels quantity').fill('5');
    });
    await addDeliverable('Edited Photos', async () => {
      await field('Photo count (optional)').fill('500');
    });
    await addDeliverable('Photo Album', async () => {
      await field('Album size (optional)').fill('16 × 24 inches');
      await field('Page count (optional)').fill('40');
    });
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await field('Add a chargeable service').click();
    await page.getByRole('option', { name: /FPV Drone/ }).click();
    await field('Package price (₹)').fill('250000');
    await page.reload();
    await page
      .getByRole('status')
      .filter({ hasText: 'Draft recovered' })
      .waitFor();
    assert.equal(await field('Package price (₹)').inputValue(), '250000');
    await button('Customize schedule').click();
    assert.equal(
      await field('Payment trigger').nth(1).inputValue(),
      'event-end',
    );
    await field('Percentage (%)').last().fill('39');
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await page
      .locator('#payment-error')
      .filter({ hasText: 'Payment milestones must total 100%.' })
      .waitFor();
    await field('Percentage (%)').last().fill('40');
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await page.setViewportSize({ width: 820, height: 900 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await capture('after-tablet-review');
    await button('Preview Estimate').click();
    const preview = page.getByRole('dialog');
    assert.match(await preview.innerText(), /₹1,37,500/);
    await page.keyboard.press('Escape');
    await button('Create Estimate').click();
    await button('Issue Estimate').waitFor();
    const estimate = (await current()).data.quotes[0];
    assert.ok(
      estimate.versions[0].events.every(
        (item) => !item.endDate && !item.start && !item.end,
      ),
    );
    assert.equal(
      estimate.versions[0].events.reduce(
        (sum, ev) =>
          sum +
          ev.crewRequirements!.reduce((qty, row) => qty + row.quantity, 0),
        0,
      ),
      18,
    );
    await button('Issue Estimate').click();
    await page.waitForURL('**/documents/*');
    const doc = page.locator('.document-paper');
    const written = await doc.innerText();
    assert.match(written, /₹27,500 · On booking confirmation/);
    assert.match(written, /₹1,37,500 · After completion of all functions/);
    assert.match(written, /₹1,10,000 · On final delivery/);
    assert.doesNotMatch(
      written,
      /20% advance|Crew Requirements|\bslots\b|Discount/,
    );
    if (output) {
      await page.evaluate(() => document.fonts.ready);
      await page.pdf({
        path: join(output, 'wedding-quotation.pdf'),
        preferCSSPageSize: true,
        printBackground: true,
      });
    }
    const snapshot = (await current()).data.documents.find(
      (doc) => doc.estimateId === estimate.id,
    )!;
    await page.goto(origin + '/estimates/' + estimate.id + '/edit');
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await field('What changed in this revision?').fill('Verified client copy');
    await page
      .locator('.builder-footer')
      .getByRole('button', {
        name: /^(Add Events & Coverage|Choose Deliverables|Set Pricing & Terms|Review Estimate)$/,
      })
      .click();
    await button('Save Revision').click();
    await page.waitForURL(origin + '/estimates/' + estimate.id);
    assert.equal((await current()).data.quotes[0].versions.length, 2);
    await send(
      {
        type: 'quote.save',
        client: { ...draft.client, name: 'Duplicate', phone: '+91 9000000001' },
        version: draft.version,
      },
      'owner',
      422,
    );
    await send({
      type: 'quote.accept',
      id: estimate.id,
      version: 1,
      clientAccepted: true,
      recordOnly: true,
    });
    const bookingId = await send({
      type: 'quote.accept',
      id: estimate.id,
      version: 1,
      clientAccepted: true,
      advanceException: 'Local test fixture',
    });
    const booking = (await current()).data.bookings.find(
      (row) => row.id === bookingId,
    )!;
    assert.equal(booking.total, 275000);
    assert.deepEqual(
      snapshot.rows.find((row) => row.label === 'FPV Drone')?.value,
      25000,
    );
    async function collect(paise: number, reference: string) {
      const response = await call('billing', {
        requestId: randomUUID(),
        client: booking.clientId,
        revision: (await current()).revision,
        operation: {
          type: 'collect',
          autoProject: bookingId,
          paise,
          reference,
          date: snapshot.date,
          mode: 'UPI',
          note: '',
          splits: [],
        },
      });
      assert.equal(response.status, 200, await response.text());
    }
    await collect(1_000_000, 'Partial booking payment');
    await collect(2_000_000, 'Payment above remaining booking milestone');
    const updated = (await current()).data;
    assert.deepEqual(
      updated.payments.map((payment) =>
        payment.splits?.map((split) => split.paise),
      ),
      [[1_000_000], [1_750_000, 250_000]],
    );
    const summary = await call('billing').then((response) => response.json());
    const project = summary.projects.find(
      (item: { id: string }) => item.id === bookingId,
    );
    assert.equal(project.remaining, 24_500_000);
    assert.equal(project.agreed, 27_500_000);
    assert.deepEqual(booking.milestones, snapshot.paymentSchedule);
    assert.deepEqual(
      (await current()).data.documents.find((doc) => doc.id === snapshot.id),
      snapshot,
    );
  },
);
