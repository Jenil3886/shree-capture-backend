import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { getSystemErrorMap } from 'node:util';

type Level = 'info' | 'warn' | 'error';
const levels = { info: 0, warn: 1, error: 2 };
export type RequestLogContext = {
  requestId: string;
  reported: WeakSet<object>;
  failure?: ReturnType<typeof errorDetails>;
  authenticationMs?: number;
  mongoCommands?: number;
  mongoMs?: number;
};
export const requestContext = new AsyncLocalStorage<RequestLogContext>();

function packageVersion() {
  for (const path of ['../../../package.json', '../../../../package.json']) {
    try {
      const { version } = JSON.parse(
        readFileSync(new URL(path, import.meta.url), 'utf8'),
      );
      if (typeof version === 'string') return version;
    } catch {
      // Source and compiled modules have different directory depths.
    }
  }
  return 'unknown';
}

export const applicationVersion = packageVersion();

const knownCodes = new Set([
  ...Array.from(getSystemErrorMap().values(), ([name]) => name),
  'EAUTH',
  'ERATELIMIT',
  'EPROVIDER',
  'ERESPONSE',
  'ECONNECTION',
  'EDNS',
  'EENVELOPE',
  'EMESSAGE',
  'ESOCKET',
  'ETLS',
  'LIMIT_FILE_SIZE',
  'ERR_HTTP_REQUEST_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ABORT_ERR',
]);
const types = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'TimeoutError',
  'AbortError',
  'ConfigurationError',
  'WorkspaceError',
  'EmailDeliveryError',
  'MulterError',
  'ZodError',
  'SessionAlreadyReplaced',
  'MongoServerError',
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoOperationTimeoutError',
  'MongoNotConnectedError',
  'MongoWaitQueueTimeoutError',
  'WaitQueueTimeoutError',
  'MongoPoolClearedError',
  'MongoPoolClosedError',
  'MongoParseError',
  'MongoInvalidArgumentError',
  'MongoBulkWriteError',
  'MongoTransactionError',
  'MongoTopologyClosedError',
  'BadRequestError',
  'PayloadTooLargeError',
  'Refusal',
]);

// Never serialize error.message, cause or the first line of a stack. Provider
// errors can contain credentials, submitted form values and complete URLs.
export function errorDetails(error: unknown) {
  const e = error as {
    code?: unknown;
    http_code?: unknown;
    responseCode?: unknown;
  } | null;
  const name = error instanceof Error ? error.name : '';
  const type =
    name === 'Error' && error instanceof Error ? error.constructor?.name : name;
  const errorType = types.has(type) ? type : 'UnknownError';
  const code = e?.code;
  const providerStatus = e?.http_code ?? e?.responseCode;
  const stack =
    process.env.NODE_ENV === 'development' && error instanceof Error
      ? error.stack
          ?.split('\n')
          .slice(1)
          .flatMap((line) => {
            // Retain code locations only, never absolute paths or argument text.
            const frame =
              /^\s+at .*?\/(server\/[\w/-]+\.[cm]?[jt]s:\d+:\d+)\)?$/.exec(
                line,
              );
            return frame ? [frame[1]] : [];
          })
          .slice(0, 12)
      : undefined;
  return {
    errorType,
    message: errorType.startsWith('Mongo')
      ? 'Database operation failed'
      : errorType === 'EmailDeliveryError'
        ? 'Email delivery failed'
        : errorType === 'TimeoutError'
          ? 'Operation timed out'
          : 'Operation failed',
    ...((typeof code === 'number' && Number.isSafeInteger(code)) ||
    (typeof code === 'string' && knownCodes.has(code))
      ? { errorCode: code }
      : {}),
    ...(typeof providerStatus === 'number' &&
      Number.isInteger(providerStatus) &&
      providerStatus >= 400 &&
      providerStatus <= 599 && { providerStatus }),
    ...(stack?.length && { stack }),
  };
}

function pretty(
  level: Level,
  event: string,
  fields: Record<string, unknown>,
  date: Date,
) {
  const color =
    process.env.NO_COLOR === undefined &&
    (level === 'info' ? process.stdout : process.stderr).isTTY;
  const paint = (n: number, value: string) =>
    color ? '\x1b[' + n + 'm' + value + '\x1b[0m' : value;
  const { method, path, status, durationMs, slow, stack, ...rest } = fields;
  const clock = date.toTimeString().slice(0, 8);
  const severity = level === 'error' ? 31 : level === 'warn' ? 33 : 32;
  const verb = String(method);
  const label = method
    ? [
        paint(
          verb === 'GET'
            ? 36
            : verb === 'POST'
              ? 35
              : verb === 'DELETE'
                ? 31
                : 34,
          verb.padEnd(7),
        ),
        String(path).padEnd(36),
        paint(
          Number(status) >= 500
            ? 31
            : Number(status) >= 400
              ? 33
              : Number(status) >= 300
                ? 36
                : status
                  ? 32
                  : 33,
          String(status ?? '---'),
        ),
      ].join(' ')
    : paint(severity, event);
  const duration =
    durationMs === undefined
      ? ''
      : paint(
          slow === 'very-slow' ? 31 : slow ? 33 : 90,
          String(durationMs) + 'ms' + (slow ? ' ' + slow : ''),
        );
  // Keep the primary terminal columns stable. Ordinary completions and the
  // service already visible in the path do not need duplicate labels.
  const context = Object.entries(method ? rest : { ...rest, status })
    .filter(
      ([k, v]) =>
        v !== undefined &&
        !(
          method &&
          (k === 'service' ||
            k === 'operation' ||
            k === 'disconnected' ||
            (k === 'outcome' && v === 'completed'))
        ),
    )
    .map(([k, v]) => k + '=' + String(v).replace(/\p{Cc}/gu, ' '))
    .join(' ');
  return (
    [clock, label, duration, context].filter(Boolean).join(' ') +
    (Array.isArray(stack) ? '\n    at ' + stack.join('\n    at ') : '')
  );
}

// Only reviewed operational fields may leave the process. No raw requests,
// exception objects, provider payloads or arbitrary structured metadata.
const operationalFields = new Set(
  `
  requestId method path service source status durationMs authenticationMs routeMs mongoCommands mongoMs responseBytes outcome disconnected slow operation stream
  errorType errorCode message stack providerStatus origin hint
  windowSeconds completed serverErrors authFailures over250ms over1s over2s
  host port mode rssMiB phase attempt reason exitCode renderer
  count action removed purpose stage code operationId application kind provider
  storageLevel totalBytes usedBytes availableBytes
  maxPoolSize minPoolSize maxConnecting waitQueueTimeoutMS serverSelectionTimeoutMS connectTimeoutMS backoffMs
`
    .trim()
    .split(/\s+/),
);

export function serviceLogLine(
  level: Level,
  event: string,
  fields: Record<string, unknown>,
) {
  const date = new Date();
  const context = requestContext.getStore();
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!operationalFields.has(key) || value === undefined) continue;
    if (key === 'stack') {
      if (process.env.NODE_ENV === 'development' && Array.isArray(value))
        data.stack = value.filter(
          (frame) =>
            typeof frame === 'string' &&
            /^server\/[\w/-]+\.[cm]?[jt]s:\d+:\d+$/.test(frame),
        );
      continue;
    }
    if (typeof value === 'object' && value !== null) continue;
    data[key] = value;
  }
  if (context && !data.requestId) data.requestId = context.requestId;
  if (process.env.NODE_ENV === 'development')
    return pretty(level, event, data, date);
  return JSON.stringify({
    timestamp: date.toISOString(),
    level,
    version: applicationVersion,
    event,
    ...data,
  });
}

export function serviceLog(
  level: Level,
  event: string,
  fields: Record<string, unknown>,
) {
  const min = process.env.LOG_LEVEL?.toLowerCase();
  if (levels[level] < (min === 'error' ? 2 : min === 'warn' ? 1 : 0)) return;
  console[level](serviceLogLine(level, event, fields));
}

// A provider exception may be caught, rethrown, then translated by Express.
// Log its details once per request, including for detached email deliveries.
export function serviceFailure(
  level: 'warn' | 'error',
  event: string,
  error: unknown,
  fields: Record<string, unknown> = {},
) {
  const context = requestContext.getStore();
  if (context && error && typeof error === 'object') {
    if (context.reported.has(error)) return;
    context.reported.add(error);
  }
  serviceLog(level, event, { ...fields, ...errorDetails(error) });
}

export function requestFailure(error: unknown) {
  const context = requestContext.getStore();
  if (!context) return serviceFailure('error', 'http.request.failure', error);
  if (error && typeof error === 'object' && context.reported.has(error)) return;
  context.failure ??= errorDetails(error);
}
