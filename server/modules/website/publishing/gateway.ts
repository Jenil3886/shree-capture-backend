import type { Manifest } from './storage.js';

// Web-standard subset of a private R2 binding. This entry point has no control routes.
export interface Reader {
  get(
    key: string,
  ): Promise<{ etag: string; arrayBuffer(): Promise<ArrayBuffer> } | null>;
}
export interface Pointer {
  release: string;
  hash: string;
  previous: string[];
  // Only historical assets explicitly approved for the current release may survive.
  retained?: Record<string, string>;
}
export const pointerKey = 'staging/current';
export const prefix = (hash: string) => 'staging/releases/' + hash + '/';
export const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
export async function checksum(data: Uint8Array) {
  const sum = await crypto.subtle.digest('SHA-256', new Uint8Array(data));
  return Array.from(new Uint8Array(sum), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
}
export async function readPointer(store: Reader) {
  const obj = await store.get(pointerKey);
  if (!obj) return null;
  const value: Pointer = JSON.parse(
    new TextDecoder().decode(await obj.arrayBuffer()),
  );
  if (
    !value.release ||
    value.previous.length > 5 ||
    ![value.hash, ...value.previous].every((x) => /^[a-f0-9]{64}$/.test(x))
  )
    throw Error('Invalid pointer');
  return { value, etag: obj.etag };
}
export async function retrieve(store: Reader, key: string, hash: string) {
  const obj = await store.get(key);
  if (!obj) throw Error('Missing object');
  const body = new Uint8Array(await obj.arrayBuffer());
  if ((await checksum(body)) !== hash) throw Error('Digest mismatch');
  return body;
}
export async function receipt(store: Reader, hash: string) {
  const m: Manifest = JSON.parse(
    new TextDecoder().decode(
      await retrieve(store, prefix(hash) + 'manifest.json', hash),
    ),
  );
  if (m.source.environment !== 'staging-noindex')
    throw Error('Wrong environment');
  return m;
}
const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  xml: 'application/xml',
  json: 'application/json',
  ico: 'image/x-icon',
};
const headers = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};
export async function serve(
  store: Reader,
  ptr: Pointer,
  path: string,
  head = false,
) {
  let hash = ptr.hash;
  let m = await receipt(store, hash);
  if (m.release !== ptr.release) throw Error('Release mismatch');
  const h = {
    ...headers,
    'X-Website-Release': m.release,
    'X-Website-Artifact': hash,
  };
  const rule = m.history.find((x) => x.from === path);
  if (rule) {
    if (rule.to === null)
      return new Response(null, { status: 410, headers: h });
    if (
      !/^\/[a-z0-9/-]+$/.test(rule.to) ||
      rule.to.startsWith('//') ||
      !m.routes.includes(rule.to)
    )
      throw Error('Invalid rule');
    return new Response(null, {
      status: 308,
      headers: { ...h, Location: rule.to },
    });
  }
  const page =
    m.routes.includes(path) ||
    ['/studio/login', '/packages/shared'].includes(path);
  let file = page
    ? path === '/'
      ? 'index.html'
      : path.slice(1) + '/index.html'
    : path.slice(1);
  if (path.startsWith('/assets/') && !Object.hasOwn(m.files, file)) {
    for (const prior of ptr.previous) {
      const old = await receipt(store, prior);
      if (
        Object.hasOwn(old.files, file) &&
        ptr.retained?.[file] === old.files[file]
      ) {
        hash = prior;
        m = old;
        break;
      }
    }
  }
  const ext = file.split('.').pop()!;
  const missing =
    !Object.hasOwn(m.files, file) ||
    !Object.hasOwn(types, ext) ||
    (!page && ['html', 'json'].includes(ext));
  if (missing) file = '404.html';
  const body = await retrieve(
    store,
    prefix(hash) + 'site/' + file,
    m.files[file],
  );
  return new Response(head ? null : body, {
    status: missing ? 404 : 200,
    headers: { ...h, 'Content-Type': missing ? types.html : types[ext] },
  });
}

function publicReadPath(path: string) {
  return (
    [
      '/api/enquiries/contact',
      '/api/photos',
      '/api/packages',
      '/api/website/release',
      '/api/website/page',
      '/api/website/shell',
      '/api/website/collection',
    ].includes(path) ||
    /^\/api\/packages\/(category\/[\w-]+\/pdf|shared\/[\w-]+(?:\/(cover|pdf))?)$/.test(
      path,
    ) ||
    /^\/api\/branding\/assets\/[a-f0-9-]{36}$/.test(path) ||
    /^\/api\/editorial-media\/[a-f0-9-]{36}\/[a-z0-9]+\/\d+$/.test(path)
  );
}

interface Env {
  STAGING_ARCHIVE: Reader;
  PUBLISH_TARGET: string;
  SERVE_ENABLED: string;
  STAGING_HOST: string;
}
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    const unavailable = () => new Response(null, { status: 503, headers });
    if (
      env.PUBLISH_TARGET !== 'staging' ||
      Object.keys(env).some((k) =>
        /MONGO|DATABASE|FIXTURE|SYNTHETIC|^VITE_|^SHREE_/i.test(k),
      ) ||
      env.SERVE_ENABLED !== '1' ||
      url.protocol !== 'https:' ||
      url.host !== env.STAGING_HOST ||
      !url.hostname.startsWith('staging-')
    )
      return unavailable();
    try {
      if (url.pathname.startsWith('/api/')) {
        const post =
          req.method === 'POST' &&
          ['/api/enquiries', '/api/frontend-errors'].includes(url.pathname);
        const read =
          ['GET', 'HEAD'].includes(req.method) && publicReadPath(url.pathname);
        if (
          (!read && !post) ||
          /%|\\|\/\//.test(url.pathname) ||
          (post && req.headers.get('Origin') !== url.origin)
        )
          return new Response(null, { status: 403, headers });
        const forwarded = new Headers();
        for (const name of [
          'content-type',
          'origin',
          'accept',
          'range',
          'idempotency-key',
        ]) {
          const value = req.headers.get(name);
          if (value) forwarded.set(name, value);
        }
        const result = await fetch(
          'https://shree-capture-api.onrender.com' + url.pathname + url.search,
          {
            method: req.method,
            body: post ? req.body : null,
            headers: forwarded,
            redirect: 'manual',
            cache: 'no-store',
          },
        );
        if (result.status >= 300 && result.status < 400) return unavailable();
        const responseHeaders = new Headers(headers);
        for (const name of [
          'content-type',
          'content-disposition',
          'retry-after',
          'content-range',
          'accept-ranges',
        ]) {
          const value = result.headers.get(name);
          if (value) responseHeaders.set(name, value);
        }
        return new Response(result.body, {
          status: result.status,
          headers: responseHeaders,
        });
      }
      if (!['GET', 'HEAD'].includes(req.method))
        return new Response(null, { status: 405, headers });
      const current = await readPointer(env.STAGING_ARCHIVE);
      if (!current) return unavailable();
      return await serve(
        env.STAGING_ARCHIVE,
        current.value,
        url.pathname.replace(/\/+$/, '') || '/',
        req.method === 'HEAD',
      );
    } catch {
      return unavailable();
    }
  },
};
