import type { Db } from 'mongodb';
import { Router } from 'express';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { websiteCollections } from '../storage.js';
import { digest } from '../publication.js';
import { jobs, type Job } from './jobs.js';
import { LocalStore, type Manifest, sha } from './storage.js';
import { documentPath } from './validate.js';

export async function manifestFor(store: LocalStore, job: Job) {
  const m: Manifest = JSON.parse(
    await readFile(join(store.path(job.folder!), 'manifest.json'), 'utf8'),
  );
  if (
    digest(m) !== job.artifact ||
    m.release !== job.release ||
    m.source.environment !== 'local-noindex'
  )
    throw Error('Invalid receipt');
  return m;
}
export function delivery(db: Db, store: LocalStore) {
  const router = Router(),
    c = jobs(db);
  router.get(/.*/, async (req, res) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    const path = req.path.replace(/\/+$/, '') || '/';
    const current = (
      await websiteCollections(db).state.findOne({ _id: 'website' })
    )?.active;
    if (!current) return res.sendStatus(503);
    let job = await c.findOne({ release: current });
    if (!job) return res.sendStatus(503);
    let m = await manifestFor(store, job);
    res.set('X-Website-Release', current);
    const rule = m.history.find((h) => h.from === path);
    if (rule)
      return rule.to
        ? res.redirect(308, rule.to)
        : res.status(410).send('This page has been retired.');
    let file = m.routes.includes(path) ? documentPath(path) : path.slice(1);
    if (path.startsWith('/assets/') && !Object.hasOwn(m.files, file)) {
      for await (const old of c
        .find({ stage: 'verified' })
        .sort({ updatedAt: -1 })
        .limit(5)) {
        const prior = await manifestFor(store, old);
        if (Object.hasOwn(prior.files, file)) {
          job = old;
          m = prior;
          break;
        }
      }
    }
    if (!Object.hasOwn(m.files, file)) {
      res.status(404);
      file = '404.html';
    }
    const data = await readFile(join(store.path(job.folder!), 'site', file));
    if (sha(data) !== m.files[file]) return res.sendStatus(503);
    if (file.startsWith('assets/'))
      res.set('Cache-Control', 'public,max-age=31536000,immutable');
    res.type(extname(file) || 'application/octet-stream');
    if (file.endsWith('.html')) {
      res.vary('Accept-Encoding');
      if (req.acceptsEncodings('gzip', 'identity') === 'gzip')
        return res
          .set('Content-Encoding', 'gzip')
          .send(await promisify(gzip)(data));
    }
    res.send(data);
  });
  return router;
}
