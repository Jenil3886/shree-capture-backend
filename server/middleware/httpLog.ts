import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express, Request } from 'express';
import {
  errorDetails,
  requestContext,
  serviceLog,
  type RequestLogContext,
} from '../infrastructure/logging/serviceLog.js';

type Origins = {
  origin: string;
  studioOrigin?: string;
  quotationOrigin?: string;
};
type LogRequest = IncomingMessage & Partial<Pick<Request, 'route'>>;
const services = new Set([
  'workspace',
  'studio',
  'enquiries',
  'photos',
  'quotation',
  'packages',
  'frontend-errors',
]);
const mounts = new Set([
  'quotations',
  'quotations/operations',
  'quotations/historical/review',
  'packages',
  'packages/transfer',
  'structured-estimates',
  'team-payments',
  'members',
  'members/catalogue',
  'billing',
  'editing',
  'assignments',
  'operations',
  'sales',
  'clients',
  'backups',
  'system-health',
  'team',
  'access',
]);

// Express route.path is the registered template. baseUrl and originalUrl can
// contain real identifiers, so never interpolate them into the output.
function safePath(req: LogRequest, service: string, path: string) {
  const prefix = service === 'other' ? '/api' : '/api/' + service;
  const registered = req.route?.path;
  const routes = Array.isArray(registered) ? registered : [registered];
  // Express unwinds baseUrl before calling a parent error handler. Reconstruct
  // only known static mounts, never values from the parameter positions.
  const parts = path
    .replace(/\/$/, '')
    .slice(prefix.length)
    .split('/')
    .filter(Boolean);
  for (const route of routes) {
    if (typeof route !== 'string' || !route.startsWith('/')) continue;
    if (/^\/api(?:\/|$)/i.test(route)) return route;
    const template = route.split('/').filter(Boolean);
    const offset = parts.length - template.length;
    if (
      offset < 0 ||
      !template.every(
        (segment, i) =>
          segment.startsWith(':') ||
          segment.toLowerCase() === parts[offset + i],
      )
    )
      continue;
    const mount = parts.slice(0, offset).join('/');
    if (mount && !mounts.has(mount)) continue;
    return prefix + (mount ? '/' + mount : '') + (route === '/' ? '' : route);
  }
  if (path === prefix || path === prefix + '/') return prefix;
  // Requests rejected by CORS, authentication or JSON parsing may not have a route.
  const suffix = path.slice(prefix.length + 1).replace(/\/$/, '');
  if (service === 'workspace' || service === 'studio') {
    if (
      mounts.has(suffix) ||
      suffix === 'quotations/status' ||
      /^(?:session(?:\/changes)?|login|logout|profile|dashboard|estimates|commands|records|bootstrap-status)$/.test(
        suffix,
      )
    )
      return prefix + '/' + suffix;
  }
  return prefix + '/:unmatched';
}

function threshold(value: string | undefined, fallback: number) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}
function totals() {
  return {
    completed: 0,
    disconnected: 0,
    serverErrors: 0,
    authFailures: 0,
    over250ms: 0,
    over1s: 0,
    over2s: 0,
  };
}
type Totals = ReturnType<typeof totals>;

const failures: Record<number, string> = {
  400: 'Invalid request',
  401: 'Authentication required or failed',
  403: 'Access denied',
  404: 'Resource not found',
  408: 'Request timed out',
  409: 'Conflict',
  413: 'Request too large',
  422: 'Validation failed',
  429: 'Rate limit exceeded',
  500: 'Internal server error',
  502: 'Upstream service failure',
  503: 'Service unavailable',
  504: 'Upstream timeout',
};

export function observeRequest(
  req: LogRequest,
  res: ServerResponse,
  origins: Origins,
  next: (id: string) => void,
  metrics?: Totals,
) {
  const requestId = randomUUID();
  res.setHeader('X-Request-ID', requestId);
  const started = performance.now();
  const path = (req.url ?? '').split('?', 1)[0].toLowerCase();
  const area = path.split('/', 3)[2];
  const service = services.has(area) ? area : 'other';
  const origin = req.headers.origin;
  const matches = origin
    ? (['studioOrigin', 'origin', 'quotationOrigin'] as const).filter(
        (key) => origins[key] === origin,
      )
    : [];
  const source =
    matches.length !== 1
      ? 'unknown'
      : matches[0] === 'origin'
        ? 'website'
        : matches[0] === 'studioOrigin'
          ? 'studio'
          : 'quotation';
  const method = req.method;
  const login =
    method === 'POST' && /^\/api\/(?:studio|workspace)\/login\/?$/.test(path);
  const context: RequestLogContext = { requestId, reported: new WeakSet() };
  const slowMs = threshold(process.env.LOG_SLOW_REQUEST_MS, 500);
  const verySlowMs = Math.max(
    slowMs,
    threshold(process.env.LOG_VERY_SLOW_REQUEST_MS, 2000),
  );
  const enabled = !/^(?:false|0)$/i.test(
    process.env.LOG_HTTP_REQUESTS ?? 'true',
  );
  let done = false;
  let timeout = false;
  let aborted = false;
  function complete(error?: unknown) {
    if (done) return;
    done = true;
    req.socket.off('timeout', onTimeout);
    const elapsed = performance.now() - started;
    const durationMs = Math.round(elapsed);
    const disconnected = !res.writableFinished;
    const status = disconnected && !res.headersSent ? null : res.statusCode;
    const stream = String(res.getHeader('content-type') ?? '').startsWith(
      'text/event-stream',
    );
    const details =
      context.failure ?? (error ? errorDetails(error) : undefined);
    const outcome =
      timeout ||
      status === 408 ||
      status === 504 ||
      details?.errorType.endsWith('TimeoutError') ||
      details?.errorCode === 'ETIMEDOUT'
        ? 'timeout'
        : error
          ? 'failed'
          : disconnected
            ? aborted || !req.complete
              ? 'aborted'
              : 'disconnected'
            : 'completed';
    if (metrics && !stream) {
      if (disconnected) metrics.disconnected++;
      else {
        metrics.completed++;
        if (res.statusCode >= 500) metrics.serverErrors++;
        if (login && status === 401) metrics.authFailures++;
        if (durationMs > 250) metrics.over250ms++;
        if (durationMs > 1000) metrics.over1s++;
        if (durationMs > 2000) metrics.over2s++;
      }
    }
    const slow = stream
      ? undefined
      : elapsed > verySlowMs
        ? 'very-slow'
        : elapsed > slowMs
          ? 'slow'
          : undefined;
    const failed = status !== null && status >= 400;
    const level =
      (status !== null && status >= 500) || error
        ? 'error'
        : failed || details || slow || timeout || (disconnected && !stream)
          ? 'warn'
          : 'info';
    if (!enabled && level === 'info') return;
    const length = res.getHeader('content-length');
    const responseBytes =
      method === 'HEAD' || status === 204 || status === 304
        ? 0
        : !disconnected &&
            length !== undefined &&
            Number.isSafeInteger(Number(length))
          ? Number(length)
          : undefined;
    serviceLog(level, 'http.request', {
      requestId,
      method,
      path: safePath(req, service, path),
      service,
      source,
      status,
      durationMs,
      authenticationMs: context.authenticationMs,
      routeMs:
        context.authenticationMs === undefined
          ? undefined
          : Math.max(0, durationMs - context.authenticationMs),
      mongoCommands: context.mongoCommands,
      mongoMs:
        context.mongoMs === undefined
          ? undefined
          : Math.round(context.mongoMs * 10) / 10,
      responseBytes,
      outcome,
      disconnected,
      slow,
      ...(login && { operation: 'login' }),
      ...(stream && { stream: true }),
      ...(failed &&
        status && {
          errorType: 'HttpError',
          errorCode: status,
          message: failures[status] ?? 'Request failed',
        }),
      ...(outcome === 'timeout' && {
        errorType: 'TimeoutError',
        message: 'Request timed out',
      }),
      ...details,
    });
  }
  req.once('aborted', () => {
    aborted = true;
  });
  function onTimeout() {
    timeout = true;
  }
  req.socket.once('timeout', onTimeout);
  req.once('error', (error) => {
    context.failure ??= errorDetails(error);
  });
  res.once('error', complete);
  res.once('finish', () => complete());
  res.once('close', () => complete());
  requestContext.run(context, () => next(requestId));
}

export function installRequestLogging(app: Express, origins: Origins) {
  const metrics = process.env.NODE_ENV === 'production' ? totals() : undefined;
  if (metrics) {
    let started = Date.now();
    const timer = setInterval(() => {
      if (metrics.completed || metrics.disconnected)
        serviceLog('info', 'http.metrics', {
          windowSeconds: Math.round((Date.now() - started) / 1000),
          ...metrics,
        });
      started = Date.now();
      Object.assign(metrics, totals());
    }, 60000);
    timer.unref();
    app.once('shutdown', () => clearInterval(timer));
  }
  app.use((req, res, next) => {
    if (!/^\/api(?:\/|$)/i.test(req.path)) return next();
    observeRequest(
      req,
      res,
      origins,
      (id) => {
        res.locals.requestId = id;
        next();
      },
      metrics,
    );
  });
}
