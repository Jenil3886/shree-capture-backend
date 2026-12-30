import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MongoClient } from 'mongodb';
import { createApp } from '../server/app.js';
import { isLoopbackMongoUri } from '../server/config/environment.js';
import { studioCollections } from '../server/database/database.js';

const uri = process.env.COLD_START_TEST_MONGODB_URI;

test(
  '20 cold starts with a two-connection pool and delayed indexes',
  {
    skip: !uri,
    timeout: 180_000,
  },
  async (t) => {
    assert.ok(
      isLoopbackMongoUri(uri!),
      'Use a disposable loopback replica set with test commands enabled.',
    );
    const database = 'crew_test_' + randomUUID().replaceAll('-', '');
    const appName = 'cold-start-' + database;
    const admin = new MongoClient(uri!);
    const db = admin.db(database);
    t.after(async () => {
      try {
        await admin
          .db('admin')
          .command({ configureFailPoint: 'failCommand', mode: 'off' });
        await db.dropDatabase();
      } finally {
        await admin.close();
      }
    });
    const users = [
      {
        _id: 'synthetic@example.test',
        emailNormalized: 'synthetic@example.test',
        role: 'owner' as const,
        passwordHash: 'synthetic-test-placeholder',
        revision: 4,
        createdAt: new Date('2020-01-01'),
      },
    ];
    await studioCollections(db).users.insertMany(users);
    await db.collection('teamLedger').insertMany(
      Array.from({ length: 500 }, (_, i) => ({
        member: 'synthetic',
        seq: i + 1,
        created: '2020-01-01',
        op: { type: 'credit', source: 'historical' },
      })),
    );
    await admin.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: 'alwaysOn',
      data: {
        appName,
        failCommands: ['createIndexes'],
        blockConnection: true,
        blockTimeMS: 100,
      },
    });
    const durations: number[] = [];
    for (let cycle = 0; cycle < 20; cycle++) {
      const client = new MongoClient(uri!, {
        appName,
        minPoolSize: 0,
        maxPoolSize: 2,
        maxConnecting: 1,
        waitQueueTimeoutMS: 3000,
        serverSelectionTimeoutMS: 5000,
        monitorCommands: true,
      });
      let active = 0;
      let peak = 0;
      let checkoutsFailed = 0;
      client.on('connectionCheckOutFailed', () => checkoutsFailed++);
      client.on('commandStarted', ({ commandName }) => {
        if (commandName === 'createIndexes') peak = Math.max(peak, ++active);
      });
      const finished = ({ commandName }: { commandName: string }) => {
        if (commandName === 'createIndexes') active--;
      };
      client.on('commandSucceeded', finished);
      client.on('commandFailed', finished);
      const started = performance.now();
      try {
        await client.connect();
        const app = await createApp({
          db: client.db(database),
          auth: {
            origin: 'http://127.0.0.1:5310',
            studioOrigin: 'http://127.0.0.1:5311',
            secure: false,
            sameSite: 'lax',
          },
          workspaceAccess: { adminEmails: new Set() },
        });
        app.emit('shutdown');
        durations.push(Math.round(performance.now() - started));
        assert.equal(peak, 1);
        assert.equal(active, 0);
        assert.equal(checkoutsFailed, 0);
      } finally {
        await client.close();
      }
    }
    assert.deepEqual(await studioCollections(db).users.find().toArray(), users);
    assert.equal(await db.collection('teamLedger').countDocuments(), 500);
    assert.ok(await studioCollections(db).users.indexExists('accessRoleId_1'));
    assert.ok(
      await studioCollections(db).accessRoles.indexExists('personal.liveId_1'),
    );
    t.diagnostic(
      JSON.stringify({
        cycles: durations.length,
        durationsMs: durations,
        peakIndexConcurrency: 1,
        checkoutFailures: 0,
      }),
    );
  },
);
