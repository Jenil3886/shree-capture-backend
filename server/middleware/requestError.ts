import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { requestFailure } from '../infrastructure/logging/serviceLog.js';
import { SessionAlreadyReplaced } from '../modules/auth/workspaceAuth.js';

export const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  requestFailure(error);
  if (res.headersSent) {
    _next(new Error('Request failed after the response began.'));
    return;
  }
  if (error instanceof SessionAlreadyReplaced) {
    res.status(409).json({
      message:
        'This browser session has changed. Check which account is signed in and try again.',
    });
    return;
  }
  if (error instanceof multer.MulterError) {
    res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      message:
        error.code === 'LIMIT_FILE_SIZE'
          ? 'Images must be 8 MB or smaller.'
          : 'Invalid photo upload.',
    });
    return;
  }
  if (error?.status === 400 || error?.status === 413) {
    res.status(error.status).json({ message: 'Invalid request.' });
    return;
  }
  const unavailable =
    [
      'MongoServerSelectionError',
      'MongoNetworkError',
      'MongoNetworkTimeoutError',
      'MongoOperationTimeoutError',
      'MongoNotConnectedError',
      'MongoWaitQueueTimeoutError',
      'WaitQueueTimeoutError',
    ].includes(error?.name) ||
    // Session read deadlines use a DOM TimeoutError from the Mongo driver.
    (error instanceof DOMException && error.name === 'TimeoutError');
  if (unavailable) res.set('Retry-After', '2');
  res.status(unavailable ? 503 : 500).json({
    message:
      'The studio service could not complete the request. Please try again.',
  });
};
