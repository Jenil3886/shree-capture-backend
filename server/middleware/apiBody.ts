import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';

export function mountApiBody(app: Express) {
  const authJson = express.json({ limit: '4kb' });
  const enquiryJson = express.json({ limit: '8kb' });
  const memberJson = express.json({ limit: '512kb' });
  const commandJson = express.json({ limit: '128kb' });
  const packageTransferJson = express.json({ limit: '9mb' });
  app.use(
    '/api',
    (req, res, next) => {
      if (
        /^\/workspace\/packages\/transfer\/(?:export|preview|import)\/?$/.test(
          req.path,
        )
      )
        return packageTransferJson(req, res, next);
      if (req.path === '/workspace/profile') return memberJson(req, res, next);
      if (/^\/workspace\/members(?:\/[^/]+)?\/?$/i.test(req.path))
        return memberJson(req, res, next);
      if (
        /^\/workspace\/(?:assignments|editing|billing|team-payments)\/?$/i.test(
          req.path,
        )
      )
        return commandJson(req, res, next);
      if (
        req.path.startsWith('/workspace/structured-estimates/') ||
        req.path.startsWith('/workspace/quotations/') ||
        /^\/workspace\/packages(?:\/|$)/.test(req.path)
      )
        return memberJson(req, res, next);
      if (
        /^\/workspace\/(?:editorial-media(?:\/|$)|(?:website\/)?commands\/?$)/i.test(
          req.path,
        )
      )
        return commandJson(req, res, next);
      if (/^\/enquiries\/?$/i.test(req.path))
        return enquiryJson(req, res, next);
      return authJson(req, res, next);
    },
    cookieParser(),
  );
}
