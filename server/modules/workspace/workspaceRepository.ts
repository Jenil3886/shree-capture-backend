import { blankWorkspace, type CommandResult } from './workspaceCommands.js';
import type { StudioCollections } from '../../database/database.js';
import {
  studioBrand,
  studioContactText,
  type StudioData,
} from './workspaceModel.js';

type Replay = {
  requestId: string;
  digest: string;
  actor: string;
  result: CommandResult;
};
export type WorkspaceDocument = {
  _id: 'studio';
  teamRevision?: number;
  scheduleRevision?: number;
  revision: number;
  data: StudioData;
  replays: Replay[];
};

export async function readWorkspace(
  workspaceData: StudioCollections['workspaceData'],
): Promise<WorkspaceDocument> {
  const found = await workspaceData.findOne({ _id: 'studio' });
  if (
    found &&
    !found.data.settings.businessProfile &&
    /^Shree Mukundam(?: Capture| Studio)?$/i.test(
      found.data.settings.name.trim(),
    )
  ) {
    const migrated = await workspaceData.findOneAndUpdate(
      { _id: 'studio', revision: found.revision },
      {
        $set: {
          'data.settings.name': studioBrand.name,
          'data.settings.contacts': studioContactText,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: 'after' },
    );
    return migrated ?? (await readWorkspace(workspaceData));
  }
  return (
    found ?? {
      _id: 'studio' as const,
      revision: 0,
      data: blankWorkspace(),
      replays: [],
    }
  );
}
