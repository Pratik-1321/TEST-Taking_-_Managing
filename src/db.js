import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'portal.db');
const VOCAB_SEED_PATH = path.join(DATA_DIR, 'vocab_test3.json');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hashHex] = String(stored || '').split(':');
  if (!salt || !hashHex) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function getDatabaseUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
}

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

let pgSqlClient = null;
let sqliteDb = null;
let initPromise = null;

async function getSqliteDb() {
  if (!sqliteDb) {
    const { DatabaseSync } = await import('node:sqlite');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    sqliteDb = new DatabaseSync(DB_PATH);
  }
  return sqliteDb;
}

function getPgClient() {
  if (!pgSqlClient) {
    const url = getDatabaseUrl();
    if (!url) {
      const err = new Error(
        'Database not configured. Connect Neon Postgres in Vercel Project Storage (DATABASE_URL) and redeploy.'
      );
      err.statusCode = 503;
      throw err;
    }
    pgSqlClient = neon(url);
  }
  return pgSqlClient;
}

export function isPostgresMode() {
  return Boolean(getDatabaseUrl());
}

async function initSqliteSchema() {
  const sdb = await getSqliteDb();
  sdb.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS mentors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'teacher',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL DEFAULT 'Vocab_Test3',
      word TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      options_json TEXT NOT NULL,
      correct_option TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'CMAT Vocabulary',
      difficulty TEXT NOT NULL DEFAULT 'CMAT',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      institute_header TEXT NOT NULL DEFAULT 'IMS AHMEDABAD · TRUSTED FOR SUCCESS',
      batch TEXT NOT NULL DEFAULT '27CNS02',
      access_code TEXT NOT NULL DEFAULT '',
      duration_minutes INTEGER NOT NULL DEFAULT 40,
      positive_marks REAL NOT NULL DEFAULT 4,
      negative_marks REAL NOT NULL DEFAULT 1,
      proctoring_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      question_ids_json TEXT NOT NULL,
      created_by_mentor_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY(created_by_mentor_id) REFERENCES mentors(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS class_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id INTEGER UNIQUE,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      institute_header TEXT NOT NULL DEFAULT 'IMS AHMEDABAD · TRUSTED FOR SUCCESS',
      batch TEXT NOT NULL DEFAULT '27CNS02',
      duration_minutes INTEGER NOT NULL DEFAULT 40,
      positive_marks REAL NOT NULL DEFAULT 4,
      negative_marks REAL NOT NULL DEFAULT 1,
      question_ids_json TEXT NOT NULL,
      created_by_mentor_id INTEGER,
      is_test_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY(test_id) REFERENCES tests(id) ON DELETE SET NULL,
      FOREIGN KEY(created_by_mentor_id) REFERENCES mentors(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id INTEGER,
      result_id INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      email TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      parent_email TEXT NOT NULL DEFAULT '',
      batch TEXT NOT NULL DEFAULT '',
      answers_json TEXT NOT NULL DEFAULT '{}',
      marked_review_json TEXT NOT NULL DEFAULT '[]',
      visited_json TEXT NOT NULL DEFAULT '[]',
      score REAL NOT NULL DEFAULT 0,
      max_score REAL NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      wrong_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      accuracy REAL NOT NULL DEFAULT 0,
      tab_switches INTEGER NOT NULL DEFAULT 0,
      auto_submitted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'in_progress',
      started_at TEXT NOT NULL,
      submitted_at TEXT,
      FOREIGN KEY(test_id) REFERENCES tests(id) ON DELETE SET NULL,
      FOREIGN KEY(result_id) REFERENCES class_results(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS mentor_sessions (
      token TEXT PRIMARY KEY,
      mentor_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(mentor_id) REFERENCES mentors(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_result_mobile ON submissions(result_id, whatsapp);
  `);
}

async function initPostgresSchema() {
  const sql = getPgClient();
  const statements = [
    `CREATE TABLE IF NOT EXISTS mentors (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'teacher',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS questions (
      id SERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'Vocab_Test3',
      word TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL,
      options_json TEXT NOT NULL,
      correct_option TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'CMAT Vocabulary',
      difficulty TEXT NOT NULL DEFAULT 'CMAT',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS tests (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      institute_header TEXT NOT NULL DEFAULT 'IMS AHMEDABAD · TRUSTED FOR SUCCESS',
      batch TEXT NOT NULL DEFAULT '27CNS02',
      access_code TEXT NOT NULL DEFAULT '',
      duration_minutes INTEGER NOT NULL DEFAULT 40,
      positive_marks DOUBLE PRECISION NOT NULL DEFAULT 4,
      negative_marks DOUBLE PRECISION NOT NULL DEFAULT 1,
      proctoring_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      question_ids_json TEXT NOT NULL,
      created_by_mentor_id INTEGER REFERENCES mentors(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS class_results (
      id SERIAL PRIMARY KEY,
      test_id INTEGER UNIQUE REFERENCES tests(id) ON DELETE SET NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      institute_header TEXT NOT NULL DEFAULT 'IMS AHMEDABAD · TRUSTED FOR SUCCESS',
      batch TEXT NOT NULL DEFAULT '27CNS02',
      duration_minutes INTEGER NOT NULL DEFAULT 40,
      positive_marks DOUBLE PRECISION NOT NULL DEFAULT 4,
      negative_marks DOUBLE PRECISION NOT NULL DEFAULT 1,
      question_ids_json TEXT NOT NULL,
      created_by_mentor_id INTEGER REFERENCES mentors(id) ON DELETE SET NULL,
      is_test_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS submissions (
      id SERIAL PRIMARY KEY,
      test_id INTEGER REFERENCES tests(id) ON DELETE SET NULL,
      result_id INTEGER NOT NULL REFERENCES class_results(id) ON DELETE CASCADE,
      student_name TEXT NOT NULL,
      email TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      parent_email TEXT NOT NULL DEFAULT '',
      batch TEXT NOT NULL DEFAULT '',
      answers_json TEXT NOT NULL DEFAULT '{}',
      marked_review_json TEXT NOT NULL DEFAULT '[]',
      visited_json TEXT NOT NULL DEFAULT '[]',
      score DOUBLE PRECISION NOT NULL DEFAULT 0,
      max_score DOUBLE PRECISION NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      wrong_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      accuracy DOUBLE PRECISION NOT NULL DEFAULT 0,
      tab_switches INTEGER NOT NULL DEFAULT 0,
      auto_submitted INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'in_progress',
      started_at TEXT NOT NULL,
      submitted_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS mentor_sessions (
      token TEXT PRIMARY KEY,
      mentor_id INTEGER NOT NULL REFERENCES mentors(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_result_mobile ON submissions(result_id, whatsapp)`,
  ];
  for (const stmt of statements) {
    await sql.query(stmt, []);
  }
}

async function seedInitialData() {
  const qRow = await dbGetRaw('SELECT COUNT(*) AS count FROM questions');
  if (Number(qRow?.count || 0) === 0 && fs.existsSync(VOCAB_SEED_PATH)) {
    const raw = JSON.parse(fs.readFileSync(VOCAB_SEED_PATH, 'utf8'));
    const now = new Date().toISOString();
    for (const q of raw) {
      await dbRunRaw(
        `INSERT INTO questions (source, word, prompt, options_json, correct_option, topic, difficulty, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          q.source || 'Vocab_Test3',
          q.word || '',
          q.prompt,
          JSON.stringify(q.options),
          q.correct,
          q.topic || 'CMAT Vocabulary',
          q.difficulty || 'CMAT',
          now,
        ]
      );
    }
  }

  const mRow = await dbGetRaw('SELECT COUNT(*) AS count FROM mentors');
  if (Number(mRow?.count || 0) === 0) {
    const now = new Date().toISOString();
    await dbRunRaw(
      `INSERT INTO mentors (username, display_name, role, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['Akash_Mali', 'Akash Mali', 'admin', hashPassword('Admin@123'), now, now]
    );
  }
}

async function dbGetRaw(sql, params = []) {
  if (isPostgresMode()) {
    const rows = await getPgClient().query(toPgSql(sql), params);
    return rows[0] || null;
  }
  const sdb = await getSqliteDb();
  return sdb.prepare(sql).get(...params) || null;
}

async function dbAllRaw(sql, params = []) {
  if (isPostgresMode()) {
    return await getPgClient().query(toPgSql(sql), params);
  }
  const sdb = await getSqliteDb();
  return sdb.prepare(sql).all(...params);
}

async function dbRunRaw(sql, params = []) {
  if (isPostgresMode()) {
    const rows = await getPgClient().query(toPgSql(sql), params);
    return { lastInsertRowid: rows[0]?.id ?? null };
  }
  const sdb = await getSqliteDb();
  const info = sdb.prepare(sql).run(...params);
  return { lastInsertRowid: Number(info.lastInsertRowid || 0), changes: info.changes };
}

export async function ensureDbReady() {
  if (!initPromise) {
    initPromise = (async () => {
      if (isPostgresMode()) {
        await initPostgresSchema();
      } else if (process.env.VERCEL) {
        const err = new Error(
          'Database not configured. Connect Neon Postgres in Vercel Storage (DATABASE_URL) and redeploy.'
        );
        err.statusCode = 503;
        throw err;
      } else {
        await initSqliteSchema();
      }
      await seedInitialData();
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function dbGet(sql, params = []) {
  await ensureDbReady();
  return dbGetRaw(sql, params);
}

export async function dbAll(sql, params = []) {
  await ensureDbReady();
  return dbAllRaw(sql, params);
}

export async function dbRun(sql, params = []) {
  await ensureDbReady();
  return dbRunRaw(sql, params);
}

export async function dbInsert(sql, params = []) {
  await ensureDbReady();
  if (isPostgresMode()) {
    const withRet = /\bRETURNING\b/i.test(sql) ? sql : `${sql.trim().replace(/;$/, '')} RETURNING id`;
    const rows = await getPgClient().query(toPgSql(withRet), params);
    return Number(rows[0]?.id || 0);
  }
  const sdb = await getSqliteDb();
  const info = sdb.prepare(sql).run(...params);
  return Number(info.lastInsertRowid || 0);
}
