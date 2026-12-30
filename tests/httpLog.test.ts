import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import { installRequestLogging } from '../server/middleware/httpLog.js';
import {
  errorDetails,
  requestFailure,
  serviceFailure,
  serviceLog,
  serviceLogLine,
} from '../server/infrastructure/logging/serviceLog.js';
import { fixture } from './crewFixture.js';

const secret = 'private_TEST_canary';
function capture(t: TestContext) {
  const lines: string[] = [];
  for (const name of ['info', 'warn', 'error'] as const)
    t.mock.method(console, name, (line: string) => {
      lines.push(line);
    });
  const env = { ...process.env };
  t.after(() => {
    for (const k of [
      'NODE_ENV',
      'LOG_LEVEL',
      'LOG_HTTP_REQUESTS',
      'LOG_SLOW_REQUEST_MS',
      'LOG_VERY_SLOW_REQUEST_MS',
      'NO_COLOR',
    ]) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
    assert.ok(
      !lines.join('').includes(secret),
      'sensitive canary present in logs',
    );
  });
  process.env.LOG_LEVEL = 'info';
  process.env.LOG_HTTP_REQUESTS = 'true';
  return { lines, records: () => lines.map((line) => JSON.parse(line)) };
}
const origin = 'https://website.example.test',
  studioOrigin = 'https://studio.example.test';
async function listen(t: TestContext, app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    app.emit('shutdown');
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

test('production traces concurrent APIs once using route templates, even for errors and rejected bodies', async (t) => {
  const { records } = capture(t);
  process.env.NODE_ENV = 'production';
  const app = express();
  installRequestLogging(app, { origin, studioOrigin });
  app.use(express.json());
  app.get('/healthz', (_, res) => res.send('ok'));
  const router = express.Router();
  router.get('/clients/:id', async (_, res) => {
    await delay(4);
    serviceLog('info', 'test.lookup', {});
    res.json({ name: secret });
  });
  app.use('/api/workspace', router);
  app.post('/api/workspace/login', (_, res) => res.sendStatus(401));
  app.get('/api/studio/denied', (_, res) => res.sendStatus(403));
  app.get('/api/photos', () => {
    throw Object.assign(new Error(secret), { code: secret });
  });
  app.use((_req, res) => res.status(404).end());
  const handler: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    requestFailure(error);
    res.status(error.status ?? 500).end();
  };
  app.use(handler);
  const base = await listen(t, app);
  const headers = {
    origin: studioOrigin,
    authorization: 'Bearer ' + secret,
    cookie: 'session=' + secret,
    'x-request-id': secret,
    'content-type': 'application/json',
  };
  const replies = await Promise.all([
    fetch(base + '/api/workspace/clients/' + secret + '?key=' + secret, {
      headers,
    }),
    fetch(base + '/api/workspace/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ password: secret }),
    }),
    fetch(base + '/api/studio/denied', { headers }),
    fetch(base + '/api/enquiries', {
      method: 'POST',
      headers: { ...headers, origin },
      body: '{"token":"' + secret,
    }),
    fetch(base + '/api/' + secret + '?token=' + secret, {
      headers: { origin: 'https://' + secret + '.test' },
    }),
    fetch(base + '/api/photos'),
  ]);
  await fetch(base + '/healthz');
  assert.deepEqual(
    replies.map((r) => r.status),
    [200, 401, 403, 400, 404, 500],
  );
  const logs = records().filter((r) => r.event === 'http.request');
  assert.equal(logs.length, replies.length);
  assert.equal(new Set(logs.map((r) => r.requestId)).size, replies.length);
  for (const res of replies) {
    const entry = logs.find(
      (r) => r.requestId === res.headers.get('x-request-id'),
    );
    assert.equal(entry.status, res.status);
    assert.equal(entry.outcome, 'completed');
    assert.equal(
      entry.level,
      res.ok ? 'info' : res.status === 500 ? 'error' : 'warn',
    );
    assert.ok(entry.durationMs >= 0 && Date.parse(entry.timestamp));
    assert.ok(!entry.stack);
  }
  const success = logs.find((r) => r.status === 200);
  assert.equal(success.path, '/api/workspace/clients/:id');
  assert.equal(
    success.responseBytes,
    Number(replies[0].headers.get('content-length')),
  );
  assert.equal(success.source, 'studio');
  assert.equal(
    records().find((r) => r.event === 'test.lookup').requestId,
    success.requestId,
  );
  assert.equal(logs.find((r) => r.status === 400).source, 'website');
  assert.equal(logs.find((r) => r.status === 404).source, 'unknown');
  assert.equal(logs.find((r) => r.status === 401).method, 'POST');
});

test('slow, streaming, aborted and timed out connections retain a single terminal record', async (t) => {
  const { records } = capture(t);
  process.env.LOG_SLOW_REQUEST_MS = '1';
  process.env.LOG_VERY_SLOW_REQUEST_MS = '10';
  const app = express();
  installRequestLogging(app, { origin, studioOrigin });
  app.get('/api/slow', async (_, res) => {
    await delay(25);
    res.end();
  });
  app.get('/api/stream', async (_, res) => {
    res.type('text/event-stream');
    await delay(25);
    res.end();
  });
  app.get('/api/timeout', (req) => {
    req.socket.setTimeout(40);
  });
  const started = Promise.withResolvers<void>();
  app.post('/api/abort', () => {
    started.resolve();
  });
  const base = await listen(t, app);
  await fetch(base + '/api/slow');
  await fetch(base + '/api/stream');
  await assert.rejects(
    fetch(base + '/api/timeout', { signal: AbortSignal.timeout(2000) }),
  );
  const client = request(base + '/api/abort', {
    method: 'POST',
    headers: { 'content-length': '500' },
  });
  client.on('error', () => {});
  client.write(secret);
  await started.promise;
  client.destroy();
  for (let i = 0; i < 60 && records().length < 4; i++) await delay(10);
  const logs = records();
  assert.equal(logs.length, 4);
  assert.equal(logs[0].slow, 'very-slow');
  assert.equal(logs[0].level, 'warn');
  assert.equal(logs[1].stream, true);
  assert.equal(logs[1].slow, undefined);
  assert.equal(logs[2].outcome, 'timeout');
  assert.equal(logs[3].outcome, 'aborted');
  assert.equal(logs[3].status, null);
});

test('development output includes safe source locations and configuration filters routine logs', async (t) => {
  const { lines } = capture(t);
  process.env.NODE_ENV = 'development';
  process.env.NO_COLOR = '1';
  const err = Object.assign(new Error(secret), { code: 'ECONNRESET' });
  err.stack =
    'Error: ' +
    secret +
    '\n    at read (/Users/' +
    secret +
    '/server/photos.ts:81:9)\n    at ' +
    secret;
  serviceFailure('error', 'photos.upload.failure', err);
  assert.match(
    lines[0],
    /photos.upload.failure.*ECONNRESET\n {4}at server\/photos.ts:81:9/,
  );
  assert.match(
    serviceLogLine('info', 'http.request', {
      method: 'GET',
      path: '/api/photos',
      status: 200,
      durationMs: 5,
    }),
    /^\d\d:\d\d:\d\d GET +\/api\/photos +200 5ms/,
  );
  assert.equal(
    errorDetails(Object.assign(new Error(secret), { name: secret })).errorType,
    'UnknownError',
  );
  const app = express();
  installRequestLogging(app, { origin });
  app.get('/api/photos', (_, res) => res.end());
  const base = await listen(t, app);
  process.env.LOG_HTTP_REQUESTS = 'false';
  await fetch(base + '/api/photos');
  assert.equal(lines.length, 1);
  await fetch(base + '/api/missing');
  assert.equal(lines.length, 2);
  process.env.LOG_LEVEL = 'error';
  serviceLog('warn', 'probe', {});
  assert.equal(lines.length, 2);
});

test(
  'backend verification failures are correlated without exposing email or Cloudinary credentials',
  { skip: !process.env.IAM_TEST_MONGODB_URI },
  async (t) => {
    const { records } = capture(t);
    const reject = async () => {
      throw Object.assign(new Error(secret), {
        code: 'EAUTH',
        responseCode: 401,
      });
    };
    const f = await fixture(t, undefined, undefined, undefined, {
      emailProvider: 'brevo',
      verifyEmail: reject,
      workspaceAccess: {
        adminEmails: new Set(),
        mail: { send: reject, verify: reject },
      },
      storage: { upload: reject, remove: reject, verify: reject },
    });
    const reset = await f.call('access/reset/request', {
      email: secret + '@example.test',
    });
    assert.equal(reset.status, 503);
    const correlated = records().filter(
      (entry) => entry.requestId === reset.headers.get('x-request-id'),
    );
    assert.equal(correlated.filter((r) => r.errorCode === 'EAUTH').length, 1);
    assert.equal(
      correlated.find((r) => r.event === 'http.request')?.path,
      '/api/workspace/access/reset/request',
    );
    assert.equal(correlated.length, 2);
    for (const provider of ['email', 'cloudinary']) {
      const result = await f.call('system-health/verify', { provider });
      assert.equal(result.status, 200);
      const id = result.headers.get('x-request-id');
      const entries = records().filter((line) => line.requestId === id);
      assert.equal(entries.filter((r) => r.event === 'http.request').length, 1);
      assert.equal(
        entries.filter((r) => r.event === provider + '.verification.failure')
          .length,
        1,
      );
      assert.equal(
        entries.find((r) => r.errorCode === 'EAUTH')?.providerStatus,
        401,
      );
    }
  },
);

test('multiple route templates and nested failures never expose identifiers', async (t) => {
  const { records } = capture(t);
  const app = express();
  installRequestLogging(app, { origin });
  const router = express.Router();
  router.get(['/', '/:id'], (_req, res) => res.end());
  router.post('/transfer/:token', () => {
    throw new Error(secret);
  });
  app.use('/api/workspace/packages', router);
  // When the quotation runtime is disabled, middleware handles this probe.
  app.use('/api/workspace/quotations', (_req, res) =>
    res.json({ enabled: false }),
  );
  const handle: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    requestFailure(error);
    res.status(500).end();
  };
  app.use(handle);
  const base = await listen(t, app);
  const url = base + '/api/workspace/packages';
  await fetch(url);
  await fetch(url + '/' + secret);
  await fetch(url + '/transfer/' + secret, { method: 'POST' });
  await fetch(base + '/api/workspace/quotations/status?token=' + secret);
  assert.deepEqual(
    records().map((r) => r.path),
    [
      '/api/workspace/packages',
      '/api/workspace/packages/:id',
      '/api/workspace/packages/transfer/:token',
      '/api/workspace/quotations/status',
    ],
  );
});

test('production fatal errors report once and terminate without printing secrets', async () => {
  for (const failureOrigin of ['uncaughtException', 'unhandledRejection']) {
    const trigger =
      failureOrigin === 'uncaughtException'
        ? 'setImmediate(()=>{throw error})'
        : 'Promise.reject(error)';
    const reserve = createServer();
    reserve.listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const address = reserve.address();
    assert.ok(address && typeof address !== 'string');
    await new Promise<void>((resolve) => reserve.close(() => resolve()));
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        "await import('./server/index.ts');const error=new Error(process.env.CANARY);" +
          trigger,
      ],
      {
        env: {
          NODE_ENV: 'production',
          PATH: process.env.PATH,
          HOST: '127.0.0.1',
          PORT: String(address.port),
          MONGODB_URI: 'mongodb://127.0.0.1:1/?directConnection=true',
          MONGODB_DB: 'isolated_logging_test',
          SITE_ORIGIN: origin,
          STUDIO_ORIGIN: studioOrigin,
          CANARY: secret,
        },
        timeout: 15000,
      },
    );
    let output = '';
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.stdout.resume();
    const [code] = await once(child, 'close');
    assert.equal(code, 1);
    assert.ok(!output.includes(secret));
    const records = output
      .trim()
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 1);
    assert.equal(records[0].event, 'process.fatal');
    assert.equal(records[0].origin, failureOrigin);
    assert.equal(records[0].stack, undefined);
  }
});
