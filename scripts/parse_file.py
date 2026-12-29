import csv
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import html as html_lib

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(SCRIPT_DIR)
OCR_PS1 = os.path.join(SCRIPT_DIR, 'ocr_win.ps1')
VOCAB_JSON = os.path.join(ROOT_DIR, 'data', 'vocab_test3.json')


def load_known_answers():
    known = {}
    if os.path.exists(VOCAB_JSON):
        try:
            with open(VOCAB_JSON, 'r', encoding='utf-8') as f:
                for q in json.load(f):
                    w = (q.get('word') or '').strip().upper()
                    c = (q.get('correct') or '').strip().upper()
                    if w and c in ('A', 'B', 'C', 'D'):
                        known[w] = c
        except Exception:
            pass
    return known


KNOWN_WORD_ANSWERS = load_known_answers()


def run_win_ocr(image_path: str) -> str:
    proc = subprocess.run(
        ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OCR_PS1, '-ImagePath', os.path.abspath(image_path)],
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or 'Windows OCR failed')
    return proc.stdout


def normalize_question(raw: dict, idx: int) -> dict:
    opts = raw.get('options')
    if not isinstance(opts, dict):
        opts = {
            'A': raw.get('A') or raw.get('a') or raw.get('optionA') or raw.get('option_a') or '',
            'B': raw.get('B') or raw.get('b') or raw.get('optionB') or raw.get('option_b') or '',
            'C': raw.get('C') or raw.get('c') or raw.get('optionC') or raw.get('option_c') or '',
            'D': raw.get('D') or raw.get('d') or raw.get('optionD') or raw.get('option_d') or '',
        }
    word = str(raw.get('word') or '').strip()
    prompt = str(raw.get('prompt') or raw.get('question') or raw.get('stem') or '').strip()
    if not prompt and word:
        prompt = f'Choose the option that best defines the word: {word}'

    clean_opts = {k: str(opts.get(k) or '').strip() for k in ('A', 'B', 'C', 'D')}
    if not prompt or not all(clean_opts.values()):
        raise ValueError(f'Question {idx + 1} is incomplete (missing prompt or options A-D).')

    return {
        'number': int(raw.get('number') or (idx + 1)),
        'word': word,
        'prompt': prompt,
        'options': clean_opts,
        'topic': str(raw.get('topic') or 'General').strip() or 'General',
        'difficulty': str(raw.get('difficulty') or 'CMAT').strip() or 'CMAT',
    }


def pairs_to_mcqs(pairs: list[tuple[str, str]], topic='CMAT Vocabulary') -> list[dict]:
    if len(pairs) < 4:
        raise ValueError('Need at least 4 word/meaning rows to auto-generate 4-option MCQs.')
    questions = []
    meanings = [m for _, m in pairs]
    for i, (word, meaning) in enumerate(pairs):
        distractors = [m for j, m in enumerate(meanings) if j != i and m != meaning]
        # Deterministic pick of 3 distinct distractors
        step = max(1, len(distractors) // 3)
        chosen = []
        seen = {meaning}
        for offset in range(len(distractors)):
            cand = distractors[(i + offset * step) % len(distractors)]
            if cand not in seen:
                seen.add(cand)
                chosen.append(cand)
            if len(chosen) == 3:
                break
        if len(chosen) < 3:
            continue
        slots = [meaning, chosen[0], chosen[1], chosen[2]]
        rot = i % 4
        rotated = slots[rot:] + slots[:rot]
        letters = ['A', 'B', 'C', 'D']
        correct_letter = letters[rotated.index(meaning)]
        questions.append({
            'word': word,
            'prompt': f'Choose the option that best defines the word: {word}',
            'options': dict(zip(letters, rotated)),
            'correct': correct_letter,
            'topic': topic,
            'difficulty': 'CMAT',
        })
    return questions


def parse_tabular_rows(rows: list[list[str]]) -> list[dict]:
    rows = [[str(c or '').strip() for c in r] for r in rows if any(str(c or '').strip() for c in r)]
    if len(rows) < 2:
        raise ValueError('Tabular file must have a header row and at least one data row.')
    headers = [re.sub(r'[^a-z0-9]', '', h.lower()) for h in rows[0]]

    def idx_of(*names):
        for n in names:
            if n in headers:
                return headers.index(n)
        return -1

    i_word = idx_of('word', 'term', 'vocab')
    i_prompt = idx_of('prompt', 'question', 'stem', 'q')
    i_a = idx_of('a', 'optiona', 'opta', 'choicea')
    i_b = idx_of('b', 'optionb', 'optb', 'choiceb')
    i_c = idx_of('c', 'optionc', 'optc', 'choicec')
    i_d = idx_of('d', 'optiond', 'optd', 'choiced')
    i_corr = idx_of('correct', 'answer', 'ans', 'key', 'correctoption')
    i_topic = idx_of('topic', 'category', 'subject')
    i_diff = idx_of('difficulty', 'level')

    # Full MCQ table
    if i_a >= 0 and i_b >= 0 and i_c >= 0 and i_d >= 0:
        out = []
        for idx, r in enumerate(rows[1:]):
            def cell(i):
                return r[i] if 0 <= i < len(r) else ''
            out.append(normalize_question({
                'word': cell(i_word),
                'prompt': cell(i_prompt),
                'options': {'A': cell(i_a), 'B': cell(i_b), 'C': cell(i_c), 'D': cell(i_d)},
                'correct': cell(i_corr),
                'topic': cell(i_topic) or 'CMAT Vocabulary',
                'difficulty': cell(i_diff) or 'CMAT',
            }, idx))
        return out

    # 2-column Word + Meaning / Question + Answer table
    i_meaning = idx_of('meaning', 'definition', 'answer', 'correct')
    if (i_word >= 0 and i_meaning >= 0) or len(rows[0]) == 2:
        wi = i_word if i_word >= 0 else 0
        mi = i_meaning if i_meaning >= 0 else 1
        pairs = [(r[wi], r[mi]) for r in rows[1:] if len(r) > max(wi, mi) and r[wi] and r[mi]]
        return pairs_to_mcqs(pairs)

    raise ValueError('Could not find MCQ columns (prompt/question, A, B, C, D, correct) or Word/Meaning columns.')


def extract_answer_key_map(text: str) -> dict[int, str]:
    ans_map = {}
    # Look ONLY for an explicit "Answer Key / Answers / Solutions" section near bottom
    m = re.search(r'(?im)^(?:answer\s*key|answers\s*sheet|answers|solutions)\s*[:\-]?\s*(.+)$', text, re.DOTALL)
    if not m:
        return ans_map
    block = m.group(1)
    for num_s, letter in re.findall(r'\b(\d{1,3})\s*[\.\-\:\)]\s*\(?([A-Da-d])\)?\b', block):
        ans_map[int(num_s)] = letter.upper()
    return ans_map


def parse_freeform_text(text: str) -> list[dict]:
    text = text.replace('\r\n', '\n').replace('\r', '\n').strip()
    if not text:
        raise ValueError('No readable text found in file.')

    lines = [l.strip() for l in text.split('\n') if l.strip()]

    # 1) Pipe-delimited lines (word|prompt|A|B|C|D|correct OR word|meaning)
    if sum(1 for l in lines[:10] if '|' in l) >= min(3, len(lines)):
        pipe_rows = [l.split('|') for l in lines if '|' in l]
        if len(pipe_rows[0]) >= 6:
            out = []
            for idx, parts in enumerate(pipe_rows):
                parts = [p.strip() for p in parts]
                if len(parts) >= 7:
                    out.append(normalize_question({
                        'word': parts[0],
                        'prompt': parts[1],
                        'options': {'A': parts[2], 'B': parts[3], 'C': parts[4], 'D': parts[5]},
                        'correct': parts[6],
                        'topic': parts[7] if len(parts) > 7 else 'CMAT Vocabulary',
                    }, idx))
                else:
                    out.append(normalize_question({
                        'prompt': parts[0],
                        'options': {'A': parts[1], 'B': parts[2], 'C': parts[3], 'D': parts[4]},
                        'correct': parts[5],
                    }, idx))
            return out
        elif len(pipe_rows[0]) == 2:
            pairs = [(p[0].strip(), p[1].strip()) for p in pipe_rows if len(p) >= 2 and p[0].strip() and p[1].strip()]
            return pairs_to_mcqs(pairs)

    # 2) Numbered MCQ blocks: e.g. "1. ABSTEMIOUS" or "Q1) ..." followed by A. / B. / C. / D.
    # Strip trailing answer key section before parsing blocks, while extracting key map first
    ans_key_map = extract_answer_key_map(text)
    body = re.split(r'\n\s*(?:answer\s*key|answers\s*sheet)\s*[:\-]?\s*\n', text, maxsplit=1, flags=re.IGNORECASE)[0]

    # Split on question starts: line beginning with optional Q + number + (. or ))
    q_pattern = re.compile(r'(?m)^(?:Q\.?\s*)?(\d{1,3})\s*[\.\)]\s+(.+)$')
    matches = list(q_pattern.finditer(body))

    parsed = []
    for idx, m in enumerate(matches):
        q_num = int(m.group(1))
        start = m.start()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(body)
        chunk = body[start:end].strip()

        # Check inline answer line inside chunk
        inline_ans = ''
        ans_match = re.search(r'(?i)(?:correct\s+answer|ans(?:wer)?|correct|key)\s*[:\.\-]?\s*\(?([A-D])\)?', chunk)
        if ans_match:
            inline_ans = ans_match.group(1).upper()
            chunk = chunk[:ans_match.start()].strip()

        # Find options A, B, C, D (multi-line or inline, resilient to (A), A., A), or OCR missing punctuation)
        opt_pat = re.compile(r'(?:(?<=^)|(?<=\s))(?:\(([A-D])\)|([A-D])[\.\)\:])\s+|^([A-D])\s+(?=[A-Z])', re.MULTILINE)
        opt_matches = list(opt_pat.finditer(chunk))
        # Keep the last sequence containing A, B, C, D in order
        letters_found = [(om.group(1) or om.group(2) or om.group(3)).upper() for om in opt_matches]
        a_pos = -1
        for k in range(len(letters_found) - 3):
            if letters_found[k:k+4] == ['A', 'B', 'C', 'D']:
                a_pos = k
        if a_pos < 0:
            continue

        chosen_oms = opt_matches[a_pos:a_pos+4]
        stem = chunk[len(m.group(0).split('\n')[0]) - len(m.group(2)):chosen_oms[0].start()].strip()
        # Clean leading "1. " from stem
        stem = re.sub(r'^(?:Q\.?\s*)?\d{1,3}\s*[\.\)]\s*', '', chunk[:chosen_oms[0].start()].strip()).strip()
        if not stem:
            stem = m.group(2).strip()

        options = {}
        for j, om in enumerate(chosen_oms):
            o_start = om.end()
            o_end = chosen_oms[j + 1].start() if j + 1 < 4 else len(chunk)
            val = re.sub(r'\s+', ' ', chunk[o_start:o_end]).strip()
            # Check for trailing * or [correct] marker on option
            letter_key = (om.group(1) or om.group(2) or om.group(3)).upper()
            if val.endswith('*') or '(correct)' in val.lower():
                inline_ans = letter_key
                val = re.sub(r'(\*|\(correct\))$', '', val, flags=re.IGNORECASE).strip()
            options[letter_key] = val

        if not all(options.get(l) for l in ('A', 'B', 'C', 'D')):
            continue

        # Detect single-word vocabulary title if stem is a single uppercase word
        word = ''
        prompt = stem
        if re.fullmatch(r'[A-Za-z\-]{2,30}', stem):
            word = stem.upper()
            prompt = f'Choose the option that best defines the word: {word}'

        corr = inline_ans or ans_key_map.get(q_num, '')

        parsed.append({
            'number': q_num,
            'word': word,
            'prompt': prompt,
            'options': options,
            'topic': 'CMAT Vocabulary' if word else 'General',
            'difficulty': 'CMAT',
        })

    if parsed:
        return parsed

    raise ValueError('Could not detect MCQs (numbered questions with options A-D) or Word/Meaning rows in this file.')


def parse_file(file_path: str) -> dict:
    ext = os.path.splitext(file_path)[1].lower()
    questions = []

    if ext == '.json':
        with open(file_path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        arr = data if isinstance(data, list) else (data.get('questions') or data.get('items') or [])
        if not isinstance(arr, list) or not arr:
            raise ValueError('JSON file must contain an array of questions.')
        if all(isinstance(x, dict) and 'meaning' in x and 'options' not in x for x in arr):
            pairs = [(str(x.get('word', '')), str(x.get('meaning', ''))) for x in arr]
            questions = pairs_to_mcqs(pairs)
        else:
            questions = [normalize_question(x, i) for i, x in enumerate(arr)]

    elif ext in ('.csv', '.tsv'):
        with open(file_path, 'r', encoding='utf-8-sig', errors='replace') as f:
            text = f.read()
        delim = '\t' if ext == '.tsv' else ','
        rows = list(csv.reader(io.StringIO(text), delimiter=delim))
        questions = parse_tabular_rows(rows)

    elif ext in ('.xlsx', '.xlsm', '.xltx'):
        import openpyxl
        wb = openpyxl.load_workbook(file_path, data_only=True)
        ws = wb.active
        rows = [[cell for cell in row] for row in ws.iter_rows(values_only=True)]
        questions = parse_tabular_rows(rows)

    elif ext == '.docx':
        import docx
        doc = docx.Document(file_path)
        table_parsed = []
        for tbl in doc.tables:
            rows = [[c.text.strip() for c in row.cells] for row in tbl.rows]
            try:
                table_parsed.extend(parse_tabular_rows(rows))
            except Exception:
                pass
        if table_parsed:
            questions = table_parsed
        else:
            text = '\n'.join(p.text for p in doc.paragraphs if p.text.strip())
            questions = parse_freeform_text(text)

    elif ext == '.pdf':
        import pymupdf
        doc = pymupdf.open(file_path)
        text_pages = [page.get_text('text', sort=True) for page in doc]
        joined = '\n'.join(text_pages).strip()
        # If scanned PDF (very little selectable text), OCR each page with Windows OCR
        if len(joined) < max(60, len(doc) * 25):
            ocr_pages = []
            with tempfile.TemporaryDirectory() as tmpdir:
                for idx, page in enumerate(doc):
                    pix = page.get_pixmap(dpi=180)
                    img_path = os.path.join(tmpdir, f'page_{idx + 1}.png')
                    pix.save(img_path)
                    ocr_pages.append(run_win_ocr(img_path))
            joined = '\n'.join(ocr_pages)
        questions = parse_freeform_text(joined)

    elif ext in ('.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'):
        text = run_win_ocr(file_path)
        questions = parse_freeform_text(text)

    elif ext in ('.html', '.htm'):
        with open(file_path, 'r', encoding='utf-8', errors='replace') as f:
            raw_html = f.read()
        # Check for Word|Meaning lines inside script blocks (like Vocab_quiz.html)
        pipe_matches = re.findall(r'^([A-Za-z\-]{2,30})\|([^\n`"<>{}]{6,200})\.?$', raw_html, re.MULTILINE)
        if len(pipe_matches) >= 4:
            questions = pairs_to_mcqs([(w.strip(), m.strip()) for w, m in pipe_matches])
        else:
            cleaned = re.sub(r'<(script|style)[^>]*>.*?</\1>', ' ', raw_html, flags=re.IGNORECASE | re.DOTALL)
            cleaned = re.sub(r'<br\s*/?>|</p>|</div>|</li>|</tr>', '\n', cleaned, flags=re.IGNORECASE)
            cleaned = re.sub(r'<[^>]+>', ' ', cleaned)
            cleaned = html_lib.unescape(cleaned)
            questions = parse_freeform_text(cleaned)

    else:
        with open(file_path, 'r', encoding='utf-8', errors='replace') as f:
            text = f.read()
        questions = parse_freeform_text(text)

    # Strip any embedded correct field — Question source only supplies questions
    clean_questions = []
    for idx, q in enumerate(questions):
        clean_questions.append({
            'number': q.get('number') or (idx + 1),
            'word': q.get('word', ''),
            'prompt': q.get('prompt', ''),
            'options': q.get('options', {}),
            'topic': q.get('topic', 'General'),
            'difficulty': q.get('difficulty', 'CMAT'),
        })
    return {
        'questionCount': len(clean_questions),
        'questions': clean_questions,
    }


def extract_raw_text_from_file(file_path: str) -> str:
    ext = os.path.splitext(file_path)[1].lower()
    if ext == '.json':
        with open(file_path, 'r', encoding='utf-8') as f:
            return f.read()
    if ext in ('.csv', '.tsv', '.txt', '.md'):
        with open(file_path, 'r', encoding='utf-8-sig', errors='replace') as f:
            return f.read()
    if ext in ('.xlsx', '.xlsm', '.xltx'):
        import openpyxl
        wb = openpyxl.load_workbook(file_path, data_only=True)
        ws = wb.active
        return '\n'.join(' '.join(str(c or '').strip() for c in row if c is not None) for row in ws.iter_rows(values_only=True))
    if ext == '.docx':
        import docx
        doc = docx.Document(file_path)
        parts = [p.text for p in doc.paragraphs if p.text.strip()]
        for tbl in doc.tables:
            for row in tbl.rows:
                parts.append(' '.join(c.text.strip() for c in row.cells if c.text.strip()))
        return '\n'.join(parts)
    if ext == '.pdf':
        import pymupdf
        doc = pymupdf.open(file_path)
        joined = '\n'.join(p.get_text('text', sort=True) for p in doc).strip()
        if len(joined) < max(40, len(doc) * 20):
            ocr_pages = []
            with tempfile.TemporaryDirectory() as tmpdir:
                for idx, page in enumerate(doc):
                    pix = page.get_pixmap(dpi=180)
                    img_path = os.path.join(tmpdir, f'ak_{idx + 1}.png')
                    pix.save(img_path)
                    ocr_pages.append(run_win_ocr(img_path))
            joined = '\n'.join(ocr_pages)
        return joined
    if ext in ('.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'):
        return run_win_ocr(file_path)
    with open(file_path, 'r', encoding='utf-8', errors='replace') as f:
        return f.read()


def parse_answer_key_text(text: str) -> dict:
    raw = str(text or '').strip()
    if not raw:
        raise ValueError('Answer key is empty.')
    mapping = {}
    # 1) JSON array or object
    if raw.startswith('[') or raw.startswith('{'):
        try:
            obj = json.loads(raw)
            if isinstance(obj, list):
                for i, v in enumerate(obj):
                    ans = str(v.get('correct') or v.get('answer') or v if isinstance(v, dict) else v).strip().upper()
                    if ans in ('A', 'B', 'C', 'D'):
                        mapping[str(i + 1)] = ans
            elif isinstance(obj, dict):
                for k, v in obj.items():
                    ans = str(v).strip().upper()
                    if ans in ('A', 'B', 'C', 'D'):
                        mapping[str(k).strip()] = ans
            if mapping:
                return {'answers': mapping, 'count': len(mapping)}
        except Exception:
            pass

    # 2) Numbered pairs: "1-C", "1. C", "1: C", "Q1) C"
    numbered = re.findall(r'(?:Q\.?\s*)?(\d{1,3})\s*[\.\-\:\)\s]\s*\(?([A-Da-d])\)?\b', raw)
    if numbered:
        for num_s, letter in numbered:
            mapping[str(int(num_s))] = letter.upper()
        return {'answers': mapping, 'count': len(mapping)}

    # 3) Plain sequence of letters separated by spaces/commas/newlines: "C A D B..."
    tokens = re.findall(r'\b([A-Da-d])\b', raw)
    if tokens:
        for i, letter in enumerate(tokens):
            mapping[str(i + 1)] = letter.upper()
        return {'answers': mapping, 'count': len(mapping)}

    raise ValueError('Could not detect A/B/C/D answers. Use formats like "1-C, 2-A, 3-D" or "C A D".')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(json.dumps({'error': 'Usage: parse_file.py <filepath> [--mode questions|answer-key]'}))
        sys.exit(1)
    mode = 'questions'
    if '--mode' in sys.argv:
        mi = sys.argv.index('--mode')
        if mi + 1 < len(sys.argv):
            mode = sys.argv[mi + 1]
    try:
        if mode == 'answer-key':
            txt = extract_raw_text_from_file(sys.argv[1])
            result = parse_answer_key_text(txt)
            result['rawText'] = txt
        else:
            result = parse_file(sys.argv[1])
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'error': str(exc)}))
        sys.exit(1)
