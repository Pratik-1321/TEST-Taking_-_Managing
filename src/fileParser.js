import path from 'node:path';
import { extractText } from 'unpdf';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cur.trim());
        cur = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cur.trim());
        rows.push(row);
        row = [];
        cur = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(cur.trim());
        rows.push(row);
        row = [];
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell !== ''));
}

function normalizeQuestion(raw, idx) {
  const opts =
    raw.options && typeof raw.options === 'object'
      ? raw.options
      : {
          A: raw.A ?? raw.a ?? raw.optionA ?? raw.option_a ?? '',
          B: raw.B ?? raw.b ?? raw.optionB ?? raw.option_b ?? '',
          C: raw.C ?? raw.c ?? raw.optionC ?? raw.option_c ?? '',
          D: raw.D ?? raw.d ?? raw.optionD ?? raw.option_d ?? '',
        };
  const word = String(raw.word || '').trim();
  let prompt = String(raw.prompt || raw.question || raw.stem || '').trim();
  if (!prompt && word) {
    prompt = `Choose the option that best defines the word: ${word}`;
  }
  const cleanOpts = {
    A: String(opts.A ?? '').trim(),
    B: String(opts.B ?? '').trim(),
    C: String(opts.C ?? '').trim(),
    D: String(opts.D ?? '').trim(),
  };
  if (!prompt || !cleanOpts.A || !cleanOpts.B || !cleanOpts.C || !cleanOpts.D) {
    throw new Error(`Question ${idx + 1} is incomplete (missing prompt or options A-D).`);
  }
  return {
    number: Number(raw.number || idx + 1),
    word,
    prompt,
    options: cleanOpts,
    topic: String(raw.topic || 'General').trim() || 'General',
    difficulty: String(raw.difficulty || 'CMAT').trim() || 'CMAT',
  };
}

function pairsToMcqs(pairs, topic = 'CMAT Vocabulary') {
  if (pairs.length < 4) {
    throw new Error('Need at least 4 word/meaning rows to auto-generate 4-option MCQs.');
  }
  const out = [];
  const meanings = pairs.map((p) => p[1]);
  for (let i = 0; i < pairs.length; i++) {
    const [word, meaning] = pairs[i];
    const distractors = meanings.filter((m, j) => j !== i && m !== meaning);
    const step = Math.max(1, Math.floor(distractors.length / 3));
    const chosen = [];
    const seen = new Set([meaning]);
    for (let offset = 0; offset < distractors.length; offset++) {
      const cand = distractors[(i + offset * step) % distractors.length];
      if (!seen.has(cand)) {
        seen.add(cand);
        chosen.push(cand);
      }
      if (chosen.length === 3) break;
    }
    if (chosen.length < 3) continue;
    const slots = [meaning, chosen[0], chosen[1], chosen[2]];
    const rot = i % 4;
    const rotated = [...slots.slice(rot), ...slots.slice(0, rot)];
    out.push({
      number: out.length + 1,
      word,
      prompt: `Choose the option that best defines the word: ${word}`,
      options: { A: rotated[0], B: rotated[1], C: rotated[2], D: rotated[3] },
      topic,
      difficulty: 'CMAT',
    });
  }
  return out;
}

function parseTabularRows(rows) {
  const cleanRows = rows
    .map((r) => r.map((c) => String(c ?? '').trim()))
    .filter((r) => r.some((c) => c !== ''));
  if (cleanRows.length < 2) {
    throw new Error('Tabular file must have a header row and at least one data row.');
  }
  const headers = cleanRows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const idxOf = (...names) => headers.findIndex((h) => names.includes(h));

  const iWord = idxOf('word', 'term', 'vocab');
  const iPrompt = idxOf('prompt', 'question', 'stem', 'q');
  const iA = idxOf('a', 'optiona', 'opta', 'choicea');
  const iB = idxOf('b', 'optionb', 'optb', 'choiceb');
  const iC = idxOf('c', 'optionc', 'optc', 'choicec');
  const iD = idxOf('d', 'optiond', 'optd', 'choiced');
  const iTopic = idxOf('topic', 'category', 'subject');
  const iDiff = idxOf('difficulty', 'level');

  if (iA >= 0 && iB >= 0 && iC >= 0 && iD >= 0) {
    return cleanRows.slice(1).map((r, idx) =>
      normalizeQuestion(
        {
          word: iWord >= 0 ? r[iWord] : '',
          prompt: iPrompt >= 0 ? r[iPrompt] : '',
          options: { A: r[iA], B: r[iB], C: r[iC], D: r[iD] },
          topic: (iTopic >= 0 ? r[iTopic] : '') || 'CMAT Vocabulary',
          difficulty: (iDiff >= 0 ? r[iDiff] : '') || 'CMAT',
        },
        idx
      )
    );
  }

  const iMeaning = idxOf('meaning', 'definition', 'answer', 'correct');
  if ((iWord >= 0 && iMeaning >= 0) || cleanRows[0].length === 2) {
    const wi = iWord >= 0 ? iWord : 0;
    const mi = iMeaning >= 0 ? iMeaning : 1;
    const pairs = cleanRows
      .slice(1)
      .filter((r) => r[wi] && r[mi])
      .map((r) => [r[wi], r[mi]]);
    return pairsToMcqs(pairs);
  }

  throw new Error('Could not find MCQ columns (prompt/question, A, B, C, D) or Word/Meaning columns.');
}

function parseFreeformText(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) throw new Error('No readable text found in file.');

  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // 1) Pipe-delimited lines
  if (lines.slice(0, 10).filter((l) => l.includes('|')).length >= Math.min(3, lines.length)) {
    const pipeRows = lines.filter((l) => l.includes('|')).map((l) => l.split('|').map((p) => p.trim()));
    if (pipeRows[0].length >= 5) {
      return pipeRows.map((parts, idx) => {
        if (parts.length >= 6 && parts[1].length > 0 && parts.length >= 7) {
          return normalizeQuestion(
            {
              word: parts[0],
              prompt: parts[1],
              options: { A: parts[2], B: parts[3], C: parts[4], D: parts[5] },
              topic: parts[7] || 'CMAT Vocabulary',
            },
            idx
          );
        }
        if (parts.length === 6) {
          return normalizeQuestion(
            {
              prompt: parts[0],
              options: { A: parts[1], B: parts[2], C: parts[3], D: parts[4] },
            },
            idx
          );
        }
        return normalizeQuestion(
          {
            prompt: parts[0],
            options: { A: parts[1], B: parts[2], C: parts[3], D: parts[4] },
          },
          idx
        );
      });
    }
    if (pipeRows[0].length === 2) {
      return pairsToMcqs(pipeRows.filter((p) => p[0] && p[1]).map((p) => [p[0], p[1]]));
    }
  }

  // 2) Numbered MCQ blocks
  const body = text.split(/\n\s*(?:answer\s*key|answers\s*sheet)\s*[:\-]?\s*\n/i)[0];
  const qPattern = /^(?:Q\.?\s*)?(\d{1,3})\s*[\.\)]\s+(.+)$/gm;
  const matches = [...body.matchAll(qPattern)];
  const parsed = [];

  for (let idx = 0; idx < matches.length; idx++) {
    const m = matches[idx];
    const qNum = Number(m[1]);
    const start = m.index;
    const end = idx + 1 < matches.length ? matches[idx + 1].index : body.length;
    let chunk = body.slice(start, end).trim();

    // Strip any inline answer label from chunk
    chunk = chunk.replace(/(?:correct\s+answer|ans(?:wer)?|correct|key)\s*[:\.\-]?\s*\(?[A-D]\)?.*/is, '').trim();

    const optPat = /(?:^|\s)(?:\(([A-D])\)|([A-D])[\.\)\:])\s+|^([A-D])\s+(?=[A-Z])/gm;
    const optMatches = [...chunk.matchAll(optPat)];
    const lettersFound = optMatches.map((om) => (om[1] || om[2] || om[3]).toUpperCase());

    let aPos = -1;
    for (let k = 0; k <= lettersFound.length - 4; k++) {
      if (
        lettersFound[k] === 'A' &&
        lettersFound[k + 1] === 'B' &&
        lettersFound[k + 2] === 'C' &&
        lettersFound[k + 3] === 'D'
      ) {
        aPos = k;
      }
    }
    if (aPos < 0) continue;

    const chosen = optMatches.slice(aPos, aPos + 4);
    let stem = chunk
      .slice(0, chosen[0].index)
      .replace(/^(?:Q\.?\s*)?\d{1,3}\s*[\.\)]\s*/, '')
      .trim();
    if (!stem) stem = m[2].trim();

    const options = {};
    for (let j = 0; j < 4; j++) {
      const om = chosen[j];
      const oStart = om.index + om[0].length;
      const oEnd = j + 1 < 4 ? chosen[j + 1].index : chunk.length;
      const letterKey = (om[1] || om[2] || om[3]).toUpperCase();
      let val = chunk.slice(oStart, oEnd).replace(/\s+/g, ' ').trim();
      val = val.replace(/(\*|\(correct\))$/i, '').trim();
      options[letterKey] = val;
    }

    if (!options.A || !options.B || !options.C || !options.D) continue;

    let word = '';
    let prompt = stem;
    if (/^[A-Za-z\-]{2,30}$/.test(stem)) {
      word = stem.toUpperCase();
      prompt = `Choose the option that best defines the word: ${word}`;
    }

    parsed.push({
      number: qNum,
      word,
      prompt,
      options,
      topic: word ? 'CMAT Vocabulary' : 'General',
      difficulty: 'CMAT',
    });
  }

  if (parsed.length > 0) return parsed;
  throw new Error('Could not detect MCQs (numbered questions with options A-D) or Word/Meaning rows in this file.');
}

async function extractTextFromBuffer(fileName, buffer) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.pdf') {
    const res = await extractText(new Uint8Array(buffer), { mergePages: true });
    const txt = Array.isArray(res.text) ? res.text.join('\n') : String(res.text || '');
    if (txt.trim().length < 25) {
      throw new Error(
        'This PDF appears to be a scanned image without selectable text. On cloud hosting, please upload a text-based PDF, Word (.docx), Excel (.xlsx), CSV, JSON, or TXT file.'
      );
    }
    return txt;
  }
  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ buffer });
    return res.value || '';
  }
  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xltx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) return '';
    const lines = [];
    ws.eachRow((row) => {
      const vals = row.values.slice(1).map((v) => String(v?.text ?? v ?? '').trim());
      if (vals.some(Boolean)) lines.push(vals.join(' '));
    });
    return lines.join('\n');
  }
  if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
    throw new Error(
      'Image OCR requires a local Windows environment. On Vercel, please upload a PDF, Word (.docx), Excel (.xlsx), CSV, JSON, or TXT file.'
    );
  }
  return buffer.toString('utf8');
}

export async function parseQuestionBuffer(fileName, buffer) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  let questions = [];

  if (ext === '.json') {
    const data = JSON.parse(buffer.toString('utf8'));
    const arr = Array.isArray(data) ? data : data.questions || data.items || [];
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error('JSON file must contain an array of questions.');
    }
    if (arr.every((x) => x && typeof x === 'object' && 'meaning' in x && !('options' in x))) {
      questions = pairsToMcqs(arr.map((x) => [String(x.word || ''), String(x.meaning || '')]));
    } else {
      questions = arr.map((x, i) => normalizeQuestion(x, i));
    }
  } else if (ext === '.csv' || ext === '.tsv') {
    const rows = parseCsvRows(buffer.toString('utf8').replace(/^\uFEFF/, ''), ext === '.tsv' ? '\t' : ',');
    questions = parseTabularRows(rows);
  } else if (ext === '.xlsx' || ext === '.xlsm' || ext === '.xltx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new Error('Excel file has no worksheets.');
    const rows = [];
    ws.eachRow((row) => {
      rows.push(row.values.slice(1).map((v) => String(v?.text ?? v ?? '').trim()));
    });
    questions = parseTabularRows(rows);
  } else if (ext === '.html' || ext === '.htm') {
    const rawHtml = buffer.toString('utf8');
    const pipeMatches = [...rawHtml.matchAll(/^([A-Za-z\-]{2,30})\|([^\n`"<>{}]{6,200})\.?$/gm)];
    if (pipeMatches.length >= 4) {
      questions = pairsToMcqs(pipeMatches.map((m) => [m[1].trim(), m[2].trim()]));
    } else {
      const cleaned = decodeHtmlEntities(
        rawHtml
          .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
          .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
      );
      questions = parseFreeformText(cleaned);
    }
  } else {
    const text = await extractTextFromBuffer(fileName, buffer);
    questions = parseFreeformText(text);
  }

  return {
    questionCount: questions.length,
    questions,
  };
}

export function parseAnswerKeyText(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) throw new Error('Answer key is empty.');
  const mapping = {};

  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (Array.isArray(obj)) {
        obj.forEach((v, i) => {
          const a = String(typeof v === 'object' ? v.correct || v.answer : v).trim().toUpperCase();
          if (['A', 'B', 'C', 'D'].includes(a)) mapping[String(i + 1)] = a;
        });
      } else if (obj && typeof obj === 'object') {
        Object.entries(obj).forEach(([k, v]) => {
          const a = String(v).trim().toUpperCase();
          if (['A', 'B', 'C', 'D'].includes(a)) mapping[String(k).trim()] = a;
        });
      }
      if (Object.keys(mapping).length > 0) {
        return { answers: mapping, count: Object.keys(mapping).length };
      }
    } catch {
      // fall through
    }
  }

  const numbered = [...raw.matchAll(/(?:Q\.?\s*)?(\d{1,3})\s*[\.\-\:\)\s]\s*\(?([A-Da-d])\)?\b/g)];
  if (numbered.length > 0) {
    for (const m of numbered) mapping[String(Number(m[1]))] = m[2].toUpperCase();
    return { answers: mapping, count: Object.keys(mapping).length };
  }

  const tokens = raw.match(/\b([A-Da-d])\b/g) || [];
  if (tokens.length > 0) {
    tokens.forEach((l, i) => {
      mapping[String(i + 1)] = l.toUpperCase();
    });
    return { answers: mapping, count: Object.keys(mapping).length };
  }

  throw new Error('Could not detect A/B/C/D answers. Use formats like "1-C, 2-A, 3-D" or "C A D".');
}

export async function parseAnswerKeyBuffer(fileName, buffer) {
  const rawText = await extractTextFromBuffer(fileName, buffer);
  const parsed = parseAnswerKeyText(rawText);
  return { ...parsed, rawText };
}
