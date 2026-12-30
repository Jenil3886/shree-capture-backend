import type { Express } from 'express';
import type { systemHealth } from './systemHealth.js';

export function mountHealthRoutes(
  app: Express,
  health: ReturnType<typeof systemHealth>,
) {
  app.get('/livez', (_req, res) =>
    res.set('Cache-Control', 'no-store').status(200).json({ status: 'ok' }),
  );
  app.get(['/readyz', '/healthz'], async (_req, res) => {
    const ready = (await health.database()).status === 'operational';
    res.set('Cache-Control', 'no-store');
    if (!ready) res.set('Retry-After', '2');
    res
      .status(ready ? 200 : 503)
      .json({ status: ready ? 'ok' : 'unavailable' });
  });
}
