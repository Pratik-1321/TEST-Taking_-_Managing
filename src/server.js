import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  dbAll,
  dbGet,
  dbInsert,
  dbRun,
  hashPassword,
  verifyPassword,
} from './db.js';
import {
  parseAnswerKeyBuffer,
  parseAnswerKeyText,
  parseQuestionBuffer,
} from './fileParser.js';
import { generateStudentResultPdfBuffer } from './pdfGenerator.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SCRIPTS_DIR = path.join(ROOT_DIR, 'scripts');
const PYTHON_EXE = path.join(ROOT_DIR, '.venv', 'Scripts', 'python.exe');
const PARSE_SCRIPT = path.join(SCRIPTS_DIR, 'parse_file.py');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'mentor_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const loginFailures = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function jsonResponse(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  const maxBytes = process.env.VERCEL ? 4.4 * 1024 * 1024 : 30 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalLen = 0;
    req.on('data', (chunk) => {
      totalLen += chunk.length;
      if (totalLen > maxBytes) {
        const err = new Error(
          process.env.VERCEL
            ? 'Uploaded file payload exceeds Vercel 4.5 MB limit.'
            : 'File payload too large (max 30 MB).'
        );
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

async function getAuthenticatedMentor(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const row = await dbGet(
    `SELECT s.token, s.expires_at, m.id, m.username, m.display_name, m.role
     FROM mentor_sessions s
     JOIN mentors m ON m.id = s.mentor_id
     WHERE s.token = ?`,
    [token]
  );
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    await dbRun('DELETE FROM mentor_sessions WHERE token = ?', [token]);
    return null;
  }
  return {
    id: Number(row.id),
    username: row.username,
    displayName: row.display_name || row.username,
    role: row.role,
  };
}

async function createMentorSession(mentorId) {
  const now = Date.now();
  await dbRun('DELETE FROM mentor_sessions WHERE expires_at <= ?', [new Date(now).toISOString()]);
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  await dbRun(
    'INSERT INTO mentor_sessions (token, mentor_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    [token, mentorId, expiresAt, new Date(now).toISOString()]
  );
  return token;
}

function setSessionCookieHeader(token) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
}

function clearSessionCookieHeader() {
  const secure = process.env.VERCEL ? '; Secure' : '';
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

async function requireMentor(req, res) {
  const mentor = await getAuthenticatedMentor(req);
  if (!mentor) {
    jsonResponse(res, 401, { error: 'Mentor authentication required.' });
    return null;
  }
  return mentor;
}

async function requireAdminMentor(req, res) {
  const mentor = await requireMentor(req, res);
  if (!mentor) return null;
  if (mentor.role !== 'admin') {
    jsonResponse(res, 403, { error: 'Admin mentor permission required.' });
    return null;
  }
  return mentor;
}

function canAccessTest(mentor, row) {
  if (mentor.role === 'admin') return true;
  return Number(row.created_by_mentor_id) === Number(mentor.id);
}

async function parseUploadedFile(fileName, { fileBase64, fileContent }, mode = 'questions') {
  const buf = fileBase64
    ? Buffer.from(String(fileBase64).replace(/^data:[^;]+;base64,/, ''), 'base64')
    : Buffer.from(String(fileContent || ''), 'utf8');

  try {
    if (mode === 'answer-key') {
      if (!fileBase64 && fileContent) {
        const parsed = parseAnswerKeyText(fileContent);
        return { ...parsed, rawText: fileContent };
      }
      return await parseAnswerKeyBuffer(fileName || 'answer_key.txt', buf);
    }
    return await parseQuestionBuffer(fileName || 'upload.txt', buf);
  } catch (jsErr) {
    // Local Windows OCR fallback for scanned PDFs / images when .venv Python is present
    if (!process.env.VERCEL && fs.existsSync(PYTHON_EXE) && fs.existsSync(PARSE_SCRIPT)) {
      const safeName = path.basename(String(fileName || 'upload.txt')).replace(/[^a-zA-Z0-9._-]/g, '_');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmat-parse-'));
      const tmpFile = path.join(tmpDir, safeName);
      try {
        fs.writeFileSync(tmpFile, buf);
        const { stdout } = await execFileAsync(PYTHON_EXE, [PARSE_SCRIPT, tmpFile, '--mode', mode], {
          maxBuffer: 20 * 1024 * 1024,
          timeout: 120000,
        });
        const parsed = JSON.parse(stdout);
        if (parsed.error) throw new Error(parsed.error);
        return parsed;
      } catch {
        // Fall through to original jsErr
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
    jsErr.statusCode = 400;
    throw jsErr;
  }
}

function getLanUrls(port) {
  if (process.env.VERCEL) return [];
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

function normalizeCode(input) {
  return String(input || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function getTestByCode(code) {
  return dbGet('SELECT * FROM tests WHERE UPPER(code) = UPPER(?)', [code]);
}

async function getQuestionsByIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const numIds = ids.map(Number).filter((n) => Number.isFinite(n));
  if (numIds.length === 0) return [];
  const rows = await dbAll(
    `SELECT * FROM questions WHERE id IN (${numIds.map(() => '?').join(',')})`,
    numIds
  );
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  return numIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((q) => ({
      id: Number(q.id),
      source: q.source,
      word: q.word,
      prompt: q.prompt,
      options: JSON.parse(q.options_json),
      correct: q.correct_option,
      topic: q.topic,
      difficulty: q.difficulty,
    }));
}

function sanitizeQuestionForStudent(q, index) {
  return {
    number: index + 1,
    id: q.id,
    word: q.word,
    prompt: q.prompt,
    options: q.options,
    topic: q.topic,
    difficulty: q.difficulty,
  };
}

function gradeSubmission(test, questions, answersMap) {
  const pos = Number(test.positive_marks);
  const neg = Number(test.negative_marks);
  let correct = 0;
  let wrong = 0;
  let skipped = 0;

  const breakdown = questions.map((q, idx) => {
    const selected = answersMap[String(q.id)] || null;
    let status = 'skipped';
    let marks = 0;
    if (!selected) {
      skipped += 1;
    } else if (selected === q.correct) {
      correct += 1;
      status = 'correct';
      marks = pos;
    } else {
      wrong += 1;
      status = 'wrong';
      marks = -neg;
    }
    return {
      number: idx + 1,
      questionId: q.id,
      word: q.word,
      prompt: q.prompt,
      options: q.options,
      selected,
      correct: q.correct,
      status,
      marks,
      topic: q.topic,
      difficulty: q.difficulty,
    };
  });

  const score = correct * pos - wrong * neg;
  const maxScore = questions.length * pos;
  const attempted = correct + wrong;
  const accuracy = attempted > 0 ? Math.round((correct / attempted) * 100) : 0;

  return {
    score,
    maxScore,
    correct,
    wrong,
    skipped,
    attempted,
    accuracy,
    breakdown,
  };
}

async function ensureClassResultForTest(testRow) {
  let row = await dbGet('SELECT * FROM class_results WHERE test_id = ?', [testRow.id]);
  if (!row) {
    const id = await dbInsert(
      `INSERT INTO class_results (
        test_id, code, title, subtitle, institute_header, batch,
        duration_minutes, positive_marks, negative_marks,
        question_ids_json, created_by_mentor_id, is_test_deleted, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        testRow.id,
        testRow.code,
        testRow.title,
        testRow.subtitle,
        testRow.institute_header,
        testRow.batch,
        testRow.duration_minutes,
        testRow.positive_marks,
        testRow.negative_marks,
        testRow.question_ids_json,
        testRow.created_by_mentor_id ?? null,
        testRow.created_at,
      ]
    );
    row = await dbGet('SELECT * FROM class_results WHERE id = ?', [id]);
  }
  return row;
}

async function buildRankedSubmissions(resultRow) {
  const subs = await dbAll(
    `SELECT * FROM submissions WHERE result_id = ? AND status = 'submitted'
     ORDER BY score DESC, accuracy DESC, wrong_count ASC, submitted_at ASC`,
    [resultRow.id]
  );

  let currentRank = 0;
  let prevScore = null;
  return subs.map((s, idx) => {
    const score = Number(s.score);
    if (prevScore === null || score !== prevScore) {
      currentRank = idx + 1;
      prevScore = score;
    }
    const correct = Number(s.correct_count);
    const wrong = Number(s.wrong_count);
    const skipped = Number(s.skipped_count);
    return {
      id: Number(s.id),
      rank: currentRank,
      studentName: s.student_name,
      email: s.email,
      whatsapp: s.whatsapp,
      parentEmail: s.parent_email,
      batch: s.batch,
      score,
      maxScore: Number(s.max_score),
      correct,
      wrong,
      skipped,
      attempted: correct + wrong,
      accuracy: Math.round(Number(s.accuracy)),
      tabSwitches: Number(s.tab_switches),
      autoSubmitted: Boolean(s.auto_submitted),
      startedAt: s.started_at,
      submittedAt: s.submitted_at,
      answers: JSON.parse(s.answers_json || '{}'),
    };
  });
}

async function buildClassResult(resultRow) {
  const questionIds = JSON.parse(resultRow.question_ids_json);
  const questions = await getQuestionsByIds(questionIds);
  const ranked = await buildRankedSubmissions(resultRow);
  const inProgRow = await dbGet(
    "SELECT COUNT(*) AS c FROM submissions WHERE result_id = ? AND status = 'in_progress'",
    [resultRow.id]
  );
  const inProgressCount = Number(inProgRow?.c || 0);

  const totalStudents = ranked.length;
  const totalQuestions = questions.length;
  const pos = Number(resultRow.positive_marks);
  const neg = Number(resultRow.negative_marks);
  const maxScore = totalQuestions * pos;

  const honoursBoard = ranked.slice(0, 5);

  let classAverage = 0;
  let median = 0;
  let highest = 0;
  let avgAttempted = 0;
  let avgAccuracy = 0;

  if (totalStudents > 0) {
    const scores = ranked.map((r) => r.score);
    classAverage = Math.round((scores.reduce((a, b) => a + b, 0) / totalStudents) * 10) / 10;
    const sortedAsc = [...scores].sort((a, b) => a - b);
    const mid = Math.floor(sortedAsc.length / 2);
    median =
      sortedAsc.length % 2 === 1
        ? sortedAsc[mid]
        : Math.round(((sortedAsc[mid - 1] + sortedAsc[mid]) / 2) * 10) / 10;
    highest = Math.max(...scores);
    avgAttempted = Math.round((ranked.reduce((a, b) => a + b.attempted, 0) / totalStudents) * 10) / 10;
    avgAccuracy = Math.round(ranked.reduce((a, b) => a + b.accuracy, 0) / totalStudents);
  }

  const topicMap = new Map();
  const diffMap = new Map();
  for (const q of questions) {
    if (!topicMap.has(q.topic)) {
      topicMap.set(q.topic, { name: q.topic, qCount: 0, correct: 0, wrong: 0, attempted: 0 });
    }
    topicMap.get(q.topic).qCount += 1;

    if (!diffMap.has(q.difficulty)) {
      diffMap.set(q.difficulty, { name: q.difficulty, qCount: 0, correct: 0, attempted: 0 });
    }
    diffMap.get(q.difficulty).qCount += 1;
  }

  const questionStats = questions.map((q, idx) => ({
    number: idx + 1,
    id: q.id,
    word: q.word,
    topic: q.topic,
    difficulty: q.difficulty,
    correctCount: 0,
    attemptedCount: 0,
    pctRight: 0,
  }));

  for (const sub of ranked) {
    questions.forEach((q, idx) => {
      const ans = sub.answers[String(q.id)] || null;
      const tEntry = topicMap.get(q.topic);
      const dEntry = diffMap.get(q.difficulty);
      if (ans) {
        questionStats[idx].attemptedCount += 1;
        tEntry.attempted += 1;
        dEntry.attempted += 1;
        if (ans === q.correct) {
          questionStats[idx].correctCount += 1;
          tEntry.correct += 1;
          dEntry.correct += 1;
        } else {
          tEntry.wrong += 1;
        }
      }
    });
  }

  for (const qs of questionStats) {
    qs.pctRight = totalStudents > 0 ? Math.round((qs.correctCount / totalStudents) * 100) : 0;
  }

  const topicWise = [...topicMap.values()].map((t) => {
    const netMarks = t.correct * pos - t.wrong * neg;
    const availMarks = totalStudents > 0 ? t.qCount * pos * totalStudents : 0;
    const sharePct = availMarks > 0 ? Math.max(0, Math.min(100, Math.round((netMarks / availMarks) * 100))) : 0;
    const accPct = t.attempted > 0 ? Math.round((t.correct / t.attempted) * 100) : 0;
    return { topic: t.name, questionCount: t.qCount, sharePct, accuracyPct: accPct };
  });

  const byDifficulty = [...diffMap.values()].map((d) => {
    const totalSlots = totalStudents > 0 ? d.qCount * totalStudents : 0;
    return {
      difficulty: d.name,
      accuracyPct: d.attempted > 0 ? Math.round((d.correct / d.attempted) * 100) : 0,
      attemptedPct: totalSlots > 0 ? Math.round((d.attempted / totalSlots) * 100) : 0,
    };
  });

  const b1 = Math.round(maxScore * 0.2);
  const b2 = Math.round(maxScore * 0.4);
  const b3 = Math.round(maxScore * 0.6);
  const b4 = Math.round(maxScore * 0.8);
  const buckets = [
    { label: `<${b1}`, count: 0, highlight: false },
    { label: `${b1}–${b2 - 1}`, count: 0, highlight: false },
    { label: `${b2}–${b3 - 1}`, count: 0, highlight: false },
    { label: `${b3}–${b4 - 1}`, count: 0, highlight: false },
    { label: `${b4}+`, count: 0, highlight: false },
  ];
  for (const s of ranked) {
    if (s.score < b1) buckets[0].count += 1;
    else if (s.score < b2) buckets[1].count += 1;
    else if (s.score < b3) buckets[2].count += 1;
    else if (s.score < b4) buckets[3].count += 1;
    else buckets[4].count += 1;
  }
  const maxBucket = Math.max(...buckets.map((b) => b.count), 0);
  if (maxBucket > 0) {
    const peakIdx = buckets.findIndex((b) => b.count === maxBucket);
    if (peakIdx >= 0) buckets[peakIdx].highlight = true;
  }

  const toughestFive = [...questionStats]
    .sort((a, b) => a.pctRight - b.pctRight || a.number - b.number)
    .slice(0, 5);
  const mostSolved = [...questionStats]
    .sort((a, b) => b.pctRight - a.pctRight || a.number - b.number)
    .slice(0, 4);
  const mostSolvedThreshold =
    mostSolved.length > 0 ? Math.min(...mostSolved.map((q) => q.pctRight)) : 0;

  return {
    test: {
      id: resultRow.test_id || resultRow.id,
      resultId: Number(resultRow.id),
      isTestDeleted: Boolean(resultRow.is_test_deleted || !resultRow.test_id),
      code: resultRow.code,
      title: resultRow.title,
      subtitle: resultRow.subtitle,
      instituteHeader: resultRow.institute_header,
      batch: resultRow.batch,
      durationMinutes: Number(resultRow.duration_minutes),
      positiveMarks: pos,
      negativeMarks: neg,
      questionCount: totalQuestions,
      maxScore,
      createdAt: resultRow.created_at,
    },
    summary: {
      totalStudents,
      inProgressCount,
      classAverage,
      median,
      highest,
      avgAttempted,
      avgAccuracy,
      mostSolvedThreshold,
    },
    honoursBoard,
    topicWise,
    byDifficulty,
    scoreDistribution: buckets,
    toughestFive,
    mostSolved,
    allStudents: ranked.map(({ answers: _omit, ...rest }) => rest),
  };
}

async function generateStudentPdfBuffer(resultRow, subRow) {
  const qIds = JSON.parse(resultRow.question_ids_json);
  const questions = await getQuestionsByIds(qIds);
  const graded = gradeSubmission(resultRow, questions, JSON.parse(subRow.answers_json || '{}'));
  const ranked = await buildRankedSubmissions(resultRow);
  const myRank = ranked.find((r) => r.id === Number(subRow.id))?.rank || null;

  const payload = {
    test: {
      code: resultRow.code,
      title: resultRow.title,
      subtitle: resultRow.subtitle,
      instituteHeader: resultRow.institute_header,
      positiveMarks: Number(resultRow.positive_marks),
      negativeMarks: Number(resultRow.negative_marks),
    },
    report: {
      submissionId: Number(subRow.id),
      studentName: subRow.student_name,
      email: subRow.email,
      whatsapp: subRow.whatsapp,
      batch: subRow.batch,
      submittedAt: subRow.submitted_at,
      rank: myRank,
      totalAppeared: ranked.length,
      ...graded,
    },
  };

  const buffer = await generateStudentResultPdfBuffer(payload);
  return { buffer, report: payload.report };
}

async function sendPdfViaWhatsAppCloudApi(whatsappDigits, pdfBuffer, filename, caption) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_ID;
  if (!token || !phoneId) return { sent: false, reason: 'not_configured' };

  const toNumber = whatsappDigits.length === 10 ? `91${whatsappDigits}` : whatsappDigits;
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);

  const mediaRes = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const mediaJson = await mediaRes.json();
  if (!mediaRes.ok || !mediaJson.id) {
    throw new Error(mediaJson.error?.message || 'WhatsApp media upload failed.');
  }

  const msgRes = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: toNumber,
      type: 'document',
      document: { id: mediaJson.id, filename, caption },
    }),
  });
  const msgJson = await msgRes.json();
  if (!msgRes.ok) {
    throw new Error(msgJson.error?.message || 'WhatsApp document send failed.');
  }
  return { sent: true, messageId: msgJson.messages?.[0]?.id || null };
}

function serveStaticFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

export async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = req.method || 'GET';

  try {
    // Static frontend routes (no DB needed to render the shell or student assets)
    if (method === 'GET' && (pathname === '/' || pathname === '/admin' || pathname === '/admin/')) {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }

    if (method === 'GET' && /^\/test\/[^/]+\/?$/.test(pathname)) {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'test.html'));
    }

    if (method === 'GET' && (pathname.startsWith('/css/') || pathname.startsWith('/js/') || pathname.startsWith('/assets/'))) {
      let rel = pathname;
      if (pathname.startsWith('/assets/')) {
        const name = pathname.replace(/^\/assets\//, '');
        if (name === 'styles.css') rel = 'css/styles.css';
        else if (name === 'admin.js') rel = 'js/admin.js';
        else if (name === 'test.js') rel = 'js/test.js';
        else rel = name;
      } else {
        rel = pathname.slice(1);
      }
      if (rel === 'js/admin.js') {
        if (!(await requireMentor(req, res))) return;
        return serveStaticFile(res, path.join(__dirname, 'protected', 'admin.js'));
      }
      const safePath = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!safePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      return serveStaticFile(res, safePath);
    }

    // Mentor Auth endpoints
    if (method === 'GET' && pathname === '/api/mentor/status') {
      const mentor = await getAuthenticatedMentor(req);
      return jsonResponse(res, 200, { authenticated: Boolean(mentor), mentor });
    }

    if (method === 'POST' && pathname === '/api/mentor/login') {
      const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
      const tracker = loginFailures.get(ip);
      if (tracker && tracker.lockedUntil > Date.now()) {
        const secs = Math.ceil((tracker.lockedUntil - Date.now()) / 1000);
        return jsonResponse(res, 429, { error: `Too many failed attempts. Try again in ${secs}s.` });
      }
      const body = await parseBody(req);
      const username = String(body.username || '').trim();
      const pw = String(body.password || '');
      if (!username || !pw) {
        return jsonResponse(res, 400, { error: 'Username and password are required.' });
      }
      const row = await dbGet(
        'SELECT id, username, display_name, role, password_hash FROM mentors WHERE LOWER(username) = LOWER(?)',
        [username]
      );
      if (!row || !verifyPassword(pw, row.password_hash)) {
        const nextCount = (tracker?.count || 0) + 1;
        loginFailures.set(ip, {
          count: nextCount,
          lockedUntil: nextCount >= 5 ? Date.now() + 60 * 1000 : 0,
        });
        return jsonResponse(res, 401, { error: 'Invalid username or password.' });
      }
      loginFailures.delete(ip);
      const token = await createMentorSession(Number(row.id));
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': setSessionCookieHeader(token),
        'Cache-Control': 'no-store',
      });
      return res.end(
        JSON.stringify({
          ok: true,
          mentor: {
            id: Number(row.id),
            username: row.username,
            displayName: row.display_name || row.username,
            role: row.role,
          },
        })
      );
    }

    if (method === 'POST' && pathname === '/api/mentor/logout') {
      const token = parseCookies(req)[SESSION_COOKIE];
      if (token) await dbRun('DELETE FROM mentor_sessions WHERE token = ?', [token]);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': clearSessionCookieHeader(),
        'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify({ ok: true }));
    }

    if (method === 'POST' && pathname === '/api/mentor/change-password') {
      const mentor = await requireMentor(req, res);
      if (!mentor) return;
      const body = await parseBody(req);
      const currentPw = String(body.currentPassword || '');
      const newPw = String(body.newPassword || '');
      const row = await dbGet('SELECT password_hash FROM mentors WHERE id = ?', [mentor.id]);
      if (!row || !verifyPassword(currentPw, row.password_hash)) {
        return jsonResponse(res, 401, { error: 'Current password is incorrect.' });
      }
      if (newPw.length < 6) {
        return jsonResponse(res, 400, { error: 'New password must be at least 6 characters.' });
      }
      await dbRun('UPDATE mentors SET password_hash = ?, updated_at = ? WHERE id = ?', [
        hashPassword(newPw),
        new Date().toISOString(),
        mentor.id,
      ]);
      return jsonResponse(res, 200, { ok: true });
    }

    // Mentor / Teacher Account Management (Admin Mentor only)
    if (method === 'GET' && pathname === '/api/mentors') {
      const admin = await requireAdminMentor(req, res);
      if (!admin) return;
      const rows = await dbAll(
        `SELECT m.id, m.username, m.display_name, m.role, m.created_at,
                (SELECT COUNT(*) FROM tests t WHERE t.created_by_mentor_id = m.id) AS test_count
         FROM mentors m ORDER BY m.id ASC`
      );
      return jsonResponse(res, 200, {
        mentors: rows.map((r) => ({
          id: Number(r.id),
          username: r.username,
          displayName: r.display_name,
          role: r.role,
          testCount: Number(r.test_count),
          createdAt: r.created_at,
        })),
      });
    }

    if (method === 'POST' && pathname === '/api/mentors') {
      const admin = await requireAdminMentor(req, res);
      if (!admin) return;
      const body = await parseBody(req);
      const username = String(body.username || '').trim();
      const displayName = String(body.displayName || username).trim();
      const password = String(body.password || '');
      const role = body.role === 'admin' ? 'admin' : 'teacher';
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
        return jsonResponse(res, 400, {
          error: 'Username must be 3-32 characters (letters, numbers, underscore, dot, or hyphen).',
        });
      }
      if (password.length < 6) {
        return jsonResponse(res, 400, { error: 'Password must be at least 6 characters.' });
      }
      const exists = await dbGet('SELECT id FROM mentors WHERE LOWER(username) = LOWER(?)', [username]);
      if (exists) {
        return jsonResponse(res, 409, { error: `Username "${username}" already exists.` });
      }
      const now = new Date().toISOString();
      const id = await dbInsert(
        'INSERT INTO mentors (username, display_name, role, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [username, displayName, role, hashPassword(password), now, now]
      );
      return jsonResponse(res, 201, { id, username, displayName, role });
    }

    const mentorItemMatch = pathname.match(/^\/api\/mentors\/(\d+)$/);
    if (mentorItemMatch) {
      const admin = await requireAdminMentor(req, res);
      if (!admin) return;
      const targetId = Number(mentorItemMatch[1]);
      if (method === 'PATCH') {
        const body = await parseBody(req);
        const target = await dbGet('SELECT * FROM mentors WHERE id = ?', [targetId]);
        if (!target) return jsonResponse(res, 404, { error: 'Mentor account not found.' });
        const nextDisplay = body.displayName !== undefined ? String(body.displayName).trim() : target.display_name;
        const nextRole = body.role === 'admin' ? 'admin' : body.role === 'teacher' ? 'teacher' : target.role;
        const nextHash =
          body.password && String(body.password).length >= 6
            ? hashPassword(String(body.password))
            : body.password
            ? null
            : target.password_hash;
        if (nextHash === null) {
          return jsonResponse(res, 400, { error: 'Password must be at least 6 characters.' });
        }
        await dbRun('UPDATE mentors SET display_name = ?, role = ?, password_hash = ?, updated_at = ? WHERE id = ?', [
          nextDisplay,
          nextRole,
          nextHash,
          new Date().toISOString(),
          targetId,
        ]);
        return jsonResponse(res, 200, { ok: true });
      }
      if (method === 'DELETE') {
        if (targetId === admin.id) {
          return jsonResponse(res, 400, { error: 'You cannot delete your own active account.' });
        }
        await dbRun('DELETE FROM mentors WHERE id = ?', [targetId]);
        return jsonResponse(res, 200, { ok: true });
      }
    }

    // Health & server info (Mentor only)
    if (method === 'GET' && pathname === '/api/health') {
      if (!(await requireMentor(req, res))) return;
      return jsonResponse(res, 200, { ok: true, lanUrls: getLanUrls(PORT), port: PORT });
    }

    // Data preview & sample download (Mentor only)
    if (method === 'POST' && pathname === '/api/data-files/preview') {
      if (!(await requireMentor(req, res))) return;
      const body = await parseBody(req);
      const parsed = await parseUploadedFile(
        body.fileName || 'upload.txt',
        { fileBase64: body.fileBase64, fileContent: body.fileContent },
        'questions'
      );
      return jsonResponse(res, 200, {
        fileName: body.fileName,
        questionCount: parsed.questionCount,
        questions: parsed.questions,
      });
    }

    if (method === 'POST' && pathname === '/api/data-files/answer-key-preview') {
      if (!(await requireMentor(req, res))) return;
      const body = await parseBody(req);
      const parsed = await parseUploadedFile(
        body.fileName || 'answer_key.txt',
        { fileBase64: body.fileBase64, fileContent: body.fileContent },
        'answer-key'
      );
      return jsonResponse(res, 200, {
        fileName: body.fileName,
        answers: parsed.answers || {},
        count: parsed.count || 0,
        rawText: parsed.rawText || '',
      });
    }

    const dataFileMatch = pathname.match(/^\/api\/data-files\/([^/]+)$/);
    if (method === 'GET' && dataFileMatch) {
      if (!(await requireMentor(req, res))) return;
      const requested = path.basename(decodeURIComponent(dataFileMatch[1]));
      if (requested === 'sample_questions.csv') {
        const csvSample = [
          'word,prompt,A,B,C,D,correct,topic,difficulty',
          '"ABSTEMIOUS","Choose the option that best defines the word: ABSTEMIOUS","Expressing much in few words","Intended to teach","Moderate in eating and drinking","A departure from normal","C","CMAT Vocabulary","CMAT"',
          '"ACRIMONY","Choose the option that best defines the word: ACRIMONY","Mysterious and obscure","Fair and impartial","Bitterness or ill feeling in speech or behaviour","Lack of agreement","C","CMAT Vocabulary","CMAT"',
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="sample_questions.csv"',
        });
        return res.end(csvSample);
      }
      const target = path.join(DATA_DIR, requested);
      if (!target.startsWith(DATA_DIR) || !fs.existsSync(target) || !/\.(json|csv|txt)$/i.test(requested)) {
        return jsonResponse(res, 404, { error: 'Data file not found.' });
      }
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(requested).toLowerCase()] || 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${requested}"`,
      });
      return res.end(fs.readFileSync(target));
    }

    // List all tests (Mentor only)
    if (method === 'GET' && pathname === '/api/tests') {
      const mentor = await requireMentor(req, res);
      if (!mentor) return;
      const tests =
        mentor.role === 'admin'
          ? await dbAll(
              `SELECT t.*, m.username AS creator_username, m.display_name AS creator_name
               FROM tests t LEFT JOIN mentors m ON m.id = t.created_by_mentor_id
               ORDER BY t.created_at DESC, t.id DESC`
            )
          : await dbAll(
              `SELECT t.*, m.username AS creator_username, m.display_name AS creator_name
               FROM tests t LEFT JOIN mentors m ON m.id = t.created_by_mentor_id
               WHERE t.created_by_mentor_id = ?
               ORDER BY t.created_at DESC, t.id DESC`,
              [mentor.id]
            );
      const enriched = await Promise.all(
        tests.map(async (t) => {
          const qIds = JSON.parse(t.question_ids_json);
          const subs = await dbAll(
            "SELECT score, accuracy FROM submissions WHERE test_id = ? AND status = 'submitted'",
            [t.id]
          );
          const inProgRow = await dbGet(
            "SELECT COUNT(*) AS c FROM submissions WHERE test_id = ? AND status = 'in_progress'",
            [t.id]
          );
          const maxScore = qIds.length * Number(t.positive_marks);
          const avgScore =
            subs.length > 0
              ? Math.round((subs.reduce((a, b) => a + Number(b.score), 0) / subs.length) * 10) / 10
              : null;
          const highestScore = subs.length > 0 ? Math.max(...subs.map((s) => Number(s.score))) : null;

          return {
            id: Number(t.id),
            code: t.code,
            title: t.title,
            subtitle: t.subtitle,
            instituteHeader: t.institute_header,
            batch: t.batch,
            accessCode: t.access_code,
            durationMinutes: Number(t.duration_minutes),
            positiveMarks: Number(t.positive_marks),
            negativeMarks: Number(t.negative_marks),
            proctoringEnabled: Boolean(t.proctoring_enabled),
            status: t.status,
            questionCount: qIds.length,
            maxScore,
            submissionCount: subs.length,
            inProgressCount: Number(inProgRow?.c || 0),
            avgScore,
            highestScore,
            createdByUsername: t.creator_username || '',
            createdByName: t.creator_name || '',
            createdAt: t.created_at,
          };
        })
      );
      return jsonResponse(res, 200, { tests: enriched, lanUrls: getLanUrls(PORT) });
    }

    // Create / Generate a new test (Mentor only)
    if (method === 'POST' && pathname === '/api/tests') {
      const mentor = await requireMentor(req, res);
      if (!mentor) return;
      const body = await parseBody(req);
      const title = String(body.title || '').trim();
      if (!title) {
        return jsonResponse(res, 400, { error: 'Test title is required.' });
      }
      let code = normalizeCode(body.code || title);
      if (!code) code = `TEST-${Date.now().toString(36).toUpperCase()}`;

      const existing = await getTestByCode(code);
      if (existing) {
        code = `${code}-${Math.floor(100 + Math.random() * 900)}`;
      }

      const selectionMode = body.selectionMode || 'sequential';
      let questionIds = [];

      const parseAnswerKeyFromBody = async () => {
        if (body.answerKey && typeof body.answerKey === 'object' && !Array.isArray(body.answerKey)) {
          return body.answerKey;
        }
        if (body.answerKeyText) {
          const parsedKey = await parseUploadedFile(
            'answer_key.txt',
            { fileContent: String(body.answerKeyText) },
            'answer-key'
          );
          return parsedKey.answers || {};
        }
        return {};
      };

      const answerKeyMap = await parseAnswerKeyFromBody();

      const insertQuestionsList = async (list, sourceLabel) => {
        const now = new Date().toISOString();
        const withAnswers = list.map((q, idx) => {
          const qNumKey = String(q.number || idx + 1);
          const seqKey = String(idx + 1);
          const mappedAns = String(answerKeyMap[qNumKey] || answerKeyMap[seqKey] || '').trim().toUpperCase();
          return { ...q, mappedAns };
        });

        const desiredCount = Math.max(1, Math.min(withAnswers.length, Number(body.questionCount || withAnswers.length)));
        let chosenList = [];
        if (selectionMode === 'random') {
          const shuffled = [...withAnswers];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          chosenList = shuffled.slice(0, desiredCount);
        } else {
          chosenList = withAnswers.slice(0, desiredCount);
        }

        const ids = [];
        for (let idx = 0; idx < chosenList.length; idx++) {
          const q = chosenList[idx];
          if (!['A', 'B', 'C', 'D'].includes(q.mappedAns)) {
            const valErr = new Error(
              `Answer Key is missing a valid answer (A-D) for Question ${q.number || idx + 1}. Please provide the complete Answer Key in the Answer Key field.`
            );
            valErr.statusCode = 400;
            throw valErr;
          }
          const qId = await dbInsert(
            `INSERT INTO questions (source, word, prompt, options_json, correct_option, topic, difficulty, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              sourceLabel,
              String(q.word || '').trim(),
              String(q.prompt || '').trim(),
              JSON.stringify(q.options),
              q.mappedAns,
              String(q.topic || 'General').trim(),
              String(q.difficulty || 'CMAT').trim(),
              now,
            ]
          );
          ids.push(qId);
        }
        return ids;
      };

      if (Array.isArray(body.questionIds) && body.questionIds.length > 0) {
        questionIds = body.questionIds.map(Number);
      } else if (Array.isArray(body.questions) && body.questions.length > 0) {
        const sourceLabel = String(body.fileName || title).trim();
        questionIds = await insertQuestionsList(body.questions, sourceLabel);
      } else if (body.fileBase64 || body.fileContent) {
        const parsed = await parseUploadedFile(
          body.fileName || 'uploaded.txt',
          { fileBase64: body.fileBase64, fileContent: body.fileContent },
          'questions'
        );
        const sourceLabel = String(body.fileName || 'UploadedFile').trim();
        questionIds = await insertQuestionsList(parsed.questions, sourceLabel);
      } else {
        return jsonResponse(res, 400, { error: 'Please upload a Question Data Source file and provide the Answer Key.' });
      }

      const now = new Date().toISOString();
      const testId = await dbInsert(
        `INSERT INTO tests (
          code, title, subtitle, institute_header, batch, access_code,
          duration_minutes, positive_marks, negative_marks, proctoring_enabled,
          status, question_ids_json, created_by_mentor_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        [
          code,
          title,
          String(body.subtitle || 'Vocabulary Practice').trim(),
          String(body.instituteHeader || 'IMS AHMEDABAD · TRUSTED FOR SUCCESS').trim(),
          String(body.batch || '27CNS02').trim(),
          String(body.accessCode || '').trim(),
          Math.max(1, Number(body.durationMinutes || 40)),
          Number(body.positiveMarks ?? 4),
          Number(body.negativeMarks ?? 1),
          body.proctoringEnabled === false ? 0 : 1,
          JSON.stringify(questionIds),
          mentor.id,
          now,
        ]
      );

      const createdTest = await dbGet('SELECT * FROM tests WHERE id = ?', [testId]);
      const createdResult = await ensureClassResultForTest(createdTest);

      return jsonResponse(res, 201, { code, resultId: Number(createdResult.id), questionCount: questionIds.length });
    }

    // Independent Class Results Endpoints (persist even after test deletion)
    if (method === 'GET' && pathname === '/api/results') {
      const mentor = await requireMentor(req, res);
      if (!mentor) return;
      const rows =
        mentor.role === 'admin'
          ? await dbAll(
              `SELECT cr.*, m.username AS creator_username
               FROM class_results cr
               LEFT JOIN mentors m ON m.id = cr.created_by_mentor_id
               ORDER BY cr.created_at DESC, cr.id DESC`
            )
          : await dbAll(
              `SELECT cr.*, m.username AS creator_username
               FROM class_results cr
               LEFT JOIN mentors m ON m.id = cr.created_by_mentor_id
               WHERE cr.created_by_mentor_id = ?
               ORDER BY cr.created_at DESC, cr.id DESC`,
              [mentor.id]
            );

      const results = await Promise.all(
        rows.map(async (r) => {
          const qIds = JSON.parse(r.question_ids_json || '[]');
          const subs = await dbAll(
            "SELECT score FROM submissions WHERE result_id = ? AND status = 'submitted'",
            [r.id]
          );
          const maxScore = qIds.length * Number(r.positive_marks);
          const avgScore =
            subs.length > 0
              ? Math.round((subs.reduce((a, b) => a + Number(b.score), 0) / subs.length) * 10) / 10
              : null;
          const highestScore = subs.length > 0 ? Math.max(...subs.map((s) => Number(s.score))) : null;
          return {
            id: Number(r.id),
            testId: r.test_id ? Number(r.test_id) : null,
            isTestDeleted: Boolean(r.is_test_deleted || !r.test_id),
            code: r.code,
            title: r.title,
            subtitle: r.subtitle,
            questionCount: qIds.length,
            maxScore,
            submissionCount: subs.length,
            avgScore,
            highestScore,
            createdByUsername: r.creator_username || '',
            createdAt: r.created_at,
          };
        })
      );
      return jsonResponse(res, 200, { results });
    }

    const resultMatch = pathname.match(/^\/api\/results\/(\d+)(?:\/(.*))?$/);
    if (resultMatch) {
      const mentor = await requireMentor(req, res);
      if (!mentor) return;
      const resultId = Number(resultMatch[1]);
      const subroute = resultMatch[2] || '';
      const resultRow = await dbGet('SELECT * FROM class_results WHERE id = ?', [resultId]);
      if (!resultRow) return jsonResponse(res, 404, { error: 'Class result not found.' });
      if (!canAccessTest(mentor, resultRow)) return jsonResponse(res, 403, { error: 'Access denied for this result.' });

      if (method === 'GET' && subroute === '') {
        return jsonResponse(res, 200, await buildClassResult(resultRow));
      }

      if (method === 'DELETE' && subroute === '') {
        await dbRun('DELETE FROM class_results WHERE id = ?', [resultRow.id]);
        return jsonResponse(res, 200, { ok: true });
      }

      const rPdfMatch = subroute.match(/^submissions\/(\d+)\/pdf$/);
      if (rPdfMatch && method === 'GET') {
        const subId = Number(rPdfMatch[1]);
        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
        const { buffer } = await generateStudentPdfBuffer(resultRow, sub);
        const filename = `${sub.student_name}_${resultRow.code}_Result.pdf`.replace(/[^a-zA-Z0-9._-]+/g, '_');
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(buffer);
      }

      const rWaMatch = subroute.match(/^submissions\/(\d+)\/send-whatsapp$/);
      if (rWaMatch && method === 'POST') {
        const subId = Number(rWaMatch[1]);
        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
        const { buffer, report } = await generateStudentPdfBuffer(resultRow, sub);
        const filename = `${sub.student_name}_${resultRow.code}_Result.pdf`.replace(/[^a-zA-Z0-9._-]+/g, '_');
        const caption = `Hi ${sub.student_name}, here is your ${resultRow.title} Result Card with correct answers.\nScore: ${report.score}/${report.maxScore} | Rank: #${report.rank || '-'} | Accuracy: ${report.accuracy}%`;
        const sent = await sendPdfViaWhatsAppCloudApi(sub.whatsapp, buffer, filename, caption);
        const toNumber = sub.whatsapp.length === 10 ? `91${sub.whatsapp}` : sub.whatsapp;
        return jsonResponse(res, 200, {
          sentViaApi: sent.sent,
          whatsapp: sub.whatsapp,
          pdfUrl: `/api/results/${resultRow.id}/submissions/${sub.id}/pdf`,
          whatsappUrl: `https://wa.me/${toNumber}?text=${encodeURIComponent(caption)}`,
        });
      }

      const rSubMatch = subroute.match(/^submissions\/(\d+)$/);
      if (rSubMatch) {
        const subId = Number(rSubMatch[1]);
        if (method === 'GET') {
          const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
          if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
          const qIds = JSON.parse(resultRow.question_ids_json);
          const questions = await getQuestionsByIds(qIds);
          const graded = gradeSubmission(resultRow, questions, JSON.parse(sub.answers_json || '{}'));
          const ranked = await buildRankedSubmissions(resultRow);
          const myRank = ranked.find((r) => r.id === Number(sub.id))?.rank || null;
          return jsonResponse(res, 200, {
            submissionId: Number(sub.id),
            studentName: sub.student_name,
            email: sub.email,
            whatsapp: sub.whatsapp,
            parentEmail: sub.parent_email,
            batch: sub.batch,
            startedAt: sub.started_at,
            submittedAt: sub.submitted_at,
            tabSwitches: Number(sub.tab_switches),
            autoSubmitted: Boolean(sub.auto_submitted),
            rank: myRank,
            totalAppeared: ranked.length,
            ...graded,
          });
        }
        if (method === 'DELETE') {
          await dbRun('DELETE FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
          return jsonResponse(res, 200, { ok: true });
        }
      }
    }

    // Match /api/tests/:code/...
    const testMatch = pathname.match(/^\/api\/tests\/([^/]+)(?:\/(.*))?$/);
    if (testMatch) {
      const code = decodeURIComponent(testMatch[1]);
      const subroute = testMatch[2] || '';
      const testRow = await getTestByCode(code);
      if (!testRow) {
        return jsonResponse(res, 404, { error: `Test "${code}" not found.` });
      }

      if (method === 'PATCH' && subroute === '') {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) {
          return jsonResponse(res, 403, { error: 'You do not have permission to edit this test.' });
        }
        const body = await parseBody(req);
        const status = body.status === 'closed' ? 'closed' : body.status === 'active' ? 'active' : testRow.status;
        const accessCode = body.accessCode !== undefined ? String(body.accessCode).trim() : testRow.access_code;
        await dbRun('UPDATE tests SET status = ?, access_code = ? WHERE id = ?', [status, accessCode, testRow.id]);
        return jsonResponse(res, 200, { ok: true, status, accessCode });
      }

      if (method === 'DELETE' && subroute === '') {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) {
          return jsonResponse(res, 403, { error: 'You do not have permission to delete this test.' });
        }
        await ensureClassResultForTest(testRow);
        await dbRun('UPDATE class_results SET is_test_deleted = 1 WHERE test_id = ?', [testRow.id]);
        await dbRun('DELETE FROM tests WHERE id = ?', [testRow.id]);
        return jsonResponse(res, 200, { ok: true });
      }

      if (method === 'GET' && subroute === 'public') {
        const qIds = JSON.parse(testRow.question_ids_json);
        return jsonResponse(res, 200, {
          code: testRow.code,
          title: testRow.title,
          subtitle: testRow.subtitle,
          instituteHeader: testRow.institute_header,
          defaultBatch: testRow.batch,
          requiresAccessCode: Boolean(testRow.access_code && testRow.access_code.length > 0),
          durationMinutes: Number(testRow.duration_minutes),
          positiveMarks: Number(testRow.positive_marks),
          negativeMarks: Number(testRow.negative_marks),
          proctoringEnabled: Boolean(testRow.proctoring_enabled),
          status: testRow.status,
          questionCount: qIds.length,
          maxScore: qIds.length * Number(testRow.positive_marks),
        });
      }

      if (method === 'POST' && subroute === 'start') {
        if (testRow.status !== 'active') {
          return jsonResponse(res, 403, { error: 'This test is currently closed by the mentor.' });
        }
        const body = await parseBody(req);
        const studentName = String(body.studentName || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const whatsapp = String(body.whatsapp || '').trim();
        const parentEmail = String(body.parentEmail || '').trim().toLowerCase();
        const batch = String(body.batch || '').trim();
        const accessCode = String(body.accessCode || '').trim();

        if (!studentName || !email || !whatsapp || !batch) {
          return jsonResponse(res, 400, { error: 'Please fill in Full name, email, WhatsApp number, and Batch.' });
        }
        if (!/^\d{10}$/.test(whatsapp)) {
          return jsonResponse(res, 400, { error: 'WhatsApp number must be exactly 10 digits.' });
        }
        if (testRow.access_code && accessCode.toUpperCase() !== testRow.access_code.toUpperCase()) {
          return jsonResponse(res, 403, { error: 'Invalid access code. Please check with your mentor.' });
        }

        const qIds = JSON.parse(testRow.question_ids_json);
        const questions = await getQuestionsByIds(qIds);
        const resultRow = await ensureClassResultForTest(testRow);

        const existingSub = await dbGet(
          'SELECT * FROM submissions WHERE result_id = ? AND whatsapp = ? ORDER BY id DESC LIMIT 1',
          [resultRow.id, whatsapp]
        );

        if (existingSub && existingSub.status === 'submitted') {
          return jsonResponse(res, 409, {
            alreadySubmitted: true,
            error:
              'You have already appeared for this test with this mobile number. Each mobile number can appear only once. Your mentor will provide your result.',
          });
        }

        let submissionId;
        let savedAnswers = {};
        let savedReview = [];
        let savedVisited = [questions[0]?.id].filter(Boolean);
        let tabSwitches = 0;
        let startedAt = new Date().toISOString();

        if (existingSub && existingSub.status === 'in_progress') {
          submissionId = Number(existingSub.id);
          savedAnswers = JSON.parse(existingSub.answers_json || '{}');
          savedReview = JSON.parse(existingSub.marked_review_json || '[]');
          savedVisited = JSON.parse(existingSub.visited_json || '[]');
          tabSwitches = Number(existingSub.tab_switches || 0);
          startedAt = existingSub.started_at;
          await dbRun(
            'UPDATE submissions SET student_name = ?, whatsapp = ?, parent_email = ?, batch = ? WHERE id = ?',
            [studentName, whatsapp, parentEmail, batch, submissionId]
          );
        } else {
          const maxScore = questions.length * Number(testRow.positive_marks);
          submissionId = await dbInsert(
            `INSERT INTO submissions (
              test_id, result_id, student_name, email, whatsapp, parent_email, batch,
              answers_json, marked_review_json, visited_json, max_score,
              skipped_count, status, started_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '[]', ?, ?, ?, 'in_progress', ?)`,
            [
              testRow.id,
              resultRow.id,
              studentName,
              email,
              whatsapp,
              parentEmail,
              batch,
              JSON.stringify(savedVisited),
              maxScore,
              questions.length,
              startedAt,
            ]
          );
        }

        const elapsedSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
        const totalSeconds = Number(testRow.duration_minutes) * 60;
        const remainingSeconds = Math.max(0, totalSeconds - elapsedSeconds);

        return jsonResponse(res, 200, {
          alreadySubmitted: false,
          submissionId,
          startedAt,
          remainingSeconds,
          savedAnswers,
          savedReview,
          savedVisited,
          tabSwitches,
          questions: questions.map(sanitizeQuestionForStudent),
        });
      }

      if (method === 'POST' && subroute === 'sync') {
        const body = await parseBody(req);
        const submissionId = Number(body.submissionId);
        if (!submissionId) return jsonResponse(res, 400, { error: 'submissionId required.' });
        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND test_id = ?', [submissionId, testRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
        if (sub.status === 'submitted') return jsonResponse(res, 200, { ok: true, alreadySubmitted: true });

        await dbRun(
          `UPDATE submissions
           SET answers_json = ?, marked_review_json = ?, visited_json = ?, tab_switches = ?
           WHERE id = ?`,
          [
            JSON.stringify(body.answers || {}),
            JSON.stringify(body.markedReview || []),
            JSON.stringify(body.visited || []),
            Number(body.tabSwitches || 0),
            submissionId,
          ]
        );
        return jsonResponse(res, 200, { ok: true });
      }

      if (method === 'POST' && subroute === 'submit') {
        const body = await parseBody(req);
        const submissionId = Number(body.submissionId);
        if (!submissionId) return jsonResponse(res, 400, { error: 'submissionId required.' });

        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND test_id = ?', [submissionId, testRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });

        const qIds = JSON.parse(testRow.question_ids_json);
        const questions = await getQuestionsByIds(qIds);

        if (sub.status === 'submitted') {
          return jsonResponse(res, 200, {
            ok: true,
            acknowledgement: {
              studentName: sub.student_name,
              whatsapp: sub.whatsapp,
              batch: sub.batch,
              testTitle: testRow.title,
              submittedAt: sub.submitted_at,
              autoSubmitted: Boolean(sub.auto_submitted),
              message: 'Thank you for appearing in the test. Your mentor will provide your result.',
            },
          });
        }

        const answers = body.answers || JSON.parse(sub.answers_json || '{}');
        const graded = gradeSubmission(testRow, questions, answers);
        const submittedAt = new Date().toISOString();
        const tabSwitches = Number(body.tabSwitches ?? sub.tab_switches ?? 0);
        const autoSubmitted = body.autoSubmitted ? 1 : 0;

        await dbRun(
          `UPDATE submissions
           SET answers_json = ?,
               marked_review_json = ?,
               visited_json = ?,
               score = ?,
               max_score = ?,
               correct_count = ?,
               wrong_count = ?,
               skipped_count = ?,
               accuracy = ?,
               tab_switches = ?,
               auto_submitted = ?,
               status = 'submitted',
               submitted_at = ?
           WHERE id = ?`,
          [
            JSON.stringify(answers),
            JSON.stringify(body.markedReview || []),
            JSON.stringify(body.visited || []),
            graded.score,
            graded.maxScore,
            graded.correct,
            graded.wrong,
            graded.skipped,
            graded.accuracy,
            tabSwitches,
            autoSubmitted,
            submittedAt,
            submissionId,
          ]
        );

        let whatsappAutoSent = false;
        if (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID) {
          try {
            const updatedSub = await dbGet('SELECT * FROM submissions WHERE id = ?', [submissionId]);
            const resultRow = await ensureClassResultForTest(testRow);
            const { buffer } = await generateStudentPdfBuffer(resultRow, updatedSub);
            const safeName = `${sub.student_name}_${testRow.code}_Result.pdf`.replace(/[^a-zA-Z0-9._-]+/g, '_');
            const sent = await sendPdfViaWhatsAppCloudApi(
              sub.whatsapp,
              buffer,
              safeName,
              `Result Card for ${testRow.title} — ${sub.student_name} (${graded.score}/${graded.maxScore})`
            );
            whatsappAutoSent = Boolean(sent.sent);
          } catch (waErr) {
            console.error('WhatsApp auto-send error:', waErr.message);
          }
        }

        return jsonResponse(res, 200, {
          ok: true,
          whatsappAutoSent,
          acknowledgement: {
            studentName: sub.student_name,
            whatsapp: sub.whatsapp,
            batch: sub.batch,
            testTitle: testRow.title,
            submittedAt,
            autoSubmitted: Boolean(autoSubmitted),
            message: 'Thank you for appearing in the test. Your mentor will provide your result.',
          },
        });
      }

      if (method === 'GET' && subroute === 'results') {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) return jsonResponse(res, 403, { error: 'Access denied for this test.' });
        return jsonResponse(res, 200, await buildClassResult(await ensureClassResultForTest(testRow)));
      }

      const subPdfMatch = subroute.match(/^submissions\/(\d+)\/pdf$/);
      if (subPdfMatch && method === 'GET') {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) return jsonResponse(res, 403, { error: 'Access denied for this test.' });
        const subId = Number(subPdfMatch[1]);
        const resultRow = await ensureClassResultForTest(testRow);
        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
        const { buffer } = await generateStudentPdfBuffer(resultRow, sub);
        const filename = `${sub.student_name}_${testRow.code}_Result.pdf`.replace(/[^a-zA-Z0-9._-]+/g, '_');
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(buffer);
      }

      const subWaMatch = subroute.match(/^submissions\/(\d+)\/send-whatsapp$/);
      if (subWaMatch && method === 'POST') {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) return jsonResponse(res, 403, { error: 'Access denied for this test.' });
        const subId = Number(subWaMatch[1]);
        const resultRow = await ensureClassResultForTest(testRow);
        const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
        if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });

        const { buffer, report } = await generateStudentPdfBuffer(resultRow, sub);
        const filename = `${sub.student_name}_${testRow.code}_Result.pdf`.replace(/[^a-zA-Z0-9._-]+/g, '_');
        const caption = `Hi ${sub.student_name}, here is your ${testRow.title} Result Card with correct answers.\nScore: ${report.score}/${report.maxScore} | Rank: #${report.rank || '-'} | Accuracy: ${report.accuracy}%`;

        const sent = await sendPdfViaWhatsAppCloudApi(sub.whatsapp, buffer, filename, caption);
        const toNumber = sub.whatsapp.length === 10 ? `91${sub.whatsapp}` : sub.whatsapp;
        return jsonResponse(res, 200, {
          sentViaApi: sent.sent,
          whatsapp: sub.whatsapp,
          pdfUrl: `/api/results/${resultRow.id}/submissions/${sub.id}/pdf`,
          whatsappUrl: `https://wa.me/${toNumber}?text=${encodeURIComponent(caption)}`,
        });
      }

      const subDetailMatch = subroute.match(/^submissions\/(\d+)$/);
      if (subDetailMatch) {
        const mentor = await requireMentor(req, res);
        if (!mentor) return;
        if (!canAccessTest(mentor, testRow)) return jsonResponse(res, 403, { error: 'Access denied for this test.' });
        const subId = Number(subDetailMatch[1]);
        const resultRow = await ensureClassResultForTest(testRow);
        if (method === 'GET') {
          const sub = await dbGet('SELECT * FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
          if (!sub) return jsonResponse(res, 404, { error: 'Submission not found.' });
          const qIds = JSON.parse(resultRow.question_ids_json);
          const questions = await getQuestionsByIds(qIds);
          const graded = gradeSubmission(resultRow, questions, JSON.parse(sub.answers_json || '{}'));
          const ranked = await buildRankedSubmissions(resultRow);
          const myRank = ranked.find((r) => r.id === Number(sub.id))?.rank || null;
          return jsonResponse(res, 200, {
            submissionId: Number(sub.id),
            studentName: sub.student_name,
            email: sub.email,
            whatsapp: sub.whatsapp,
            parentEmail: sub.parent_email,
            batch: sub.batch,
            startedAt: sub.started_at,
            submittedAt: sub.submitted_at,
            tabSwitches: Number(sub.tab_switches),
            autoSubmitted: Boolean(sub.auto_submitted),
            rank: myRank,
            totalAppeared: ranked.length,
            ...graded,
          });
        }
        if (method === 'DELETE') {
          await dbRun('DELETE FROM submissions WHERE id = ? AND result_id = ?', [subId, resultRow.id]);
          return jsonResponse(res, 200, { ok: true });
        }
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    if (!err.statusCode || err.statusCode >= 500) console.error(err);
    jsonResponse(res, err.statusCode || 500, { error: err.message || 'Internal server error' });
  }
}

const isMainEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!process.env.VERCEL && isMainEntry) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, HOST, () => {
    console.log(`CMAT Test Admin Portal running at http://localhost:${PORT}`);
    const lans = getLanUrls(PORT);
    if (lans.length > 0) {
      console.log(`Shareable LAN URL(s): ${lans.join(', ')}`);
    }
  });
}
