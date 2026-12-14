#!/usr/bin/env node
/**
 * Mints an AtlasMedia session without a browser, for local testing only.
 *
 * The normal login path needs an authenticated browser (Home Assistant ingress)
 * or an approved device pairing, neither of which a terminal can perform. This
 * script writes a session (and a refresh token) straight into the SQLite file
 * and prints a bearer access token, so the API can be exercised with curl.
 *
 *   npm run dev:token -- --sub demo-user
 *   npm run dev:token -- --sub demo-user --email demo@example.com --json
 *   docker compose exec nemesis node dist/scripts/dev-token.js --sub demo-user
 *
 * It needs read/write access to the database file and the same TOKEN_SECRET as
 * the running server. It cannot be used remotely and does nothing on Workers
 * (D1 has no local file). The browser console uses the same session logic
 * through POST /api/dev/login, which is itself gated on
 * NEMESIS_ALLOW_INSECURE_CONFIG.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthService } from '../auth/service.js';
import { loadConfig } from '../config.js';
import { applyMigrations, loadMigrations } from '../db/migrate.js';
import { SqliteDatabase } from '../db/sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, '../../migrations');

interface ParsedArgs {
  sub: string | null;
  email: string;
  name: string;
  profileId: string | null;
  json: boolean;
  help: boolean;
}

function usage(): void {
  console.log(`Usage: npm run dev:token -- --sub <account-subject> [options]

Mints an AtlasMedia session without a browser. Local development only.

Options:
  --sub <id>       Stable account subject, e.g. dev:demo-user (required)
  --email <email>  Account email written to the session (default demo@example.com)
  --name <name>    Profile name when the account has no profile yet
  --profile <id>   Existing profile id to sign in to
  --json           Print one JSON object on stdout (for scripts)
`);
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    sub: null,
    email: 'demo@example.com',
    name: 'Dev Viewer',
    profileId: null,
    json: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--json') {
      parsed.json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
      continue;
    }
    if (!['--sub', '--email', '--name', '--profile'].includes(arg)) {
      throw new Error(`Unknown argument: ${arg}`);
    }

    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    index += 1;

    if (arg === '--sub') parsed.sub = value.trim();
    else if (arg === '--email') parsed.email = value.trim();
    else if (arg === '--name') parsed.name = value.trim();
    else parsed.profileId = value.trim();
  }

  return parsed;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.help) {
    usage();
    return 0;
  }
  if (!args.sub) {
    usage();
    return 2;
  }

  const config = loadConfig(process.env);
  const dbPath = process.env.NEMESIS_DB_PATH?.trim() || resolve(process.cwd(), 'data/nemesis.db');
  const db = new SqliteDatabase({ filename: dbPath });

  try {
    // A brand-new database has no tables yet; the server would create them on
    // boot, but this script may run first.
    await applyMigrations(db, loadMigrations(migrationsDir));

    const auth = new AuthService(db, config);
    const result = await auth.loginAsDev({
      sub: args.sub,
      email: args.email,
      name: args.name,
      profileId: args.profileId,
      deviceName: 'dev-token',
      platform: 'cli',
    });

    const expiresAt = new Date(Date.now() + result.expiresIn * 1000).toISOString();
    const output = {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      profileId: result.profile.id,
      profileName: result.profile.name,
      sessionId: result.sessionId,
      email: args.email,
      expiresIn: result.expiresIn,
      expiresAt,
      database: dbPath,
    };

    if (args.json) {
      console.log(JSON.stringify(output));
    } else {
      console.error('dev-token: this session bypasses the login flow. Local development only.');
      console.log(`Profile   ${output.profileName} (${output.profileId})`);
      console.log(`Session   ${output.sessionId}`);
      console.log(`Database  ${output.database}`);
      console.log(`Expires   ${output.expiresAt}`);
      console.log('');
      console.log(output.accessToken);
      console.log('');
      console.log('Try it:');
      console.log(`  curl -H "Authorization: Bearer ${output.accessToken}" http://localhost:8787/api/libraries`);
    }

    return 0;
  } finally {
    await db.close();
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
