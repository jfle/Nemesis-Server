import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.js';
import { migrate } from '../db/migrate.js';
import { SqliteDatabase } from '../db/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, '../../migrations');

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const filename = process.env.NEMESIS_DB_PATH?.trim() || resolve(process.cwd(), 'data/nemesis.db');
  const db = new SqliteDatabase({ filename });
  try {
    const applied = await migrate(db, migrationsDir);
    if (applied.length === 0) {
      console.log('Database is up to date.');
    } else {
      for (const id of applied) console.log(`Applied ${id}`);
    }
    console.log(`Database: ${filename}`);
    console.log(`Metadata enrichment: ${config.tmdbReadToken || config.tmdbApiKey ? 'configured' : 'disabled'}`);
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error('Migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
