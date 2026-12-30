import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './crewFixture.js';

const {
  STUDIO_TEST_ROOT: root,
  STUDIO_TEST_DIST: dist,
  STUDIO_TEST_CHROME: chrome,
  IAM_TEST_MONGODB_URI: mongo,
  STUDIO_CONNECTIVITY_ARTIFACTS: artifacts,
} = process.env;

test(
  'Chrome verifies a reachable Studio despite offline OS status and preserves edits through a backend restart',
  { skip: !root || !chrome || !mongo, timeout: 60000 },
  async (t) => {
    assert.match(mongo!, /^mongodb:\/\/127\.0\.0\.1:\d+\//);
    const { origin, password, restart } = await fixture(
      t,
      dist || join(root!, 'dist'),
    );
    const { chromium } = await import(
      join(root!, 'node_modules/playwright-core/index.mjs')
    );
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(15000);
    const protocol = await page.context().newCDPSession(page);
    await protocol.send('Network.enable');
    // Change the browser indicator independently of the real HTTP transport.
    const hint = (offline: boolean) =>
      protocol.send('Network.overrideNetworkState', {
        offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    await hint(true);
    let reads = 0,
      setup = 0;
    page.on('request', (request: { url(): string }) => {
      if (request.url() === origin + '/api/workspace/session') reads++;
      if (request.url().endsWith('/access/bootstrap-status')) setup++;
    });
    await page.goto(origin + '/estimates/new');
    const email = page.locator('input[name=email]');
    await email.waitFor();
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.deepEqual([reads, setup], [1, 1]);
    await page.reload();
    await email.waitFor();
    assert.deepEqual([reads, setup], [2, 2]);
    await email.fill('owner@example.test');
    await page.locator('input[name=password]').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const draft = page.getByLabel('Client name', { exact: true });
    await draft.fill('Local connectivity test');
    await hint(false);
    await page.waitForFunction(() => navigator.onLine);
    await page.waitForTimeout(500);
    const initial = reads;
    const verified = page.waitForResponse((response: { url(): string }) =>
      response.url().endsWith('/workspace/session'),
    );
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('offline'));
    });
    await verified;
    await draft.waitFor();
    assert.equal(reads, initial + 1);
    assert.equal(await draft.inputValue(), 'Local connectivity test');
    await restart(async () => {
      // Closing the real session stream should initiate a fresh credentialed read.
      await page
        .getByRole('heading', { name: 'Could not reach Studio' })
        .waitFor();
      assert.equal(await draft.isVisible(), false);
      assert.equal(await draft.inputValue(), 'Local connectivity test');
      if (artifacts)
        await page.screenshot({ path: join(artifacts, 'backend-stopped.png') });
    });
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Local connectivity test');
    if (artifacts)
      await page.screenshot({ path: join(artifacts, 'backend-recovered.png') });
    await page.context().setOffline(true);
    await page.getByRole('heading', { name: 'Studio is offline' }).waitFor();
    assert.equal(await draft.isVisible(), false);
    await page.context().setOffline(false);
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Local connectivity test');
    t.diagnostic(
      'Cold start and refresh each made one session read and one setup read. The draft survived restart and network loss.',
    );
  },
);
