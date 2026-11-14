// Every migration, in order. Register each new `NNNN_short_name.ts` file here
// (an explicit list instead of a folder scan: no dynamic imports of file paths).

import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_platform.ts';
import * as m0002 from './0002_identity.ts';

export const migrations: Record<string, Migration> = {
  '0001_platform': m0001,
  '0002_identity': m0002,
};
