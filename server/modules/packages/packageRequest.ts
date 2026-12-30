import { z } from 'zod';
import { invalid } from '../estimates/structuredEstimate.js';

import { WorkspaceError } from '../workspace/workspaceError.js';

export const missing = (): never => {
  throw new WorkspaceError(404, 'Package or category unavailable.');
};
export const parse = <T extends z.ZodType>(
  schema: T,
  input: unknown,
): z.output<T> => {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    invalid([issue.path.join('.'), issue.message].filter(Boolean).join(' · '));
  }
  return result.data;
};
