import { readFile } from 'node:fs/promises';
import { MongoClient } from 'mongodb';
import {
  importInventory,
  importSyntheticWebsite,
  readImport,
} from '../server/modules/website/importContent.js';

const [file, mode, namespace] = process.argv.slice(2);
if (!file || !['--dry-run', '--apply-synthetic'].includes(mode))
  throw Error(
    'Use a reviewable extraction file and --dry-run or --apply-synthetic <namespace>.',
  );
const input = readImport(JSON.parse(await readFile(file, 'utf8')));
if (mode === '--dry-run') {
  process.stdout.write(JSON.stringify(importInventory(input), null, 2) + '\n');
} else {
  const uri = process.env.CMS_IMPORT_MONGODB_URI ?? '';
  if (
    !/^mongodb:\/\/127\.0\.0\.1:(?!27017\/)\d{4,5}\/\?directConnection=true$/.test(
      uri,
    ) ||
    process.env.NODE_ENV !== 'test' ||
    process.env.SHREE_CMS_SYNTHETIC !== 'yes' ||
    !/^cms3a_import_[a-z0-9_]{6,36}$/.test(namespace ?? '')
  )
    throw Error(
      'Synthetic import requires a dedicated loopback test replica set and test namespace.',
    );
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  try {
    process.stdout.write(
      JSON.stringify(
        await importSyntheticWebsite(mongo.db(namespace), input),
        null,
        2,
      ) + '\n',
    );
  } finally {
    await mongo.close();
  }
}
