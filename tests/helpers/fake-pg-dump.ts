// A stand-in for `pg_dump` in backup tests, run as `node fake-pg-dump.ts <mode> <pg_dump args>`.
//   old      → reports version 16 (older than any supported server)
//   partial  → reports a new version, writes part of a dump to --file, then fails like a full
//              disk would

import { writeFileSync } from 'node:fs';

const [mode, ...args] = process.argv.slice(2);

if (args.includes('--version')) {
  const version = mode === 'old' ? '16.4' : '99.0';
  process.stdout.write(`pg_dump (PostgreSQL) ${version}\n`);
  process.exit(0);
}

const file = args.find((a) => a.startsWith('--file='))?.slice('--file='.length);
if (mode === 'partial' && file) {
  writeFileSync(file, 'PGDMP partial');
  process.stderr.write('pg_dump: error: could not write to output file: No space left on device\n');
  process.exit(1);
}
process.stderr.write(`fake pg_dump: unexpected call (${mode})\n`);
process.exit(2);
