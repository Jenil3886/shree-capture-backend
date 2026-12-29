import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './crewFixture.js';
import { hashPassword } from '../server/password.js';

const {
  STUDIO_TEST_ROOT: studio,
  STUDIO_TEST_DIST: dist,
  STUDIO_TEST_CHROME: chrome,
  IAM_TEST_MONGODB_URI: mongo,
  IAM_VALIDATION_ARTIFACTS: artifacts,
  IAM_VALIDATION_BASELINE: baseline,
} = process.env;

test(
  'IAM role editor and restricted navigation fit the validation viewports',
  {
    skip: !studio || !chrome || !mongo,
  },
  async (t) => {
    assert.match(mongo!, /^mongodb:\/\/127\.0\.0\.1:\d+\//);
    const { origin, password, c } = await fixture(
      t,
      dist || join(studio!, 'dist'),
    );
    const roleId = randomUUID();
    const memberId = randomUUID();
    const email = 'restricted-review@example.test';
    const hash = await hashPassword(password);
    const grants = { calendar: { scope: 'assigned', export: false } } as const;
    await c.accessRoles.insertOne({
      _id: roleId,
      kind: 'role',
      name: 'Restricted review',
      description: '',
      revision: 1,
      archived: false,
      grants,
    });
    await c.teamMembers.insertOne({
      _id: memberId,
      name: 'Restricted employee',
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
      passwordHash: hash,
      revision: 1,
      createdAt: new Date(),
    });
    const { chromium } = await import(
      join(studio!, 'node_modules/playwright-core/index.mjs')
    );
    const browser = await chromium.launch({
      executablePath: chrome,
      args: ['--disable-background-networking'],
    });
    t.after(() => browser.close());
    const failures: string[] = [];

    for (const theme of ['light', 'dark'] as const) {
      const context = await browser.newContext({
        colorScheme: theme,
        serviceWorkers: 'block',
      });
      await context.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort(),
      );
      await context.addInitScript(
        (mode) => localStorage.setItem('studio-appearance', mode),
        theme,
      );
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) =>
        failures.push(theme + ' JavaScript: ' + error.message),
      );
      await page.goto(origin + '/team');
      await page.locator('input[name=email]').fill('owner@example.test');
      await page.locator('input[name=password]').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByRole('heading', { name: 'Team & Access' }).waitFor();
      const restrictedRow = page.getByRole('row').filter({ hasText: email });
      await restrictedRow
        .getByText(baseline ? 'Custom role' : 'Restricted review', {
          exact: true,
        })
        .waitFor();

      const tabbar = page.getByRole('navigation', {
        name: 'Team access sections',
      });
      for (const [name, marker] of [
        ['Users', 'Search accounts'],
        ['Invitations', 'Search accounts'],
        ['Permissions', 'New preset'],
        ['Roles', 'New role'],
        ['Active sessions', 'Active sessions'],
      ]) {
        await tabbar.getByRole('button', { name, exact: true }).click();
        if (marker === 'Search accounts')
          await page.getByRole('searchbox').first().waitFor();
        else if (marker === 'Active sessions')
          await page
            .getByRole('link', { name: 'View login activity' })
            .waitFor();
        else await page.getByRole('button', { name: marker }).waitFor();
        if (name === 'Active sessions') {
          await page.getByText('Current session', { exact: true }).waitFor();
          assert.equal(
            await page
              .getByRole('button', { name: 'Active sessions', exact: true })
              .count(),
            baseline ? 2 : 1,
          );
          if (!baseline)
            await page
              .getByRole('heading', { name: 'Active sessions', exact: true })
              .waitFor();
        }
        if (name === 'Roles') {
          assert.equal(
            await page
              .getByRole('button', { name: 'Invite User', exact: true })
              .count(),
            baseline ? 1 : 0,
          );
        }
        if (artifacts && ['Roles', 'Active sessions'].includes(name))
          await page.screenshot({
            path: join(
              artifacts,
              'team-' +
                theme +
                '-' +
                name.toLowerCase().replaceAll(' ', '-') +
                '.png',
            ),
          });
      }
      await tabbar.getByRole('button', { name: 'Roles', exact: true }).click();
      await page.getByRole('button', { name: 'New role' }).click();
      const editor = page.getByRole('dialog', { name: 'New role' });
      await editor.getByLabel('Search permissions').fill('Calendar');
      await editor.getByLabel('Calendar record scope').selectOption('assigned');
      await editor
        .getByText(`1 ${baseline ? 'permissions' : 'permission'} selected`, {
          exact: true,
        })
        .waitFor();
      const viewports = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920].map(
        (width) => ({ width, height: 900, key: String(width) }),
      );
      viewports.push({ width: 768, height: 430, key: '768-landscape' });
      for (const { width, height, key } of viewports) {
        await page.setViewportSize({ width, height });
        const bounds = await editor.boundingBox();
        const footer = await editor
          .getByRole('button', { name: 'Save role' })
          .boundingBox();
        if (
          !bounds ||
          !footer ||
          bounds.x < -1 ||
          bounds.x + bounds.width > width + 1 ||
          footer.y < -1 ||
          footer.y + footer.height > height + 1
        ) {
          failures.push(
            theme + ' ' + key + ' editor or Save action outside viewport',
          );
        }
        if (
          artifacts &&
          ['320', '390', '768-landscape', '1440', '1920'].includes(key)
        )
          await page.screenshot({
            path: join(artifacts, 'roles-' + theme + '-' + key + '.png'),
          });
      }
      await page.keyboard.press('Escape');
      const discard = page.getByRole('dialog', { name: /discard/i });
      await discard.getByRole('button', { name: /discard/i }).click();
      await editor.waitFor({ state: 'hidden' });
      assert.equal(
        await page
          .getByRole('button', { name: 'New role' })
          .evaluate((button) => button === document.activeElement),
        true,
      );
      await context.close();
    }

    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      colorScheme: 'dark',
      serviceWorkers: 'block',
    });
    await mobile.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(origin + '/')
        ? route.continue()
        : route.abort(),
    );
    const page = await mobile.newPage();
    await page.goto(origin + '/team');
    await page.locator('input[name=email]').fill(email);
    await page.locator('input[name=password]').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
    await page
      .getByText('This page is unavailable to your access role')
      .waitFor();
    await page
      .getByRole('button', { name: /^(Menu|More)$/ })
      .first()
      .tap();
    const drawer = page.getByRole('dialog', { name: 'Studio menu' });
    await drawer.waitFor();
    assert.deepEqual(
      await drawer.getByRole('navigation').getByRole('link').allTextContents(),
      ['Calendar', 'Settings'],
    );
    if (artifacts)
      await page.screenshot({
        path: join(artifacts, 'restricted-drawer-dark-390.png'),
      });
    await drawer.getByRole('link', { name: 'Calendar' }).tap();
    await drawer.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Shoot Calendar' }).waitFor();
    assert.equal(
      (
        await page.request.get(origin + '/api/workspace/team/access-roles')
      ).status(),
      403,
    );
    await mobile.close();
    assert.deepEqual(failures, []);
  },
);
