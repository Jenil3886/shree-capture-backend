import type { Express } from 'express';
import type { WorkspaceAuthOptions } from '../modules/auth/workspaceAuth.js';

export function mountApiOrigins(
  app: Express,
  auth: Pick<WorkspaceAuthOptions, 'origin' | 'studioOrigin'>,
) {
  app.use('/api', (req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const origin = req.get('Origin');
    res.vary('Origin');
    res.set('X-Content-Type-Options', 'nosniff');

    const workspace = /^\/workspace(?:\/|$)/i.test(req.path);
    const allowed =
      origin !== undefined &&
      (origin === auth.studioOrigin || (!workspace && origin === auth.origin));
    if (allowed) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Expose-Headers', 'X-Request-ID, Retry-After');
    }
    if (req.method === 'OPTIONS') {
      if (!allowed) {
        res.status(403).end();
        return;
      }
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.status(204).end();
      return;
    }
    const mutation = req.method !== 'GET' && req.method !== 'HEAD';
    if (!allowed && (mutation || (workspace && origin !== undefined))) {
      res.set('Cache-Control', 'no-store');
      res
        .status(403)
        .json({ message: 'This request must come from the studio website.' });
      return;
    }
    next();
  });
}
