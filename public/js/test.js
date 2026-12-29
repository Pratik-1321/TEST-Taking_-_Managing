const $ = (sel) => document.querySelector(sel);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTestCodeFromUrl() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts[0] === 'test' && parts[1]) return decodeURIComponent(parts[1]);
  const params = new URLSearchParams(window.location.search);
  return params.get('test') || '';
}

const exam = {
  code: getTestCodeFromUrl(),
  meta: null,
  submissionId: null,
  student: null,
  questions: [],
  currentIndex: 0,
  answers: {},
  markedReview: new Set(),
  visited: new Set(),
  remainingSeconds: 0,
  timerInterval: null,
  syncInterval: null,
  tabSwitches: 0,
  isSubmitting: false,
  isExamActive: false,
  lastViolationAt: 0,
};

function getLocalStorageKey() {
  const mobile = exam.student?.whatsapp || 'anon';
  return `cmat_exam_${exam.code}_${mobile}`;
}

function saveToLocalDevice() {
  if (!exam.student) return;
  try {
    localStorage.setItem(
      getLocalStorageKey(),
      JSON.stringify({
        submissionId: exam.submissionId,
        answers: exam.answers,
        markedReview: [...exam.markedReview],
        visited: [...exam.visited],
        tabSwitches: exam.tabSwitches,
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function loadFromLocalDevice() {
  try {
    const raw = localStorage.getItem(getLocalStorageKey());
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function initLanding() {
  if (!exam.code) {
    $('#landingLoading').classList.add('hidden');
    $('#landingError').textContent = 'Invalid test link. Please ask your mentor for a valid test URL.';
    $('#landingError').classList.remove('hidden');
    return;
  }

  try {
    const meta = await api(`/api/tests/${encodeURIComponent(exam.code)}/public`);
    exam.meta = meta;
    document.title = `${meta.title} · Online Test`;

    $('#landingLoading').classList.add('hidden');
    if (meta.status !== 'active') {
      $('#landingError').textContent = 'This test is currently closed by your mentor.';
      $('#landingError').classList.remove('hidden');
      return;
    }

    $('#landingContent').classList.remove('hidden');
    $('#testEyebrow').textContent = meta.instituteHeader || 'IMS AHMEDABAD · TRUSTED FOR SUCCESS';
    $('#testTitle').textContent = meta.title;
    $('#testSubtitle').textContent = meta.subtitle || '';

    $('#landingPills').innerHTML = `
      <span class="info-pill">${meta.questionCount} questions</span>
      <span class="info-pill">${meta.durationMinutes} minutes</span>
      <span class="info-pill">${meta.maxScore} marks</span>
    `;

    $('#instructionsList').innerHTML = `
      <li><strong>MCQ:</strong> +${meta.positiveMarks} correct, −${meta.negativeMarks} wrong, 0 if left blank.</li>
      <li><strong>The test opens in full screen.</strong> Stay in full screen until you submit.</li>
      <li><strong>Do not leave this screen or full screen.</strong> Switching tab/app is recorded. The first 2 times you get a warning; the <strong>3rd time the test stops</strong> and is submitted as it is. Turn on Do-Not-Disturb — a phone call also counts.</li>
      <li>If the internet drops, keep answering — everything is saved on this device and uploads when you are back online. Don’t clear browser data.</li>
    `;

    $('#inpBatch').value = meta.defaultBatch || '';
    if (meta.defaultBatch) $('#inpBatch').classList.add('filled');
    if (meta.requiresAccessCode) {
      $('#accessCodeField').classList.remove('hidden');
      $('#inpAccessCode').required = true;
    }
  } catch (err) {
    $('#landingLoading').classList.add('hidden');
    $('#landingError').textContent = err.message;
    $('#landingError').classList.remove('hidden');
  }
}

// Highlight filled inputs softly like Screenshot 1
document.querySelectorAll('.form-input').forEach((el) => {
  el.addEventListener('input', () => {
    if (el.id === 'inpWhatsapp') {
      el.value = el.value.replace(/\D/g, '').slice(0, 10);
    }
    el.classList.toggle('filled', el.value.trim().length > 0);
  });
});

async function requestFullscreenSafe() {
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Fullscreen can be blocked in headless or restricted browsers; continue gracefully
  }
}

function populateWatermark(name, email) {
  const label = `${name} · ${email}`;
  const cells = [];
  for (let i = 0; i < 90; i++) {
    cells.push(`<span>${escapeHtml(label)}</span>`);
  }
  $('#watermarkGrid').innerHTML = cells.join('');
}

function formatTimer(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderQuestion() {
  const q = exam.questions[exam.currentIndex];
  if (!q) return;

  exam.visited.add(q.id);
  saveToLocalDevice();

  $('#qNumTitle').textContent = `Question ${q.number}`;
  $('#qMarking').textContent = `+${exam.meta.positiveMarks} / −${exam.meta.negativeMarks}`;

  if (q.word) {
    const stemBase = q.prompt.replace(new RegExp(`:?\\s*${q.word}$`, 'i'), '').trim();
    $('#qStem').innerHTML = `${escapeHtml(stemBase || 'Choose the option that best defines the word:')}<span class="q-word-highlight">${escapeHtml(q.word)}</span>`;
  } else {
    $('#qStem').textContent = q.prompt;
  }

  const selected = exam.answers[String(q.id)] || null;
  $('#optionsStack').innerHTML = ['A', 'B', 'C', 'D']
    .map(
      (opt) => `
      <button type="button" class="option-btn ${selected === opt ? 'selected' : ''}" data-opt="${opt}">
        <span class="option-circle">${opt}</span>
        <span>${escapeHtml(q.options[opt])}</span>
      </button>`
    )
    .join('');

  $('#optionsStack')
    .querySelectorAll('.option-btn')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        exam.answers[String(q.id)] = btn.dataset.opt;
        saveToLocalDevice();
        renderQuestion();
        renderPalette();
      });
    });

  $('#btnPrev').disabled = exam.currentIndex === 0;
  $('#btnSaveNext').textContent =
    exam.currentIndex === exam.questions.length - 1 ? 'Save' : 'Save & next ▶';
}

function renderPalette() {
  const grid = $('#paletteGrid');
  grid.innerHTML = exam.questions
    .map((q, idx) => {
      const qKey = String(q.id);
      const isAnswered = Boolean(exam.answers[qKey]);
      const isReview = exam.markedReview.has(q.id);
      const isVisited = exam.visited.has(q.id);

      let cls = '';
      if (isReview) cls = 'review';
      else if (isAnswered) cls = 'answered';
      else if (isVisited) cls = 'not-answered';

      if (idx === exam.currentIndex) cls += ' current';

      return `<button type="button" class="pal-btn ${cls}" data-q-idx="${idx}">${q.number}</button>`;
    })
    .join('');

  grid.querySelectorAll('.pal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      exam.currentIndex = Number(btn.dataset.qIdx);
      renderQuestion();
      renderPalette();
    });
  });

  const answeredCount = Object.keys(exam.answers).length;
  $('#answeredCounter').textContent = `Answered ${answeredCount} / ${exam.questions.length}`;
}

async function syncProgressToServer() {
  if (!exam.isExamActive || !exam.submissionId) return;
  try {
    await api(`/api/tests/${encodeURIComponent(exam.code)}/sync`, {
      method: 'POST',
      body: JSON.stringify({
        submissionId: exam.submissionId,
        answers: exam.answers,
        markedReview: [...exam.markedReview],
        visited: [...exam.visited],
        tabSwitches: exam.tabSwitches,
      }),
    });
    $('#syncIndicator').textContent = 'Saved';
    $('#syncIndicator').style.color = 'var(--green)';
  } catch {
    $('#syncIndicator').textContent = 'Offline · Saved locally';
    $('#syncIndicator').style.color = 'var(--gold)';
  }
}

function handleViolation(reason) {
  if (!exam.isExamActive || !exam.meta?.proctoringEnabled || exam.isSubmitting) return;
  const now = Date.now();
  if (now - exam.lastViolationAt < 1500) return;
  exam.lastViolationAt = now;

  exam.tabSwitches += 1;
  saveToLocalDevice();
  syncProgressToServer();

  $('#warningPill').textContent = `Warnings: ${exam.tabSwitches}/2`;
  $('#warningPill').classList.remove('hidden');

  if (exam.tabSwitches >= 3) {
    $('#warningModal').classList.add('hidden');
    submitTestFinal(true);
    return;
  }

  $('#warningModalMsg').innerHTML = `
    <strong>Warning ${exam.tabSwitches} of 2:</strong> ${escapeHtml(reason)}<br/><br/>
    On the <strong>3rd violation</strong>, your test will automatically stop and submit as-is.
  `;
  $('#warningModal').classList.remove('hidden');
}

function startTimersAndProctoring() {
  const timerEl = $('#timerChip');
  timerEl.textContent = formatTimer(exam.remainingSeconds);

  exam.timerInterval = setInterval(() => {
    exam.remainingSeconds = Math.max(0, exam.remainingSeconds - 1);
    timerEl.textContent = formatTimer(exam.remainingSeconds);
    timerEl.classList.toggle('urgent', exam.remainingSeconds <= 120);
    if (exam.remainingSeconds === 0) {
      submitTestFinal(true);
    }
  }, 1000);

  exam.syncInterval = setInterval(syncProgressToServer, 30000);

  if (exam.meta.proctoringEnabled) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) handleViolation('You switched tabs or left the test screen.');
    });
    window.addEventListener('blur', () => {
      if (exam.isExamActive) handleViolation('Focus moved away from the test window.');
    });
    document.addEventListener('fullscreenchange', () => {
      if (exam.isExamActive && !document.fullscreenElement) {
        handleViolation('You exited full-screen mode.');
      }
    });
  }

  window.addEventListener('online', () => {
    syncProgressToServer();
  });
}

async function submitTestFinal(autoSubmitted = false) {
  if (exam.isSubmitting) return;
  exam.isSubmitting = true;
  exam.isExamActive = false;

  clearInterval(exam.timerInterval);
  clearInterval(exam.syncInterval);

  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }

  try {
    const res = await api(`/api/tests/${encodeURIComponent(exam.code)}/submit`, {
      method: 'POST',
      body: JSON.stringify({
        submissionId: exam.submissionId,
        answers: exam.answers,
        markedReview: [...exam.markedReview],
        visited: [...exam.visited],
        tabSwitches: exam.tabSwitches,
        autoSubmitted,
      }),
    });
    localStorage.removeItem(getLocalStorageKey());
    $('#submitModal').classList.add('hidden');
    $('#warningModal').classList.add('hidden');
    renderSubmissionAcknowledgement(res.acknowledgement || {
      studentName: exam.student?.studentName || '',
      whatsapp: exam.student?.whatsapp || '',
      batch: exam.student?.batch || '',
      testTitle: exam.meta?.title || exam.code,
      submittedAt: new Date().toISOString(),
      autoSubmitted,
      message: 'Thank you for appearing in the test. Your mentor will provide your result.',
    });
  } catch (err) {
    exam.isSubmitting = false;
    $('#submitError').textContent = `Network error while submitting (${err.message}). Your answers are safely saved on this device — retrying automatically when online.`;
    $('#submitError').classList.remove('hidden');
    const retry = () => {
      window.removeEventListener('online', retry);
      submitTestFinal(autoSubmitted);
    };
    window.addEventListener('online', retry);
  }
}

function renderSubmissionAcknowledgement(ack) {
  $('#screen-landing').classList.add('hidden');
  $('#screen-exam').classList.add('hidden');
  $('#screen-report').classList.remove('hidden');

  const meta = exam.meta;
  $('#studentReportSheet').innerHTML = `
    <div class="cr-banner">
      <div class="cr-banner-top">
        <div class="cr-institute">${escapeHtml(meta.instituteHeader)}</div>
        <div class="cr-badge">SUBMISSION ACKNOWLEDGEMENT</div>
      </div>
      <div class="cr-date">SUBMITTED · ${new Date(ack.submittedAt || Date.now()).toLocaleString()}</div>
      <h1 class="cr-title">${escapeHtml(ack.studentName)}</h1>
      <div class="cr-subtitle">${escapeHtml(ack.testTitle || meta.title)} · Batch ${escapeHtml(ack.batch)}</div>
    </div>

    <div class="cr-body" style="padding:36px 28px;text-align:center;">
      <div style="width:56px;height:56px;border-radius:50%;background:var(--green-bg);color:var(--green);display:inline-flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;margin-bottom:14px;">✓</div>
      <h2 style="font-family:var(--font-serif);color:var(--navy);margin:0 0 10px;font-size:24px;">
        Test Submitted Successfully
      </h2>
      <p style="font-size:16px;color:var(--text);max-width:520px;margin:0 auto 18px;line-height:1.6;">
        ${escapeHtml(ack.message || 'Thank you for appearing in the test. Your mentor will provide your result.')}
      </p>
      ${
        ack.autoSubmitted
          ? `<div class="alert alert-error" style="max-width:520px;margin:0 auto 16px;">Note: This test was auto-submitted due to timer expiry or screen/tab switch limit.</div>`
          : ''
      }
      <div class="alert alert-info" style="max-width:520px;margin:0 auto;text-align:left;">
        <div><strong>Student Name:</strong> ${escapeHtml(ack.studentName)}</div>
        <div><strong>Registered Mobile No.:</strong> ${escapeHtml(ack.whatsapp)}</div>
        <div><strong>Batch:</strong> ${escapeHtml(ack.batch)}</div>
        <div><strong>Status:</strong> Recorded — your mentor will send your result PDF with correct answers to your registered mobile number.</div>
      </div>
    </div>
  `;
}

// Form submission -> Start test
$('#startForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#startFormError');
  errBox.classList.add('hidden');

  const fd = new FormData(e.target);
  const studentName = String(fd.get('studentName') || '').trim();
  const email = String(fd.get('email') || '').trim().toLowerCase();
  const emailConfirm = String(fd.get('emailConfirm') || '').trim().toLowerCase();
  const whatsapp = String(fd.get('whatsapp') || '').trim();
  const parentEmail = String(fd.get('parentEmail') || '').trim().toLowerCase();
  const batch = String(fd.get('batch') || '').trim();
  const accessCode = String(fd.get('accessCode') || '').trim();

  if (email !== emailConfirm) {
    errBox.textContent = 'Your email addresses do not match. Please re-enter carefully.';
    errBox.classList.remove('hidden');
    return;
  }

  if (!/^\d{10}$/.test(whatsapp)) {
    errBox.textContent = 'WhatsApp number must be exactly 10 digits.';
    errBox.classList.remove('hidden');
    return;
  }

  $('#btnStartTest').disabled = true;
  $('#btnStartTest').textContent = 'Starting...';

  try {
    const res = await api(`/api/tests/${encodeURIComponent(exam.code)}/start`, {
      method: 'POST',
      body: JSON.stringify({ studentName, email, whatsapp, parentEmail, batch, accessCode }),
    });

    if (res.alreadySubmitted) {
      errBox.textContent = res.message || 'You have already appeared for this test with this mobile number. Your mentor will provide your result.';
      errBox.classList.remove('hidden');
      $('#btnStartTest').disabled = false;
      $('#btnStartTest').textContent = 'Start test';
      return;
    }

    exam.student = { studentName, email, whatsapp, parentEmail, batch };
    exam.submissionId = res.submissionId;
    exam.questions = res.questions;
    exam.remainingSeconds = res.remainingSeconds;
    exam.answers = res.savedAnswers || {};
    exam.markedReview = new Set(res.savedReview || []);
    exam.visited = new Set(res.savedVisited || []);
    exam.tabSwitches = res.tabSwitches || 0;

    // Merge any newer offline localStorage backup
    const local = loadFromLocalDevice();
    if (local && local.submissionId === exam.submissionId) {
      exam.answers = { ...exam.answers, ...(local.answers || {}) };
      (local.markedReview || []).forEach((id) => exam.markedReview.add(id));
      (local.visited || []).forEach((id) => exam.visited.add(id));
      exam.tabSwitches = Math.max(exam.tabSwitches, local.tabSwitches || 0);
    }

    if (exam.meta.proctoringEnabled) {
      await requestFullscreenSafe();
    }

    $('#screen-landing').classList.add('hidden');
    $('#screen-exam').classList.remove('hidden');
    $('#examTitleBadge').textContent = exam.meta.title;

    if (exam.tabSwitches > 0) {
      $('#warningPill').textContent = `Warnings: ${exam.tabSwitches}/2`;
      $('#warningPill').classList.remove('hidden');
    }

    populateWatermark(studentName, email);
    exam.isExamActive = true;
    renderQuestion();
    renderPalette();
    startTimersAndProctoring();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
    $('#btnStartTest').disabled = false;
    $('#btnStartTest').textContent = 'Start test';
  }
});

// Exam navigation controls
$('#btnPrev').addEventListener('click', () => {
  if (exam.currentIndex > 0) {
    exam.currentIndex -= 1;
    renderQuestion();
    renderPalette();
  }
});

$('#btnClear').addEventListener('click', () => {
  const q = exam.questions[exam.currentIndex];
  if (!q) return;
  delete exam.answers[String(q.id)];
  exam.markedReview.delete(q.id);
  saveToLocalDevice();
  renderQuestion();
  renderPalette();
});

$('#btnReviewNext').addEventListener('click', () => {
  const q = exam.questions[exam.currentIndex];
  if (!q) return;
  exam.markedReview.add(q.id);
  if (exam.currentIndex < exam.questions.length - 1) {
    exam.currentIndex += 1;
  }
  saveToLocalDevice();
  renderQuestion();
  renderPalette();
});

$('#btnSaveNext').addEventListener('click', () => {
  const q = exam.questions[exam.currentIndex];
  if (q) exam.markedReview.delete(q.id);
  if (exam.currentIndex < exam.questions.length - 1) {
    exam.currentIndex += 1;
  }
  saveToLocalDevice();
  syncProgressToServer();
  renderQuestion();
  renderPalette();
});

$('#btnSubmitTest').addEventListener('click', () => {
  const total = exam.questions.length;
  const answered = Object.keys(exam.answers).length;
  const review = exam.markedReview.size;
  const unanswered = total - answered;
  $('#submitError').classList.add('hidden');
  $('#submitSummaryText').innerHTML = `
    <p style="margin:0 0 8px;">Are you sure you want to submit <strong>${escapeHtml(exam.meta.title)}</strong>?</p>
    <ul style="margin:0;padding-left:18px;line-height:1.7;">
      <li><strong>Answered:</strong> ${answered} / ${total}</li>
      <li><strong>Unanswered:</strong> ${unanswered}</li>
      <li><strong>Marked for review:</strong> ${review}</li>
    </ul>
  `;
  $('#submitModal').classList.remove('hidden');
});

$('#btnCancelSubmit').addEventListener('click', () => $('#submitModal').classList.add('hidden'));
$('#btnConfirmSubmit').addEventListener('click', () => submitTestFinal(false));

$('#btnAckWarning').addEventListener('click', async () => {
  $('#warningModal').classList.add('hidden');
  await requestFullscreenSafe();
});

initLanding();
