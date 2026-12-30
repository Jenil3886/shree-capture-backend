import { Router } from 'express';
import { z } from 'zod';
import type { Db } from 'mongodb';
import type { StudioCollections } from '../../database/database.js';
import { WorkspaceError } from '../workspace/workspaceCommands.js';
import { free, assetSchema, localTime } from './equipment.js';
import { type RecordState } from './bookingOperationsModel.js';
import type { Collection } from 'mongodb';
function fail(message: string, status = 409): never {
  throw new WorkspaceError(status, message);
}

export function mountBookingEquipment(
  router: Router,
  db: Db,
  c: StudioCollections,
  ops: Collection<RecordState>,
  assets: Collection<z.infer<typeof assetSchema>>,
) {
  router.get('/equipment', async (req, res) => {
    const range = z
      .object({
        start: z.iso.datetime({ local: true }),
        end: z.iso.datetime({ local: true }),
      })
      .safeParse(req.query);
    if (
      (req.query.start || req.query.end) &&
      (!range.success ||
        ![range.data.start, range.data.end].every((x) =>
          Number.isFinite(localTime(x)),
        ) ||
        range.data.start >= range.data.end)
    )
      fail('Choose a valid availability window.', 422);
    const paging = z
      .object({ page: z.coerce.number().int().min(1).max(100000).default(1) })
      .safeParse(req.query);
    if (!paging.success) return res.sendStatus(400);
    const offset = (paging.data.page - 1) * 25;
    const rows = await ops
      .find(
        { bookingId: { $exists: true } },
        { projection: { bookingId: 1, equipment: 1 } },
      )
      .toArray();
    const holds = rows
      .flatMap((x) =>
        x.equipment.map((r) => ({ ...r, bookingId: x.bookingId })),
      )
      .sort(
        (a, b) => a.start - b.start || a.bookingId!.localeCompare(b.bookingId!),
      );
    const reservations = new Map<string, number>();
    for (const r of holds)
      if (r.asset && ['Reserved', 'Prepared'].includes(r.state))
        reservations.set(r.asset, (reservations.get(r.asset) ?? 0) + 1);
    const inventory = await assets
      .find()
      .sort({ _id: 1 })
      .skip(offset)
      .limit(26)
      .toArray();
    res.json({
      more: inventory.length > 25 || holds.length > offset + 25,
      assets: inventory.slice(0, 25).map((a) => ({
        reservations: reservations.get(a._id) ?? 0,
        ...a,
        ...(range.success && {
          free: free(
            a,
            localTime(range.data.start) - (a.prep + a.transport) * 60000,
            localTime(range.data.end) + a.transport * 60000,
            holds,
          ),
        }),
      })),
      reservations: holds
        .slice(offset, offset + 25)
        .map(
          ({
            bookingId,
            name,
            variant,
            quantity,
            state,
            source,
            asset,
            start,
            end,
          }) => ({
            bookingId,
            name,
            variant,
            quantity,
            state,
            source,
            asset,
            start,
            end,
          }),
        ),
    });
  });
  router.post('/equipment', async (req, res) => {
    const parsed = assetSchema.safeParse(req.body);
    if (!parsed.success)
      fail('Check asset details, serial capacity and maintenance dates.', 422);
    const a = parsed.data;
    await db.client.withSession((s) =>
      s.withTransaction(async () => {
        const opt = { session: s };
        await c.workspaceData.updateOne(
          { _id: 'studio' },
          { $inc: { revision: 1 } },
          opt,
        );
        if (
          await ops.findOne(
            {
              equipment: {
                $elemMatch: {
                  asset: a._id,
                  state: { $in: ['Reserved', 'Prepared'] },
                },
              },
            },
            opt,
          )
        )
          fail(
            'Return or release current reservations before changing this asset.',
          );
        if (
          a.serial &&
          (await assets.findOne({ serial: a.serial, _id: { $ne: a._id } }, opt))
        )
          fail('Serial already registered.');
        await assets.replaceOne({ _id: a._id }, a, { ...opt, upsert: true });
        await c.workspaceAudit.insertOne(
          {
            action: 'equipment.save',
            target: a._id,
            actor: res.locals.workspaceActor.email,
            category: 'business',
            timestamp: new Date(),
            result: 'success',
          },
          opt,
        );
      }),
    );
    res.json({ saved: true });
  });
}
