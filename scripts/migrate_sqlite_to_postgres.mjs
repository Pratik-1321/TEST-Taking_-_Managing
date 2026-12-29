import 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { neon } from '@neondatabase/serverless';
import { ensureDbReady } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, '..', 'data', 'portal.db');
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;

if (!url) {
  console.error('Missing DATABASE_URL. Run `npx vercel env pull .env.local --yes` and pass DATABASE_URL.');
  process.exit(1);
}

await ensureDbReady();
const pg = neon(url);
const sqlite = new DatabaseSync(DB_PATH);

const mentors = sqlite.prepare('SELECT * FROM mentors').all();
for (const m of mentors) {
  await pg.query(
    `INSERT INTO mentors (username, display_name, role, password_hash, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (username) DO NOTHING`,
    [m.username, m.display_name, m.role, m.password_hash, m.created_at, m.updated_at]
  );
}

console.log(`Synced ${mentors.length} mentor account(s) to Postgres.`);
