import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import type { Input } from './build.js';
import { inventory, sha, type Manifest } from './storage.js';
import type { Job } from './jobs.js';

const origin = 'https://shreecapture.onrender.com';
export const documentPath = (path: string) =>
  path === '/' ? 'index.html' : path.slice(1) + '/index.html';
function elements(html: string) {
  const all: DefaultTreeAdapterMap['element'][] = [];
  function walk(node: DefaultTreeAdapterMap['node']) {
    if ('tagName' in node) all.push(node);
    if ('childNodes' in node) node.childNodes.forEach(walk);
  }
  walk(parse(html));
  return all.map((node) => ({
    tag: node.tagName,
    attrs: Object.fromEntries(node.attrs.map((a) => [a.name, a.value])),
    text: node.childNodes.map((c) => ('value' in c ? c.value : '')).join(''),
  }));
}
export async function validate(
  dir: string,
  job: Pick<Job, 'source' | 'approval' | 'release' | 'checksum'>,
  input: Input,
  history: Manifest['history'],
): Promise<Manifest> {
  const site = join(dir, 'site'),
    read = (file: string) => readFile(join(site, file), 'utf8');
  const { files, bytes } = await inventory(site);
  const routes = Object.keys(input.pages).sort();
  assert(routes.length && routes.length <= 100);
  assert.deepEqual(JSON.parse(await read('cms-routes.json')).sort(), routes);
  assert(!/<(?:\w+:)?loc\b/i.test(await read('sitemap.xml')));
  assert(!/sitemap:/i.test(await read('robots.txt')));
  const assets = new Set(
    Object.values(input.records).flatMap((r) =>
      r.assets.flatMap((a) => [a.url, ...(a.variants ?? []).map((v) => v.url)]),
    ),
  );
  for (const v of Object.values(input.identity))
    if (typeof v === 'string' && v.startsWith('/api/branding/')) assets.add(v);
  const check = (url: string, base: string) => {
    if (url.startsWith('data:image/')) return;
    const u = new URL(url, base);
    assert(
      u.origin === origin &&
        (Object.hasOwn(files, decodeURIComponent(u.pathname.slice(1))) ||
          assets.has(u.pathname)),
      'Missing dependency ' + u.pathname,
    );
  };
  const metadata: Manifest['metadata'] = {};
  const expected = new Set([
    ...routes.map(documentPath),
    '404.html',
    'studio/login/index.html',
    'packages/shared/index.html',
  ]);
  for (const file of Object.keys(files)) {
    if (file.endsWith('.css')) {
      for (const match of (await read(file)).matchAll(
        /url\(["']?([^"')]+)["']?\)/g,
      ))
        if (!match[1].startsWith('data:')) check(match[1], origin + '/' + file);
    }
    if (!file.endsWith('.html')) continue;
    assert(expected.delete(file), 'Unexpected document ' + file);
    const text = await read(file);
    assert(
      !/mongodb(?:\+srv)?:\/\/|-----BEGIN .*PRIVATE KEY|\/api\/workspace\/|\/originals\/|passwordHash|__website-preview|"(?:drafts|privateKey|accessToken)"\s*:/i.test(
        text,
      ),
    );
    const all = elements(text);
    const meta = (name: string) => {
      const values = all.filter(
        (e) =>
          e.tag === 'meta' &&
          (e.attrs.name === name || e.attrs.property === name),
      );
      assert.equal(values.length, 1, name);
      return values[0].attrs.content;
    };
    assert(meta('robots').includes('noindex'));
    const path = routes.find((p) => documentPath(p) === file);
    for (const { tag, attrs: a } of all) {
      if (a.src && ['script', 'source', 'img'].includes(tag))
        check(a.src, origin + '/' + file);
      if (
        tag === 'link' &&
        ['stylesheet', 'preload', 'modulepreload', 'icon'].includes(a.rel) &&
        a.href
      )
        check(a.href, origin + '/' + file);
      for (const item of (a.srcset || a.imagesrcset || '')
        .split(',')
        .filter(Boolean))
        check(item.trim().split(/\s/)[0], origin + '/' + file);
      if (tag === 'a' && a.href && path) {
        const url = new URL(a.href, origin + path);
        assert(['https:', 'tel:', 'mailto:'].includes(url.protocol));
        if (url.origin === origin)
          assert(
            routes.includes(url.pathname) || url.pathname === '/studio/login',
            url.pathname,
          );
      }
    }
    if (!path) continue;
    const row = input.pages[path],
      seo = row.body.seo!;
    const canonical = origin + path;
    assert.deepEqual(
      all.filter((e) => e.attrs.rel === 'canonical').map((e) => e.attrs.href),
      [canonical],
    );
    assert.deepEqual(
      all.filter((e) => e.tag === 'title').map((e) => e.text),
      [seo.title],
    );
    assert.equal(all.filter((e) => e.tag === 'h1').length, 1);
    assert.equal(meta('description'), seo.description);
    assert.equal(meta('og:url'), canonical);
    assert.equal(meta('og:title'), seo.socialTitle ?? seo.title);
    assert.equal(
      meta('og:description'),
      seo.socialDescription ?? seo.description,
    );
    assert(meta('og:image').startsWith(origin + '/'));
    check(meta('og:image'), origin);
    const data = JSON.parse(
      all.find((e) => e.attrs.id === 'cms-release')!.text,
    );
    assert.equal(data.release, job.release);
    assert(
      JSON.parse(all.find((e) => e.attrs.type === 'application/ld+json')!.text)[
        '@graph'
      ].length,
    );
    metadata[row.id] = {
      canonical,
      title: seo.title,
      description: seo.description,
      socialTitle: meta('og:title'),
      image: meta('og:image'),
      robots: meta('robots'),
    };
  }
  assert.equal(expected.size, 0);
  assert.equal(new Set(history.map((h) => h.from)).size, history.length);
  for (const { from, to, contentId } of history) {
    assert(
      /^\/(services|story|work\/(category|gallery))\/[a-z0-9-]+$/.test(from) &&
        !routes.includes(from),
    );
    assert(
      to === null
        ? !Object.values(input.pages).some((r) => r.id === contentId)
        : input.pages[to]?.id === contentId,
    );
  }
  return {
    release: job.release,
    source: job.source,
    checksum: job.checksum,
    approval: job.approval,
    files,
    bytes,
    routes,
    history,
    metadata,
    created: new Date().toISOString(),
    inputHash: sha(await readFile(join(dir, 'input.json'))),
  };
}
