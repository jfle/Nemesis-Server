import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

/**
 * Consistent SQLite backups without stopping the server.
 *
 * `VACUUM INTO` writes a compact, fully-checkpointed copy while the live
 * database keeps serving requests. The copy does not need its own -wal/-shm
 * files, which is exactly what you want for a backup you may restore elsewhere.
 *
 *   npm run backup                    # ./data/backups/nemesis-<ts>.db
 *   npm run backup -- --keep 30
 *   npm run restore -- data/backups/nemesis-<ts>.db --force
 */

export interface BackupOptions {
  dbPath: string;
  /** Where backup files are written. Defaults to `<db dir>/backups`. */
  dir?: string;
  /** How many backups to keep. Zero or less disables pruning. */
  keep?: number;
  /** Injectable for deterministic names in tests. */
  now?: Date;
}

export interface BackupResult {
  file: string;
  bytes: number;
  pruned: string[];
}

export interface RestoreOptions {
  dbPath: string;
  backupFile: string;
  /** Required: overwriting the live database is destructive. */
  force: boolean;
  dir?: string;
  now?: Date;
}

export interface RestoreResult {
  restoredFrom: string;
  safetyCopy: string | null;
  bytes: number;
}

const PREFIX = 'nemesis-';
const SUFFIX = '.db';

function timestampName(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Opens a database and checks that SQLite considers it structurally sound. */
export function integrityCheck(path: string): string {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    return row?.integrity_check ?? 'unknown';
  } finally {
    db.close();
  }
}

/** Writes a compact, consistent copy of `sourcePath` to a new file. */
function vacuumInto(sourcePath: string, targetPath: string): void {
  const db = new DatabaseSync(sourcePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    // Opening normally (not read-only) lets SQLite include a hot -wal file.
    db.exec(`VACUUM INTO ${sqlString(targetPath)};`);
  } finally {
    db.close();
  }
}

function pruneOldBackups(dir: string, keep: number, current: string): string[] {
  if (keep <= 0) return [];
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(PREFIX) && name.endsWith(SUFFIX))
    .sort();
  const removable = files.filter((name) => join(dir, name) !== current);
  const excess = files.length - keep;
  if (excess <= 0) return [];
  return removable.slice(0, excess);
}

export function createBackup(options: BackupOptions): BackupResult {
  const dbPath = resolve(options.dbPath);
  if (!existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }

  const dir = resolve(options.dir ?? join(dirname(dbPath), 'backups'));
  mkdirSync(dir, { recursive: true });

  const now = options.now ?? new Date();
  let file = join(dir, `${PREFIX}${timestampName(now)}${SUFFIX}`);
  let suffix = 1;
  while (existsSync(file)) {
    file = join(dir, `${PREFIX}${timestampName(now)}-${suffix}${SUFFIX}`);
    suffix += 1;
  }

  // A stale -wal from a crashed process is still part of the committed state,
  // so open normally rather than read-only and let SQLite include it.
  vacuumInto(dbPath, file);

  const status = integrityCheck(file);
  if (status !== 'ok') {
    unlinkSync(file);
    throw new Error(`Backup failed integrity check: ${status}`);
  }

  const bytes = statSync(file).size;
  const pruned = pruneOldBackups(dir, options.keep ?? 14, file).map((name) => {
    const path = join(dir, name);
    unlinkSync(path);
    return path;
  });

  return { file, bytes, pruned };
}

export function restoreBackup(options: RestoreOptions): RestoreResult {
  if (!options.force) {
    throw new Error('Refusing to overwrite the database without --force');
  }

  const dbPath = resolve(options.dbPath);
  const source = resolve(options.backupFile);
  if (!existsSync(source)) {
    throw new Error(`Backup not found: ${source}`);
  }

  const status = integrityCheck(source);
  if (status !== 'ok') {
    throw new Error(`Backup failed integrity check: ${status}`);
  }

  const dir = resolve(options.dir ?? join(dirname(dbPath), 'backups'));
  mkdirSync(dir, { recursive: true });
  const now = options.now ?? new Date();

  // Keep whatever was there, so a bad restore is recoverable.
  let safetyCopy: string | null = null;
  if (existsSync(dbPath)) {
    safetyCopy = join(dir, `${PREFIX}pre-restore-${timestampName(now)}${SUFFIX}`);
    vacuumInto(dbPath, safetyCopy);
  }

  // Stage next to the target so the final step is an atomic rename on the same
  // filesystem. Stale -wal/-shm files must go: they belong to the old database
  // and SQLite would replay them over the restored file.
  const staged = `${dbPath}.restore-${process.pid}`;
  copyFileSync(source, staged);
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (existsSync(sidecar)) unlinkSync(sidecar);
  }
  renameSync(staged, dbPath);

  const bytes = statSync(dbPath).size;
  return { restoredFrom: source, safetyCopy, bytes };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface ParsedArgs {
  positional: string[];
  flags: Set<string>;
  options: Map<string, string>;
}

const VALUE_OPTIONS = new Set(['--dir', '--keep']);

function parseArgs(args: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Set<string>();
  const options = new Map<string, string>();

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (VALUE_OPTIONS.has(arg)) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      options.set(arg, value);
      index += 1;
      continue;
    }
    flags.add(arg);
  }

  return { positional, flags, options };
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const command = argv[0] === 'restore' ? 'restore' : 'backup';
  const args = parseArgs(command === 'restore' ? argv.slice(1) : argv);

  const dbPath = process.env.NEMESIS_DB_PATH?.trim() || resolve(process.cwd(), 'data/nemesis.db');
  const dir = args.options.get('--dir') ?? process.env.NEMESIS_BACKUP_DIR?.trim();

  if (command === 'backup') {
    const keepRaw = args.options.get('--keep');
    const keep = keepRaw === undefined ? 14 : Number(keepRaw);
    if (!Number.isInteger(keep) || keep < 0) throw new Error('--keep must be a non-negative integer');

    const result = createBackup({ dbPath, dir, keep });
    console.log(`Backed up ${dbPath}`);
    console.log(`  -> ${result.file} (${formatBytes(result.bytes)}, integrity ok)`);
    for (const pruned of result.pruned) console.log(`  removed old backup ${basename(pruned)}`);
    return 0;
  }

  const backupFile = args.positional[0];
  if (!backupFile) {
    console.error('Usage: npm run restore -- <backup file> --force [--dir <backup dir>]');
    return 2;
  }

  console.log(`Restoring ${backupFile} over ${dbPath}`);
  console.log('The server must be stopped (or the container not running) while this runs.');

  const result = restoreBackup({
    dbPath,
    backupFile,
    force: args.flags.has('--force'),
    dir,
  });

  console.log(`Restored ${result.restoredFrom} (${formatBytes(result.bytes)}, integrity ok)`);
  if (result.safetyCopy) console.log(`Previous database saved as ${result.safetyCopy}`);
  return 0;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
